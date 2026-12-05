// desktop-telemetry-1 (ruling 4, 2026-12-02) unit tests: the desktopTelemetry callable shipped desktop and phone Unity builds already
// call (every call answered 404 before this). Pure rules (desktop/desktopTelemetryDomain.ts), the store's write composition, limits,
// memo, kill switch and no-profile rule over an in-memory Firestore stand-in (desktop/desktopTelemetryStore.ts), the wrapper refusals
// and its store-failure log line, account deletion and the rules block. The real-Firestore cases (TTL timestamps, transactions,
// parallel calls, deletion, a flush after deletion, a new pilot's first flush) are in
// test-desktop-telemetry-emulator.mjs. Fake data only (public repo). The PII probes are assembled at run time so no literal in this
// file looks like a real key or token to a secret scanner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
// Loaded lazily so that on a tree without the callable each case fails on its own (KNOWN-BAD first: T1a).
const D = () => require('../lib/desktop/desktopTelemetryDomain.js');
const S = () => require('../lib/desktop/desktopTelemetryStore.js');
const fixture = () => JSON.parse(readFileSync(new URL('../../Schemas/fixtures/desktop-telemetry-1.fixture.json', import.meta.url), 'utf8'));
const schema = () => JSON.parse(readFileSync(new URL('../../Schemas/desktop-telemetry-1.json', import.meta.url), 'utf8'));
const UID = 'uid_alice';
const NOW = Date.UTC(2026, 11, 2, 10, 15, 0);   // inside one UTC hour and day
const HOUR = 3_600_000, DAY = 86_400_000;
const SID = '5d0c3a8e9b7f41c2a6e4d1f0b3c8a972';
const env = (kind, items, extra = {}) => ({ kind, sessionId: SID, build: '0.9.27/1a2b3c4d', items, ...extra });
const ev = (n = 'purchase', t = 5, a = { item: 'listing.repair_kit', price: 50, ok: true }) => ({ n, t, a });
const crash = (extra = {}) => ({ m: 'NullReferenceException: Object reference not set', s: 'Holobots.City.CityBoardHost:LateUpdate ()\nUnityEngine.Object:Instantiate ()', scene: 'HoloCity_Main', up: 312, log: '[City] ok\n[City] refresh', ...extra });
const isInvalid = e => e?.code === 'invalid_request';

/** The pilots whose profile (users/{uid}, the live-account mark) the stand-in holds unless a case says otherwise. */
const PILOTS = [UID, 'uid_bobby', 'uid_carol', 'uid_dave'];
/** In-memory stand-in for the slice of Firestore transactTelemetry uses: counts reads, records committed writes. */
function fakeDb({ pilots = PILOTS } = {}) {
  const docs = new Map(), log = { reads: 0, writes: [], transactions: 0 };
  for (const pilot of pilots) docs.set(`users/${pilot}`, { username: 'probe' });
  let auto = 0;
  const ref = path => ({ path, id: path.split('/').at(-1), collection: sub => ({ doc: id => ref(`${path}/${sub}/${id ?? `auto${String(++auto).padStart(4, '0')}`}`) }) });
  return {
    docs, log,
    collection: name => ({ doc: id => ref(`${name}/${id}`) }),
    runTransaction: async fn => {
      log.transactions++;
      const pending = [];
      const tx = {
        get: async r => { log.reads++; const d = docs.get(r.path); return { exists: d !== undefined, data: () => d && structuredClone({ ...d, expireAt: undefined }) }; },
        set: (r, data) => { pending.push(['set', r.path, data]); },
        create: (r, data) => { pending.push(['create', r.path, data]); },
      };
      const out = await fn(tx);
      for (const [op, path, data] of pending) { if (op === 'create' && docs.has(path)) throw new Error('already exists'); docs.set(path, data); log.writes.push([op, path]); }
      return out;
    },
  };
}
const under = (db, prefix) => [...db.docs.keys()].filter(k => k.startsWith(prefix)).sort();

test('T1a KNOWN-BAD first: lib/index.js exports the desktopTelemetry callable', () => {
  const index = require('../lib/index.js');
  assert.equal(typeof index.desktopTelemetry, 'function', 'known-bad (51155cf): no desktopTelemetry export, so every shipped client call answered 404');
  assert.equal(typeof index.desktopTelemetry.run, 'function', 'a v2 onCall function');
});

test('T1b shipped client payloads (the shared fixture) are accepted in full, unchanged, and match the shared schema', () => {
  const { default: Ajv } = require('ajv');
  const ajv = new Ajv({ strict: false });
  const sch = schema();
  ajv.addSchema(sch);
  const validate = ajv.getSchema(sch.$id), validateReply = ajv.compile({ $ref: `${sch.$id}#/definitions/reply` });
  const f = fixture();
  assert.equal(f.schemaVersion, 'desktop-telemetry-1');
  const near = f.requests.crash.items.at(-1);
  assert.equal(JSON.stringify(near).length, 3999, 'the near-cap crash really is 3,999 chars serialised');
  for (const [name, request] of Object.entries(f.requests)) {
    assert.equal(validate(request), true, `${name}: ${JSON.stringify(validate.errors)}`);
    const e = D().validateTelemetryEnvelope(request);
    const clean = request.items.map(item => request.kind === 'events' ? D().sanitizeEventItem(item, UID) : D().sanitizeCrashItem(item, UID));
    assert.equal(clean.filter(x => x === null).length, 0, `${name}: nothing dropped`);
    assert.deepEqual(clean, request.items, `${name}: stored byte-equal (fake data only, so the scrub changes nothing)`);
    assert.equal(e.build, request.build); assert.equal(e.sessionId, request.sessionId); assert.equal(e.platform, request.platform ?? null);
  }
  for (const [name, reply] of Object.entries(f.replies)) assert.equal(validateReply(reply), true, `reply ${name}: ${JSON.stringify(validateReply.errors)}`);
  // Every call site of section 1.1 is in the fixture (Unity's DesktopTelemetryTests rebuilds each item from TelemetryBatch).
  assert.deepEqual([...new Set(f.requests.events.items.map(i => i.n))].sort(), ['capture_result', 'craft', 'item_favorite', 'item_use', 'level_up', 'purchase', 'rival_settle', 'session_start']);
  // The schema is strict the same way as the validator (control: an extra envelope key fails both).
  assert.equal(validate({ ...f.requests.events, uid: 'bob' }), false);
});

test('T1b store: the fixture events and crash calls reply stored n, dropped 0, and the docs carry the sanitized items', async () => {
  S().resetTelemetryMemo();
  const db = fakeDb(), f = fixture();
  const a = await S().transactTelemetry(db, UID, f.requests.events, NOW, {});
  assert.deepEqual(a.reply, f.replies.events);
  const b = await S().transactTelemetry(db, UID, f.requests.crash, NOW, {});
  assert.deepEqual(b.reply, f.replies.crash);
  const c = await S().transactTelemetry(db, UID, f.requests.eventsWithPlatform, NOW, {});
  assert.deepEqual(c.reply, f.replies.eventsWithPlatform);
  const batches = under(db, `telemetry/${UID}/telemetryBatches/`), crashes = under(db, `telemetry/${UID}/telemetryCrashes/`);
  assert.equal(batches.length, 2); assert.equal(crashes.length, 5);
  assert.deepEqual(db.docs.get(batches[0]).items, f.requests.events.items);
  assert.equal(db.docs.get(batches[1]).platform, 'phone');
  assert.deepEqual(b.crashLogs.map(l => Object.keys(l)), Array(5).fill(['fp', 'build', 'scene', 'platform']), 'the crash log line has no uid and no message');
});

test('T1c forged server fields cannot land: only n/t/a and m/s/scene/up/log are copied; the server writes its own values', async () => {
  S().resetTelemetryMemo();
  const forgedEvent = { ...ev(), receivedAt: 'forged', receivedAtMs: 1, build: 'forged', sessionId: 'forged_session', uid: 'bob', expireAt: 'never' };
  const clean = D().sanitizeEventItem(forgedEvent, UID);
  assert.deepEqual(Object.keys(clean), ['n', 't', 'a']);
  // Control: the superseded branch's write (claude/desktop-telemetry-1 @ 2b844fb:57) let the item overwrite the server's fields.
  const oldWrite = { build: '0.9.27/1a2b3c4d', sessionId: SID, receivedAt: NOW, ...forgedEvent };
  assert.notDeepEqual(Object.keys(oldWrite).filter(k => !['n', 't', 'a'].includes(k)), [], 'the old composition fails this check');
  assert.equal(oldWrite.receivedAt, 'forged');
  const forgedCrash = crash({ sessionId: 'forged_session', receivedAtMs: 1, build: 'forged', fp: 'forged', platform: 'web', expireAt: 'never' });
  assert.deepEqual(Object.keys(D().sanitizeCrashItem(forgedCrash, UID)), ['m', 's', 'scene', 'up', 'log']);
  const db = fakeDb();
  await S().transactTelemetry(db, UID, env('events', [forgedEvent]), NOW, {});
  await S().transactTelemetry(db, UID, env('crash', [forgedCrash], { platform: 'desktop' }), NOW, {});
  const batch = db.docs.get(under(db, `telemetry/${UID}/telemetryBatches/`)[0]);
  assert.deepEqual(Object.keys(batch).sort(), ['build', 'dropped', 'expireAt', 'items', 'platform', 'receivedAtMs', 'schemaVersion', 'sessionId']);
  assert.deepEqual(batch.items, [{ n: 'purchase', t: 5, a: { item: 'listing.repair_kit', price: 50, ok: true } }]);
  assert.equal(batch.sessionId, SID); assert.equal(batch.receivedAtMs, NOW); assert.equal(batch.build, '0.9.27/1a2b3c4d');
  const stored = db.docs.get(under(db, `telemetry/${UID}/telemetryCrashes/`)[0]);
  assert.deepEqual(Object.keys(stored).sort(), ['build', 'expireAt', 'fp', 'log', 'm', 'platform', 'receivedAtMs', 's', 'scene', 'schemaVersion', 'sessionId', 'up']);
  assert.equal(stored.sessionId, SID); assert.equal(stored.receivedAtMs, NOW); assert.equal(stored.platform, 'desktop'); assert.match(stored.fp, /^[0-9a-f]{16}$/);
  assert.notEqual(stored.fp, 'forged');
  const meta = db.docs.get(`telemetry/${UID}`);
  assert.deepEqual(Object.keys(meta).sort(), ['day', 'dayCrashes', 'dayItems', 'expireAt', 'hour', 'hourCalls', 'lastAtMs', 'lastBuild', 'lastPlatform', 'schemaVersion']);
});

test('T1d envelope strictness: each defect is invalid_request and writes nothing; the same envelope minus the defect is accepted', async () => {
  S().resetTelemetryMemo();
  const good = env('events', [ev()]), goodCrash = env('crash', [crash()]);
  const fill = (n, item) => Array.from({ length: n }, () => structuredClone(item));
  const big = { n: 'big', t: 1, a: { s: 'x'.repeat(60) } };   // ~90 chars each; 50 items stay under 64,000, so pad with a raw blob instead
  const defects = {
    unknownKey: { ...good, uid: 'bob' }, kind: { ...good, kind: 'x' }, kindMissing: { sessionId: SID, build: 'b', items: [ev()] },
    sessionId7: { ...good, sessionId: 'abcdefg' }, sessionId65: { ...good, sessionId: 'a'.repeat(65) }, sessionIdBadChar: { ...good, sessionId: 'abc def ghi' },
    sessionIdNumber: { ...good, sessionId: 12345678 }, itemsNotArray: { ...good, items: { 0: ev() } }, itemsEmpty: { ...good, items: [] },
    events51: { ...good, items: fill(51, ev()) }, crash11: { ...goodCrash, items: fill(11, crash()) },
    over64k: { ...good, items: fill(20, { n: 'blob', t: 1, pad: 'y'.repeat(3300) }) },
    schemaVersion0: { ...good, schemaVersion: 'desktop-telemetry-0' }, schemaVersionNull: { ...good, schemaVersion: null },
    platformWeb: { ...good, platform: 'web' }, platformNull: { ...good, platform: null },
  };
  for (const data of [null, undefined, [], 'events', 7, true]) assert.throws(() => D().validateTelemetryEnvelope(data), isInvalid, `non-object data ${JSON.stringify(data)}`);
  for (const [name, data] of Object.entries(defects)) {
    assert.throws(() => D().validateTelemetryEnvelope(data), isInvalid, name);
    const db = fakeDb();
    await assert.rejects(() => S().transactTelemetry(db, UID, data, NOW, {}), isInvalid, name);
    assert.equal(db.log.reads + db.log.writes.length + db.log.transactions, 0, `${name}: nothing read or written`);
  }
  // Controls: the same envelopes minus the defect are accepted (50 events, 10 crashes, 64,000 chars, both optional keys).
  const ok = [good, goodCrash, { ...good, items: fill(50, ev()) }, { ...goodCrash, items: fill(10, crash()) }, { ...good, schemaVersion: 'desktop-telemetry-1', platform: 'phone' },
    { ...good, platform: 'desktop' }, { ...good, sessionId: 'a'.repeat(8) }, { ...good, sessionId: 'A_b-'.repeat(16) }, { ...good, items: fill(19, { n: 'blob', t: 1, pad: 'y'.repeat(3300) }) }, { ...good, items: fill(50, big) }];
  for (const data of ok) assert.doesNotThrow(() => D().validateTelemetryEnvelope(data));
  assert.ok(JSON.stringify(defects.over64k.items).length > 64000 && JSON.stringify(ok[8].items).length <= 64000, 'the 64,000 boundary is what separates the two');
  // build is lenient, never a refusal.
  for (const build of [undefined, '', 'x'.repeat(65), 'naïve/1', 'tab\there', 42]) assert.equal(D().validateTelemetryEnvelope({ ...good, build }).build, 'unknown', JSON.stringify(build));
});

test('T1e item leniency: a bad item or attribute is dropped and counted, its valid neighbours are stored', async () => {
  S().resetTelemetryMemo();
  const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i]));
  const items = [
    ev('good_one', 1),
    { n: 'bad name!', t: 1 }, { n: 'n'.repeat(41), t: 1 }, { n: 'float_t', t: 1.5 }, { n: 'negative_t', t: -1 }, { n: 'late_t', t: 31_536_001 },
    { n: 'string_t', t: '5' }, 'not an object', null, [ev()], { n: 'huge', t: 1, pad: 'z'.repeat(4100) },
    ev('attrs', 2, { nested: { x: 1 }, __name__: 'x', ok: true, '9lead': 1, 'has.dot': 1, long: 'l'.repeat(65), nan: null, list: [1], k: 'v' }),
    ev('nine_attrs', 3, nine),
    ev('good_two', 4, {}),
  ];
  const db = fakeDb();
  const { reply } = await S().transactTelemetry(db, UID, env('events', items), NOW, {});
  assert.deepEqual(reply, { schemaVersion: 'desktop-telemetry-1', stored: 4, dropped: 10 });
  const stored = db.docs.get(under(db, `telemetry/${UID}/telemetryBatches/`)[0]);
  assert.equal(stored.dropped, 10);
  assert.deepEqual(stored.items.map(i => i.n), ['good_one', 'attrs', 'nine_attrs', 'good_two'], 'the valid neighbours are stored, in order');
  assert.deepEqual(stored.items[1].a, { ok: true, k: 'v' }, 'a nested object, a __x__ key, a leading digit, a dot, a 65-char string, null and an array drop only that entry');
  assert.deepEqual(Object.keys(stored.items[2].a), ['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7'], 'a 9th attribute drops only that entry');
  assert.deepEqual(stored.items[3], { n: 'good_two', t: 4, a: {} });
  assert.equal(D().sanitizeEventItem({ n: 'e', t: 0, a: 'not an object' }).a, undefined, 'a non-object a is dropped, the item kept');
  // Crash items: m is required; scene and up are checked; text is truncated.
  const c = D().sanitizeCrashItem({ m: 'msg '.repeat(150), s: 'at f '.repeat(200) + '\u0000\u0007\n\t' + 'at g '.repeat(300), scene: 'Bad/Scene', up: 1.5, log: 7 });
  assert.equal(c.m.length, 512); assert.equal(c.s.length, 2048); assert.ok(c.s.includes('\n\t') && !c.s.includes('\u0000') && !c.s.includes('\u0007'));
  assert.equal(c.scene, 'unknown'); assert.equal(c.up, null); assert.equal(c.log, '');
  for (const bad of [{ s: 'x' }, { m: 5 }, 'x', null, { m: 'x', pad: 'p'.repeat(4100) }]) assert.equal(D().sanitizeCrashItem(bad), null, JSON.stringify(bad).slice(0, 40));
  const cdb = fakeDb();
  const cr = await S().transactTelemetry(cdb, UID, env('crash', [crash(), { s: 'no message' }, crash({ scene: 'TideHollow' })]), NOW, {});
  assert.deepEqual(cr.reply, { schemaVersion: 'desktop-telemetry-1', stored: 2, dropped: 1 });
  assert.equal(under(cdb, `telemetry/${UID}/telemetryCrashes/`).length, 2);
});

test('T1f PII scrub: emails, JWTs, API keys, long tokens, home and app-container paths, IPs and the caller uid never reach storage', async () => {
  S().resetTelemetryMemo();
  const email = 'pilot' + '@' + 'example.com';
  const jwt = ['ey' + 'JhbGciOiJub25lIn0', 'ey' + 'JzdWIiOiJ1aWRfYWxpY2UifQ', 'c2lnbmF0dXJlLWZha2U'].join('.');
  const apiKey = 'AI' + 'za' + 'Sy' + 'F'.repeat(33);
  const token = 'r'.repeat(60) + 'T'.repeat(60);
  const home = '/Users/' + 'janedoe' + '/Projects/HoloCity/Assets/x.cs';
  const container = '/private/var/mobile/Containers/Data/Application/' + '0A1B2C3D-1111-2222-3333-444455556666' + '/Documents/save.json';
  const linuxHome = '/home/' + 'janedoe' + '/build.log', winHome = 'C:\\Users\\' + 'janedoe' + '\\AppData\\x.txt';
  const ip = '192.168.' + '1.23';
  const raw = `login ${email} bearer ${jwt} key=${apiKey} refresh=${token} at ${home} file ${container} ${linuxHome} ${winHome} from ${ip} for ${UID}`;
  const probes = [email, jwt, apiKey, token, 'janedoe', '0A1B2C3D-1111-2222-3333-444455556666', ip, UID];
  for (const p of probes) assert.ok(raw.includes(p), `control: the raw input contains ${p.slice(0, 12)}…`);
  const scrubbed = D().scrubTelemetryText(raw, UID);
  for (const p of probes) assert.equal(scrubbed.includes(p), false, `scrubbed: ${p.slice(0, 12)}…`);
  for (const mark of ['<email>', '<jwt>', '<key>', '<token>', '/Users/<user>', '<app-container>', '/home/<user>', 'C:\\Users\\<user>', '<ip>', '<uid>']) assert.ok(scrubbed.includes(mark), mark);
  assert.equal(scrubbed.includes('/private/var/mobile'), false, 'the container path in front of the UUID goes too');
  // Unity's own frames survive: the 32-zero <000…> module id is under the 40-char token rule; class paths keep their dots.
  const frame = 'Holobots.City.CityBoardHost.LateUpdate () [0x00000] in <00000000000000000000000000000000>:0';
  assert.equal(D().scrubTelemetryText(frame, UID), frame);
  assert.equal(D().scrubTelemetryText('version 6000.5.4f1 build 0.9.27', UID), 'version 6000.5.4f1 build 0.9.27', 'three-part versions are not IPs');
  // Every stored string goes through it: crash m/s/log, string attributes and build. Identity scrub fails these lines.
  const db = fakeDb();
  await S().transactTelemetry(db, UID, env('crash', [crash({ m: `Exception for ${email}`, s: `at ${home}\n${container}`, log: `${jwt}\n${ip}\n${UID}` })], { build: `0.9.27/${UID}` }), NOW, {});
  await S().transactTelemetry(db, UID, env('events', [ev('purchase', 1, { item: email, by: UID, ok: true })]), NOW, {});
  const text = JSON.stringify([...db.docs.entries()].filter(([k]) => k !== `telemetry/${UID}`).map(([, v]) => v)) + JSON.stringify(db.docs.get(`telemetry/${UID}`).lastBuild);
  for (const p of probes.filter(p => p !== token && p !== apiKey)) assert.equal(text.includes(p), false, `stored: ${p.slice(0, 12)}…`);
  assert.ok(text.includes('<email>') && text.includes('<uid>') && text.includes('<jwt>'));
  // A short id (tests, legacy) is not replaced literally: it would match ordinary words.
  assert.equal(D().scrubTelemetryText('bad bob', 'bob'), 'bad bob');
});

test('T1g limits (pure admitTelemetry): 120 calls per hour, 5,000 event items and 50 crashes per UTC day; a crossing batch is throttled whole', () => {
  const { admitTelemetry, TELEMETRY_LIMITS } = D();
  assert.deepEqual({ ...TELEMETRY_LIMITS }, { callsPerHour: 120, eventItemsPerDay: 5000, crashesPerDay: 50 });
  let meta;
  for (let i = 1; i <= 120; i++) { const r = admitTelemetry(meta, NOW + i, 'events', 1); assert.equal(r.admitted, true, `call ${i}`); meta = r.meta; }
  assert.equal(meta.hourCalls, 120);
  const over = admitTelemetry(meta, NOW + 121, 'events', 1);
  assert.equal(over.admitted, false, 'call 121 is throttled');
  assert.equal(over.retryAtMs, (Math.floor(NOW / HOUR) + 1) * HOUR, 'until the next UTC hour');
  // Control: the same 121st call is admitted when the limit is lifted, so the throttle is the limit and nothing else.
  assert.equal(admitTelemetry(meta, NOW + 121, 'events', 1, { ...TELEMETRY_LIMITS, callsPerHour: Infinity }).admitted, true);
  const nextHour = admitTelemetry(meta, (Math.floor(NOW / HOUR) + 1) * HOUR, 'events', 1);
  assert.equal(nextHour.admitted, true); assert.equal(nextHour.meta.hourCalls, 1); assert.equal(nextHour.meta.dayItems, 121, 'the day counter carries over the hour');
  // Day caps.
  const dayMeta = { schemaVersion: 'desktop-telemetry-meta-1', hour: 0, hourCalls: 0, day: new Date(NOW).toISOString().slice(0, 10), dayItems: 4990, dayCrashes: 45 };
  assert.equal(admitTelemetry(dayMeta, NOW, 'events', 10).admitted, true, 'exactly 5,000');
  const cross = admitTelemetry(dayMeta, NOW, 'events', 11);
  assert.equal(cross.admitted, false, '5,001 crosses the cap: the whole batch is throttled');
  assert.equal(cross.retryAtMs, Date.UTC(2026, 11, 3), 'until the next UTC day');
  assert.equal(admitTelemetry(dayMeta, NOW, 'crash', 5).admitted, true, 'exactly 50');
  assert.equal(admitTelemetry(dayMeta, NOW, 'crash', 6).admitted, false, '51 crosses the crash cap');
  assert.equal(admitTelemetry(dayMeta, NOW, 'events', 0).admitted, true, 'the crash cap does not limit events');
  const tomorrow = admitTelemetry({ ...dayMeta, dayItems: 5000, dayCrashes: 50 }, Date.UTC(2026, 11, 3, 0, 0, 1), 'events', 50);
  assert.equal(tomorrow.admitted, true); assert.equal(tomorrow.meta.dayItems, 50); assert.equal(tomorrow.meta.dayCrashes, 0);
  // A stored meta of an unknown shape counts as fresh (only this server writes it).
  for (const junk of [null, 'x', [], { hour: 'now', hourCalls: -5, day: 7, dayItems: 1.5 }]) assert.equal(admitTelemetry(junk, NOW, 'events', 1).admitted, true);
});

test('T1g store: the 121st call in an hour writes nothing, the memo then answers without a read, and the next hour is admitted', async () => {
  S().resetTelemetryMemo();
  const db = fakeDb();
  for (let i = 0; i < 120; i++) assert.equal((await S().transactTelemetry(db, UID, env('events', [ev()]), NOW + i, {})).reply.stored, 1);
  const writes = db.log.writes.length, reads = db.log.reads;
  const throttled = await S().transactTelemetry(db, UID, env('events', [ev(), ev()]), NOW + 200, {});
  assert.deepEqual(throttled.reply, { schemaVersion: 'desktop-telemetry-1', stored: 0, dropped: 2, throttled: true });
  assert.equal(db.log.writes.length, writes, 'a throttled call writes nothing');
  assert.equal(db.log.reads, reads + 1, 'one read decided it');
  assert.equal(S().telemetryMemoSize(), 1);
  const memo = await S().transactTelemetry(db, UID, env('events', [ev()]), NOW + 300, {});
  assert.equal(memo.reply.throttled, true); assert.equal(db.log.reads, reads + 1, 'the memo answered without a read');
  const other = await S().transactTelemetry(db, 'uid_bobby', env('events', [ev()]), NOW + 300, {});
  assert.equal(other.reply.stored, 1, 'another pilot is not throttled');
  const nextHour = await S().transactTelemetry(db, UID, env('events', [ev()]), (Math.floor(NOW / HOUR) + 1) * HOUR, {});
  assert.equal(nextHour.reply.stored, 1, 'the next UTC hour is admitted');
  assert.equal(db.docs.get(`telemetry/${UID}`).hourCalls, 1);
  assert.equal(db.docs.get(`telemetry/${UID}`).dayItems, 121);
});

test('T1g store: a daily cap blocks only its own kind (a pilot over the event cap still reports crashes, and the reverse)', async () => {
  S().resetTelemetryMemo();
  const db = fakeDb(), day = new Date(NOW).toISOString().slice(0, 10);
  db.docs.set(`telemetry/${UID}`, { schemaVersion: 'desktop-telemetry-meta-1', hour: 0, hourCalls: 0, day, dayItems: 5000, dayCrashes: 0 });
  const overEvents = await S().transactTelemetry(db, UID, env('events', [ev()]), NOW, {});
  assert.equal(overEvents.reply.throttled, true, 'the 5,001st event item is throttled');
  const reads = db.log.reads;
  assert.equal((await S().transactTelemetry(db, UID, env('events', [ev()]), NOW + 1, {})).reply.throttled, true);
  assert.equal(db.log.reads, reads, 'the events memo answered without a read');
  const crashAfter = await S().transactTelemetry(db, UID, env('crash', [crash()]), NOW + 2, {});
  assert.deepEqual(crashAfter.reply, { schemaVersion: 'desktop-telemetry-1', stored: 1, dropped: 0 }, 'crash reports still land (control for a uid-wide memo)');
  db.docs.set(`telemetry/uid_carol`, { schemaVersion: 'desktop-telemetry-meta-1', hour: 0, hourCalls: 0, day, dayItems: 0, dayCrashes: 50 });
  assert.equal((await S().transactTelemetry(db, 'uid_carol', env('crash', [crash()]), NOW, {})).reply.throttled, true, 'the 51st crash is throttled');
  assert.equal((await S().transactTelemetry(db, 'uid_carol', env('events', [ev()]), NOW + 1, {})).reply.stored, 1, 'events still land');
  // The hourly cap blocks every kind.
  db.docs.set(`telemetry/uid_dave`, { schemaVersion: 'desktop-telemetry-meta-1', hour: Math.floor(NOW / HOUR), hourCalls: 120, day, dayItems: 0, dayCrashes: 0 });
  assert.equal((await S().transactTelemetry(db, 'uid_dave', env('events', [ev()]), NOW, {})).reply.throttled, true);
  const daveReads = db.log.reads;
  assert.equal((await S().transactTelemetry(db, 'uid_dave', env('crash', [crash()]), NOW + 1, {})).reply.throttled, true, 'the hourly memo blocks crashes too');
  assert.equal(db.log.reads, daveReads);
});

test('T1h fingerprint: numbers, addresses and builds do not split a crash; a different top frame does', () => {
  const { crashFingerprint } = D();
  const stack = n => `Holobots.City.CityBoardHost.LateUpdate () [0x000${n}] in <${'a1b2c3d4'.repeat(4)}>:0\nUnityEngine.Object.Instantiate ()\nHolobots.City.Board.Tick ()\nignored fourth frame ${n}`;
  const a = crashFingerprint('IndexOutOfRangeException: index 3 of 2', stack('1a'));
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(crashFingerprint('IndexOutOfRangeException: index 17 of 12', stack('7f')), a, 'different numbers group together');
  assert.equal(crashFingerprint('IndexOutOfRangeException: index 3 of 2', '\n  ' + stack('1a').replace('a1b2c3d4'.repeat(4), 'ffee0099'.repeat(4))), a, 'a different build (module id, blank lines) groups together');
  assert.notEqual(crashFingerprint('IndexOutOfRangeException: index 3 of 2', stack('1a').replace('LateUpdate', 'Update')), a, 'a different top frame splits');
  assert.notEqual(crashFingerprint('NullReferenceException: index 3 of 2', stack('1a')), a, 'a different message splits');
  assert.equal(crashFingerprint('m', 'f1\nf2\nf3\nf4'), crashFingerprint('m', 'f1\nf2\nf3\nother'), 'only the first 3 frames count');
});

test('T1i kill switch: only exactly "1" turns it off; off accepts and drops with no read and no write', async () => {
  S().resetTelemetryMemo();
  const { telemetryOff, TELEMETRY_OFF_FLAG } = D();
  assert.equal(TELEMETRY_OFF_FLAG, 'HOLOCITY_TELEMETRY_OFF');
  assert.equal(telemetryOff({ HOLOCITY_TELEMETRY_OFF: '1' }), true);
  for (const v of [undefined, '', '0', 'true', 'TRUE', 'yes', ' 1', '1 ']) assert.equal(telemetryOff({ HOLOCITY_TELEMETRY_OFF: v }), false, JSON.stringify(v));
  const db = fakeDb();
  const off = await S().transactTelemetry(db, UID, env('events', [ev(), ev()]), NOW, { HOLOCITY_TELEMETRY_OFF: '1' });
  assert.deepEqual(off.reply, { schemaVersion: 'desktop-telemetry-1', stored: 0, dropped: 2, off: true });
  assert.equal(db.log.reads + db.log.writes.length + db.log.transactions, 0);
  await assert.rejects(() => S().transactTelemetry(db, UID, { kind: 'x' }, NOW, { HOLOCITY_TELEMETRY_OFF: '1' }), isInvalid, 'a bad envelope is still refused while off');
  const on = await S().transactTelemetry(db, UID, env('events', [ev()]), NOW, { HOLOCITY_TELEMETRY_OFF: '0' });
  assert.equal(on.reply.stored, 1, 'control: "0" stays on and writes');
});

test('T1j wrapper: no auth is unauthenticated, a server token is permission-denied, a bad envelope is invalid-argument; all before any Firestore access', async () => {
  const { desktopTelemetry } = require('../lib/desktop/desktopTelemetry.js');
  const data = env('events', [ev()]);
  await assert.rejects(() => desktopTelemetry.run({ data }), e => e.code === 'unauthenticated');
  await assert.rejects(() => desktopTelemetry.run({ auth: { uid: 'server', token: { holoServer: true } }, data }), e => e.code === 'permission-denied' && e.message === 'server_not_allowed');
  await assert.rejects(() => desktopTelemetry.run({ auth: { uid: UID, token: {} }, data: { ...data, uid: 'bob' } }), e => e.code === 'invalid-argument' && e.details?.rejectionCode === 'invalid_request');
  const saved = process.env.HOLOCITY_TELEMETRY_OFF;
  process.env.HOLOCITY_TELEMETRY_OFF = '1';
  try {
    assert.deepEqual(await desktopTelemetry.run({ auth: { uid: UID, token: {} }, data }), { schemaVersion: 'desktop-telemetry-1', stored: 0, dropped: 1, off: true }, 'the deployed kill switch reaches the wrapper (no Firestore in this process)');
  } finally { if (saved === undefined) delete process.env.HOLOCITY_TELEMETRY_OFF; else process.env.HOLOCITY_TELEMETRY_OFF = saved; }
});

test('T1k account deletion lists telemetry/{uid}; rules carry the explicit deny block (same effect as the default deny)', async () => {
  const { deleteUserData } = require('../lib/account/deleteUserAccount.js');
  const deleted = [];
  const stub = { recursiveDelete: async ref => { deleted.push(ref.path); }, doc: path => ({ path }),
    collection: () => ({ where: () => ({ get: async () => ({ docs: [] }) }) }),
    runTransaction: async fn => fn({ get: async () => ({ exists: false }), set: () => {} }) };
  await deleteUserData(stub, 'u1');
  assert.ok(deleted.includes('telemetry/u1'), 'known-bad (51155cf): account deletion left telemetry/{uid} behind');
  const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /match \/telemetry\/\{uid\}\/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/);
  assert.ok(rules.indexOf('match /telemetry/{uid}') < rules.indexOf('---- default deny'), 'inside the service block, before the default deny');
});

/**
 * Captures what the REAL firebase-functions logger writes: one JSON line per entry on stderr (ERROR, WARNING) or stdout, which is
 * what Cloud Logging parses (the logger keeps console.* references taken when it loads, so only the stream writes can be caught).
 * Lines that are log entries are kept and swallowed; any other output passes through.
 */
function captureLoggerEntries() {
  const entries = [], raw = [], saved = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    saved.push([stream, write]);
    stream.write = function (chunk, ...rest) {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const lines = text.split('\n').filter(l => l.length > 0);
      const parsed = lines.map(l => { try { const o = JSON.parse(l); return o !== null && typeof o === 'object' && typeof o.severity === 'string' ? o : null; } catch { return null; } });
      if (lines.length === 0 || !parsed.every(Boolean)) return write.call(this, chunk, ...rest);
      raw.push(text); entries.push(...parsed);
      const done = rest.find(r => typeof r === 'function'); if (done) done();
      return true;
    };
  }
  return { take: () => ({ entries: entries.splice(0), raw: raw.splice(0).join('') }), restore: () => { for (const [stream, write] of saved) stream.write = write; } };
}

// A store failure is never silent, and its scrubbed text reaches Cloud Logging. The wrapper
// is driven with the admin db's runTransaction replaced (no emulator, no network) and the REAL firebase-functions logger, whose
// structured entries are read back from the process output: the logger writes its own `message` and `severity` over the data
// object's keys, so a failure text sent under `message` would be lost.
test('T1l a store failure writes one telemetry_store_failed ERROR entry through the real logger (code, name, scrubbed detail; never the uid or payload) before unavailable', async () => {
  const { desktopTelemetry } = require('../lib/desktop/desktopTelemetry.js');
  const admin = require('../lib/admin.js');
  const saved = { own: Object.prototype.hasOwnProperty.call(admin.db, 'runTransaction'), run: admin.db.runTransaction };
  const secret = 'listing.probe_secret_item', email = 'pilot' + '@' + 'example.com';
  const data = env('events', [ev('purchase', 5, { item: secret, price: 50, ok: true })]);
  const request = { auth: { uid: UID, token: {} }, data };
  const unavailable = e => e.code === 'unavailable' && e.details?.rejectionCode === 'unavailable';
  const capture = captureLoggerEntries();
  let contention, typeError, refused;
  try {
    S().resetTelemetryMemo();
    const failure = Object.assign(new Error(`9 FAILED_PRECONDITION: too much contention on projects/demo/databases/(default)/documents/telemetry/${UID}/telemetryBatches/b7 (${email})`), { code: 9 });
    admin.db.runTransaction = async () => { throw failure; };
    await assert.rejects(() => desktopTelemetry.run(request), unavailable);
    contention = capture.take();
    // Any other failure (a bug thrown outside Firestore) is logged the same way; the code is null when the error has none.
    admin.db.runTransaction = async () => { throw new TypeError(`Cannot read properties of undefined (reading 'x') for ${UID}`); };
    await assert.rejects(() => desktopTelemetry.run(request), unavailable);
    typeError = capture.take();
    // Control: a refused envelope is the client's error, not a store failure: no entry.
    await assert.rejects(() => desktopTelemetry.run({ ...request, data: { ...data, uid: 'bob' } }), e => e.code === 'invalid-argument');
    refused = capture.take();
  } finally {
    capture.restore();
    if (saved.own) admin.db.runTransaction = saved.run; else delete admin.db.runTransaction;
  }
  const errors = contention.entries.filter(e => e.severity === 'ERROR');
  assert.equal(errors.length, 1, 'a store failure leaves exactly one log line (without it the call answers unavailable and logs nothing)');
  assert.equal(contention.entries.length, 1, 'one entry, nothing else logged');
  const [entry] = errors;
  assert.equal(entry.message.split('\n')[0], 'Error: telemetry_store_failed', 'the logger\'s own message: the event name (as an error stack)');
  assert.ok(contention.raw.includes('too much contention'), `the scrubbed failure text reaches Cloud Logging (sent under the data key "message", the logger's own message would overwrite it): ${contention.raw.slice(0, 300)}`);
  assert.deepEqual(Object.keys(entry).sort(), ['code', 'detail', 'message', 'name', 'severity']);
  assert.equal(entry.code, 9); assert.equal(entry.name, 'Error');
  assert.match(entry.detail, /^9 FAILED_PRECONDITION: too much contention on /);
  assert.ok(entry.detail.includes('documents/telemetry/<uid>/telemetryBatches/b7 (<email>)'), entry.detail);
  for (const p of [UID, SID, secret, email, '0.9.27/1a2b3c4d']) assert.equal(contention.raw.includes(p), false, `the written entry holds no ${p}`);
  assert.deepEqual(typeError.entries.map(e => [e.severity, e.message.split('\n')[0], e.code, e.name, e.detail]),
    [['ERROR', 'Error: telemetry_store_failed', null, 'TypeError', "Cannot read properties of undefined (reading 'x') for <uid>"]]);
  assert.equal(typeError.raw.includes(UID), false);
  assert.deepEqual(refused.entries, []);
  // The pure field builder: long messages are capped, control characters flattened, a non-Error throw has no code.
  const f = D().telemetryFailureLog(Object.assign(new Error('word '.repeat(100) + '\n'), { code: 'resource-exhausted' }), UID);
  assert.equal(f.detail.length, D().MAX_FAILURE_TEXT); assert.equal(f.code, 'resource-exhausted');
  assert.deepEqual(D().telemetryFailureLog(`thrown ${UID}`, UID), { code: null, name: 'string', detail: 'thrown <uid>' });
  assert.deepEqual(D().telemetryFailureLog(undefined, UID), { code: null, name: 'undefined', detail: '' });
});

// Privacy: a flush never recreates a deleted account's tree. The emulator cases (real deletion, real sign-up)
// are T2f and T2g in test-desktop-telemetry-emulator.mjs.
test('T1m no pilot profile (account deleted): stored 0, nothing written, not memoised; with the profile the same call lands', async () => {
  S().resetTelemetryMemo();
  const db = fakeDb({ pilots: [] });
  const events = await S().transactTelemetry(db, UID, env('events', [ev(), ev('item_use', 6)]), NOW, {});
  assert.deepEqual(under(db, 'telemetry/'), [], 'a flush for a deleted account does not recreate telemetry/{uid}');
  assert.deepEqual(events.reply, { schemaVersion: 'desktop-telemetry-1', stored: 0, dropped: 2 });
  const crashes = await S().transactTelemetry(db, UID, env('crash', [crash()]), NOW + 1, {});
  assert.deepEqual(crashes.reply, { schemaVersion: 'desktop-telemetry-1', stored: 0, dropped: 1 });
  assert.deepEqual(crashes.crashLogs, [], 'no telemetry_crash line either');
  assert.equal(db.log.writes.length, 0);
  assert.equal(S().telemetryMemoSize(), 0, 'not memoised: a profile that appears is honoured at once');
  // Control: the same pilot with a profile (sign-up writes it before any client sends) is stored.
  db.docs.set(`users/${UID}`, { username: 'probe' });
  assert.equal((await S().transactTelemetry(db, UID, env('events', [ev()]), NOW + 2, {})).reply.stored, 1);
  assert.equal(under(db, `telemetry/${UID}/telemetryBatches/`).length, 1);
  // deleteUserData removes the profile before the telemetry tree: the order the in-transaction profile read relies on.
  const { deleteUserData } = require('../lib/account/deleteUserAccount.js');
  const deleted = [];
  const stub = { recursiveDelete: async ref => { deleted.push(ref.path); }, doc: path => ({ path }),
    collection: () => ({ where: () => ({ get: async () => ({ docs: [] }) }) }),
    runTransaction: async fn => fn({ get: async () => ({ exists: false }), set: () => {} }) };
  await deleteUserData(stub, 'u1');
  assert.ok(deleted.indexOf('users/u1') >= 0 && deleted.indexOf('users/u1') < deleted.indexOf('telemetry/u1'), deleted.join(' '));
});
