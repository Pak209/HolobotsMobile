// desktop-telemetry-1 (ruling 4, 2026-12-02) against the Firestore emulator: the TTL timestamps, the transaction's counters under
// parallel calls, the hourly limit with nothing written over it, account deletion of the whole telemetry tree, and the
// live-account rule: a flush after deletion recreates nothing, and a brand-new pilot's first flush lands. Fake data only.
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') || !process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('Loopback demo emulator required; production forbidden');
const { db } = require('../lib/admin.js');
const { deleteUserData } = require('../lib/account/deleteUserAccount.js');
// Lazy: on a tree without the callable each case fails on its own.
const S = () => require('../lib/desktop/desktopTelemetryStore.js');
const fixture = JSON.parse(readFileSync(new URL('../../Schemas/fixtures/desktop-telemetry-1.fixture.json', import.meta.url), 'utf8'));
const HOUR = 3_600_000, DAY = 86_400_000;
const SID = '5d0c3a8e9b7f41c2a6e4d1f0b3c8a972';
const env = (kind, items, extra = {}) => ({ kind, sessionId: SID, build: '0.9.27/1a2b3c4d', items, ...extra });
const ev = (n = 'purchase', t = 5) => ({ n, t, a: { item: 'listing.repair_kit', price: 50, ok: true } });
const uidOf = tag => `tel_${tag}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
/** A pilot with a profile (users/{uid}, the live-account mark createGenesisProfile writes at sign-up). */
const pilot = async tag => { const uid = uidOf(tag); await db.doc(`users/${uid}`).set({ username: 'Telemetry Probe' }); return uid; };
const ms = ts => ts.toMillis();
const docs = async path => (await db.collection(path).get()).docs.map(d => d.data());
beforeEach(() => { try { S().resetTelemetryMemo(); } catch { /* base tree: the case itself reports the missing module */ } });
after(() => db.terminate());

test('T2a an events call writes one telemetryBatches doc (expireAt now + 30 d, sanitized items) and the meta counters', async () => {
  const uid = await pilot('a'), now = Date.now();
  const { reply } = await S().transactTelemetry(db, uid, fixture.requests.events, now, {});
  assert.deepEqual(reply, fixture.replies.events);
  const batches = await docs(`telemetry/${uid}/telemetryBatches`);
  assert.equal(batches.length, 1);
  const b = batches[0];
  assert.equal(ms(b.expireAt), now + 30 * DAY); assert.ok(Math.abs(ms(b.expireAt) - (Date.now() + 30 * DAY)) < 5000, 'within 5 s of now + 30 d');
  assert.deepEqual(b.items, fixture.requests.events.items);
  assert.deepEqual({ schemaVersion: b.schemaVersion, sessionId: b.sessionId, build: b.build, platform: b.platform, receivedAtMs: b.receivedAtMs, dropped: b.dropped },
    { schemaVersion: 'desktop-telemetry-1', sessionId: SID, build: '0.9.27/1a2b3c4d', platform: null, receivedAtMs: now, dropped: 0 });
  const meta = (await db.doc(`telemetry/${uid}`).get()).data();
  assert.equal(meta.schemaVersion, 'desktop-telemetry-meta-1');
  assert.equal(meta.hourCalls, 1); assert.equal(meta.dayItems, fixture.requests.events.items.length); assert.equal(meta.dayCrashes, 0);
  assert.equal(meta.hour, Math.floor(now / HOUR)); assert.equal(meta.day, new Date(now).toISOString().slice(0, 10));
  assert.equal(meta.lastBuild, '0.9.27/1a2b3c4d'); assert.equal(meta.lastPlatform, null); assert.equal(meta.lastAtMs, now);
  assert.equal(ms(meta.expireAt), now + 90 * DAY);
});

test('T2b a crash call writes one telemetryCrashes doc per crash with expireAt now + 90 d and a fingerprint', async () => {
  const uid = await pilot('b'), now = Date.now();
  const { reply, crashLogs } = await S().transactTelemetry(db, uid, { ...fixture.requests.crash, platform: 'phone' }, now, {});
  assert.deepEqual(reply, fixture.replies.crash);
  const crashes = await docs(`telemetry/${uid}/telemetryCrashes`);
  assert.equal(crashes.length, 5);
  for (const c of crashes) {
    assert.equal(ms(c.expireAt), now + 90 * DAY); assert.match(c.fp, /^[0-9a-f]{16}$/); assert.equal(c.platform, 'phone'); assert.equal(c.receivedAtMs, now);
    assert.deepEqual(Object.keys(c).sort(), ['build', 'expireAt', 'fp', 'log', 'm', 'platform', 'receivedAtMs', 's', 'scene', 'schemaVersion', 'sessionId', 'up']);
  }
  const byMessage = new Map(crashes.map(c => [c.m, c]));
  for (const item of fixture.requests.crash.items) {
    const c = byMessage.get(item.m);
    assert.ok(c, item.m.slice(0, 30));
    assert.deepEqual({ m: c.m, s: c.s, scene: c.scene, up: c.up, log: c.log }, item, 'stored unchanged (the near-cap 3,999-char crash too)');
  }
  assert.equal(crashLogs.length, 5);
  assert.equal((await db.doc(`telemetry/${uid}`).get()).data().dayCrashes, 5);
  assert.equal((await db.collection(`telemetry/${uid}/telemetryBatches`).get()).size, 0);
});

test('T2c 121 calls inside one hour: the 121st writes nothing; one hour later the call is accepted', async () => {
  const uid = await pilot('c'), now = Date.UTC(2026, 11, 2, 10, 0, 1);   // a fixed clock early in a UTC hour (the next hour is the same UTC day)
  for (let i = 0; i < 120; i++) assert.equal((await S().transactTelemetry(db, uid, env('events', [ev('tick', i)]), now + i, {})).reply.stored, 1, `call ${i + 1}`);
  const before = (await db.doc(`telemetry/${uid}`).get()).data();
  assert.equal(before.hourCalls, 120); assert.equal(before.dayItems, 120);
  const over = await S().transactTelemetry(db, uid, env('events', [ev('over', 1)]), now + 500, {});
  assert.deepEqual(over.reply, { schemaVersion: 'desktop-telemetry-1', stored: 0, dropped: 1, throttled: true });
  const afterOver = (await db.doc(`telemetry/${uid}`).get()).data();
  assert.deepEqual({ ...afterOver, expireAt: ms(afterOver.expireAt) }, { ...before, expireAt: ms(before.expireAt) }, 'counts unchanged: nothing written');
  assert.equal((await db.collection(`telemetry/${uid}/telemetryBatches`).get()).size, 120);
  const later = await S().transactTelemetry(db, uid, env('events', [ev('later', 1)]), now + HOUR, {});
  assert.equal(later.reply.stored, 1, 'with the clock one hour forward the call is accepted');
  const meta = (await db.doc(`telemetry/${uid}`).get()).data();
  assert.equal(meta.hourCalls, 1); assert.equal(meta.dayItems, 121);
  assert.equal((await db.collection(`telemetry/${uid}/telemetryBatches`).get()).size, 121);
});

test('T2d 10 parallel calls for one uid leave exact counters (one transaction per call)', async () => {
  const uid = await pilot('d'), now = Date.now();
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => S().transactTelemetry(db, uid, env('events', [ev('p', i), ev('q', i)]), now, {})));
  const ok = results.filter(r => r.status === 'fulfilled' && r.value.reply.stored === 2).length;
  assert.equal(ok, 10, JSON.stringify(results.filter(r => r.status === 'rejected').map(r => String(r.reason))));
  const meta = (await db.doc(`telemetry/${uid}`).get()).data();
  assert.equal(meta.hourCalls, 10); assert.equal(meta.dayItems, 20);
  assert.equal((await db.collection(`telemetry/${uid}/telemetryBatches`).get()).size, 10);
});

test('T2e deleteUserData removes telemetry/{uid} and both subcollections; another pilot keeps theirs', async () => {
  const uid = await pilot('e'), other = `${uid}_other`, now = Date.now();
  await db.doc(`users/${other}`).set({ username: 'Telemetry Probe' });
  for (const u of [uid, other]) {
    await S().transactTelemetry(db, u, fixture.requests.events, now, {});
    await S().transactTelemetry(db, u, fixture.requests.crash, now, {});
  }
  assert.equal((await db.doc(`telemetry/${uid}`).get()).exists, true);
  assert.equal((await db.collection(`telemetry/${uid}/telemetryCrashes`).get()).size, 5);
  await deleteUserData(db, uid);
  assert.equal((await db.doc(`telemetry/${uid}`).get()).exists, false, 'known-bad (51155cf): deleteUserData left telemetry/{uid}');
  assert.equal((await db.collection(`telemetry/${uid}/telemetryBatches`).get()).size, 0);
  assert.equal((await db.collection(`telemetry/${uid}/telemetryCrashes`).get()).size, 0);
  assert.equal((await db.doc(`telemetry/${other}`).get()).exists, true);
  assert.equal((await db.collection(`telemetry/${other}/telemetryBatches`).get()).size, 1);
  assert.equal((await db.collection(`telemetry/${other}/telemetryCrashes`).get()).size, 5);
});

// The same deletion on base, with the docs seeded directly (so the control does not depend on the new store): it must fail there.
test('T2e control seed: directly seeded telemetry docs are removed by deleteUserData', async () => {
  const uid = uidOf('e2');
  await db.doc(`telemetry/${uid}`).set({ schemaVersion: 'desktop-telemetry-meta-1', hourCalls: 1 });
  await db.doc(`telemetry/${uid}/telemetryBatches/b1`).set({ items: [] });
  await db.doc(`telemetry/${uid}/telemetryCrashes/c1`).set({ m: 'x' });
  await deleteUserData(db, uid);
  for (const path of [`telemetry/${uid}`, `telemetry/${uid}/telemetryBatches/b1`, `telemetry/${uid}/telemetryCrashes/c1`]) assert.equal((await db.doc(path).get()).exists, false, path);
});

// Privacy: an ID token still verifies for up to an hour after deleteUserAccountV2, so a desktop session left
// open keeps flushing. The store reads the profile inside its transaction and writes nothing without it.
test('T2f after deleteUserData a flush recreates nothing: telemetry/{uid} stays absent and events and crash calls reply stored 0', async () => {
  const uid = await pilot('f'), now = Date.now();
  assert.deepEqual((await S().transactTelemetry(db, uid, fixture.requests.events, now, {})).reply, fixture.replies.events);
  await deleteUserData(db, uid);
  assert.equal((await db.doc(`telemetry/${uid}`).get()).exists, false, 'precondition: deletion removed the tree');
  const events = await S().transactTelemetry(db, uid, env('events', [{ n: 'session_start', t: 0, a: { emu: true } }, ev()]), now + 60_000, {});
  const crashes = await S().transactTelemetry(db, uid, fixture.requests.crash, now + 61_000, {});
  assert.equal((await db.doc(`telemetry/${uid}`).get()).exists, false, 'the flush after deletion must not recreate telemetry/{uid} (a store with no profile check recreates it)');
  assert.equal((await db.collection(`telemetry/${uid}/telemetryBatches`).get()).size, 0);
  assert.equal((await db.collection(`telemetry/${uid}/telemetryCrashes`).get()).size, 0);
  assert.deepEqual(events.reply, { schemaVersion: 'desktop-telemetry-1', stored: 0, dropped: 2 });
  assert.deepEqual(crashes.reply, { schemaVersion: 'desktop-telemetry-1', stored: 0, dropped: 5 });
  assert.deepEqual(crashes.crashLogs, []);
  assert.equal((await db.doc(`users/${uid}`).get()).exists, false, 'and the profile was not recreated either');
});

// GUARD (passes on a store with no gate too). Control: a gate keyed to a doc the sign-up does not write fails it.
test('T2g a brand-new pilot\'s first flush lands: the sign-up callable (createGenesisProfile, which both clients await) then session_start at once', async () => {
  const { createGenesisProfile } = require('../lib/account/createGenesisProfile.js');
  const uid = uidOf('g'), now = Date.now();
  assert.equal((await createGenesisProfile.run({ auth: { uid }, data: { starterHolobot: 'SHADOW', username: 'New Pilot' } })).created, true);
  const first = { n: 'session_start', t: 0, a: { emu: true } };
  const { reply } = await S().transactTelemetry(db, uid, env('events', [first], { platform: 'desktop' }), now, {});
  assert.deepEqual(reply, { schemaVersion: 'desktop-telemetry-1', stored: 1, dropped: 0 });
  const batches = await docs(`telemetry/${uid}/telemetryBatches`);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].items, [first]);
  assert.equal(batches[0].platform, 'desktop');
});
