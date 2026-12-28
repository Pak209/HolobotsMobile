// DECISIONS #43 Firestore-emulator tests: rival host transactions + the starter-Unit grant across every new-pilot path.
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pinFlags, withFlagsAsync } from './lib/flag-env.mjs';
pinFlags({ HOLOCITY_REWARDS_79: undefined }); // these state today's numbers; test-rewards79.mjs states the others
const require = createRequire(import.meta.url);
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Emulator required; never run against production');
process.env.GCLOUD_PROJECT ||= 'demo-holobots-rival-tests';
const { db } = require('../lib/admin.js');
const { Timestamp } = require('firebase-admin/firestore');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const { rivalBattleHost } = require('../lib/rival/rivalBattleHost.js');
const { createGenesisProfile } = require('../lib/account/createGenesisProfile.js');
const { desktopAccountSnapshot } = require('../lib/desktop/desktopAccountSnapshot.js');
const { transactWildEncounter } = require('../lib/acquisition/wildEncounterStore.js');
const L = require('../lib/lib/rivalLadder.js');
const T0 = Date.UTC(2026, 8, 30, 12, 0, 0);
const light = (n, medium = 0, heavy = 0) => ({ light: n, medium, heavy });
let serial = 0;
const newUid = tag => `${tag}_${Date.now()}_${serial++}`;
const setup = async (fields = { buddyUnits: light(0) }) => { const uid = newUid('rival'); await db.doc(`users/${uid}`).set({ holobots: [], holosTokens: 7, ...fields }); return uid; };
const user = async uid => (await db.doc(`users/${uid}`).get()).data();
// Default to rival-battle-2 (#44 tier object); the v1-compat tests below omit schemaVersion like the shipped Unity build.
const rival = (uid, data, now = T0) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-2', ...data }, now);
const V2 = { schemaVersion: 'desktop-account-2' };

test('issue returns a server lineup and persists the battle outside user-writable paths', async () => {
  const uid = await setup({ buddyUnits: light(0), rivalWins: 25 });
  const r = await rival(uid, { operation: 'issue' });
  assert.equal(r.schemaVersion, 'rival-battle-2'); assert.match(r.battleId, /^rb_[0-9a-f]{24}$/); assert.equal(r.tier, 2);
  assert.equal(r.encounter.encounterId, r.battleId); assert.equal(r.encounter.opponentSquad.length, 2); assert.equal(r.encounter.opponentPilot.tier, 'challenger');
  const stored = (await db.doc(`rivalBattles/${uid}/battles/${r.battleId}`).get()).data();
  assert.equal(stored.settlement, null); assert.deepEqual(stored.lineup.opponentSquad, r.encounter.opponentSquad); assert.equal(stored.expiresAtMs, T0 + L.RIVAL_BATTLE_TTL_MS);
});

test('first win of the day grants a Unit; the second does not; next UTC day does; loss counts nothing', async () => {
  const uid = await setup({ buddyUnits: light(0) });
  const play = async (didWin, now) => { const i = await rival(uid, { operation: 'issue' }, now - L.RIVAL_MIN_WIN_MS); return rival(uid, { operation: 'settle', battleId: i.battleId, didWin }, now); };
  let s = await play(true, T0); assert.equal(s.buddyUnitsGranted, 1); assert.equal(s.buddyUnitTierGranted, 'buddy_light'); assert.deepEqual(s.status.buddyUnits, light(1)); assert.equal(s.status.dailyRewardAvailable, false);
  s = await play(true, T0 + 10 * 60000); // spaced past the 5-min rival cooldown (DECISIONS #58 am. 1) assert.equal(s.buddyUnitsGranted, 0); assert.deepEqual(s.status.buddyUnits, light(1));
  s = await play(false, T0 + 20 * 60000); assert.equal(s.buddyUnitsGranted, 0); assert.equal(s.status.rivalWins, 2);
  s = await play(true, T0 + 86400000); assert.equal(s.buddyUnitsGranted, 1);
  const p = await user(uid); assert.deepEqual(p.buddyUnits, light(2)); assert.equal(p.rivalWins, 3); assert.equal(p.rivalRewardDay, '2026-10-01'); assert.equal(p.holosTokens, 7 + 3 * 100 + 25, 'DECISIONS #58: 3 wins + 1 loss (main: 7)');
  const st = await rival(uid, { operation: 'status' }, T0 + 86400000); assert.deepEqual(st.status, { tier: 0, tierLabel: 'rookie', rivalWins: 3, winsToNextTier: 7, rivalsThisTier: 1, dailyRewardAvailable: false, buddyUnits: light(2) });
});

test('parallel duplicate settles grant once and count one win', async () => {
  const uid = await setup({ buddyUnits: light(0), rivalWins: 9 });
  const i = await rival(uid, { operation: 'issue' });
  const rs = await Promise.all(Array.from({ length: 8 }, () => rival(uid, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + L.RIVAL_MIN_WIN_MS)));
  assert.equal(rs.filter(r => !r.alreadyProcessed).length, 1);
  for (const r of rs) { assert.equal(r.buddyUnitsGranted, 1); assert.equal(r.tierBefore, 0); assert.equal(r.tierAfter, 1); }
  const p = await user(uid); assert.equal(p.rivalWins, 10); assert.deepEqual(p.buddyUnits, light(1, 1)); // the daily Light Unit + the tier prize, once
});

test('foreign, unknown and expired battle ids are rejected with nothing written', async () => {
  const alice = await setup(), bob = await setup();
  const i = await rival(alice, { operation: 'issue' });
  const before = await user(bob);
  await assert.rejects(() => rival(bob, { operation: 'settle', battleId: i.battleId, didWin: true }), /unknown_battle/);
  await assert.rejects(() => rival(bob, { operation: 'settle', battleId: 'rb_invented', didWin: true }), /unknown_battle/);
  assert.deepEqual(await user(bob), before);
  await assert.rejects(() => rival(alice, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + L.RIVAL_BATTLE_TTL_MS + 1), /battle_expired/);
  assert.equal((await db.doc(`rivalBattles/${alice}/battles/${i.battleId}`).get()).data().settlement, null);
  await assert.rejects(() => rival(alice, { operation: 'settle', battleId: '../x', didWin: true }), /invalid_request/);
});

test('callable maps rejections to typed codes and requires auth', async () => {
  const uid = await setup();
  await assert.rejects(() => rivalBattleHost.run({ data: { operation: 'status' } }), e => e.code === 'unauthenticated');
  await assert.rejects(() => rivalBattleHost.run({ auth: { uid }, data: { operation: 'settle', battleId: 'rb_nope', didWin: true } }), e => e.code === 'not-found' && e.details.rejectionCode === 'unknown_battle');
  await assert.rejects(() => rivalBattleHost.run({ auth: { uid }, data: { operation: 'grant' } }), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'invalid_request');
  const s = await rivalBattleHost.run({ auth: { uid }, data: { operation: 'status', schemaVersion: 'rival-battle-2' } }); assert.deepEqual(s.status.buddyUnits, light(0));
  await assert.rejects(() => rivalBattleHost.run({ auth: { uid }, data: { operation: 'status', schemaVersion: 'rival-battle-4' } }), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'invalid_request');
});

test('starter Unit exactly once: createGenesisProfile, then desktop snapshot, wild refresh and rival status never re-grant', async () => {
  const uid = newUid('genesis');
  const created = await createGenesisProfile.run({ auth: { uid }, data: { starterHolobot: 'ACE', username: 'Pilot One' } });
  assert.equal(created.created, true); assert.deepEqual((await user(uid)).buddyUnits, light(1));
  assert.equal((await createGenesisProfile.run({ auth: { uid }, data: { starterHolobot: 'KUMA', username: 'Pilot One' } })).created, false);
  const snap = await desktopAccountSnapshot.run({ auth: { uid }, data: V2 }); assert.deepEqual(snap.buddyUnits, light(1)); assert.equal(snap.schemaVersion, 'desktop-account-2');
  assert.deepEqual((await transactWildEncounter(db, uid, { operation: 'refresh' })).buddyUnits, light(1));
  assert.deepEqual((await rival(uid, { operation: 'status' })).status.buddyUnits, light(1));
  assert.deepEqual((await user(uid)).buddyUnits, light(1));
});

test('starter Unit exactly once for a mobile-created profile reached first by parallel desktop/rival reads', async () => {
  const uid = newUid('mobile'); await db.doc(`users/${uid}`).set({ holobots: [{ name: 'ACE' }] });
  const rs = await Promise.all([
    desktopAccountSnapshot.run({ auth: { uid }, data: V2 }), desktopAccountSnapshot.run({ auth: { uid }, data: V2 }),
    rival(uid, { operation: 'status' }), rival(uid, { operation: 'status' }),
    transactWildEncounter(db, uid, { operation: 'refresh' }),
  ]);
  assert.deepEqual(rs.map(r => r.buddyUnits ?? r.status.buddyUnits), Array(5).fill(light(1)));
  assert.deepEqual((await user(uid)).buddyUnits, light(1));
  const spent = newUid('spent'); await db.doc(`users/${spent}`).set({ holobots: [], buddyUnits: 0 });
  assert.deepEqual((await desktopAccountSnapshot.run({ auth: { uid: spent }, data: V2 })).buddyUnits, light(0));
  assert.deepEqual((await user(spent)).buddyUnits, light(0));
});

test('TTL field: every issued battle carries expireAt (Timestamp) = expiry + grace; settle keeps it; replay works inside the grace window', async () => {
  const uid = await setup({ buddyUnits: light(0) });
  const i = await rival(uid, { operation: 'issue' });
  const ref = db.doc(`rivalBattles/${uid}/battles/${i.battleId}`);
  let stored = (await ref.get()).data();
  assert.ok(stored.expireAt instanceof Timestamp, 'expireAt must be a Firestore Timestamp for the TTL policy');
  assert.equal(stored.expireAt.toMillis(), T0 + L.RIVAL_BATTLE_TTL_MS + L.RIVAL_BATTLE_TTL_GRACE_MS);
  assert.equal(stored.expiresAtMs, T0 + L.RIVAL_BATTLE_TTL_MS); assert.equal(i.expiresAtMs, stored.expiresAtMs);
  assert.equal('expireAt' in i, false, 'expireAt is storage-only, not part of the rival-battle-1 reply');
  const first = await rival(uid, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + 60000);
  assert.equal(first.alreadyProcessed, false); assert.equal(first.buddyUnitsGranted, 1);
  stored = (await ref.get()).data();
  assert.equal(stored.expireAt.toMillis(), T0 + L.RIVAL_BATTLE_TTL_MS + L.RIVAL_BATTLE_TTL_GRACE_MS, 'settle must not move expireAt');
  const userAfterSettle = await user(uid);
  // Six days later (past expiresAtMs, inside the grace window): the duplicate replays the original ruling and writes nothing.
  const late = T0 + 6 * 86400000;
  const dup = await rival(uid, { operation: 'settle', battleId: i.battleId, didWin: false }, late);
  assert.equal(dup.alreadyProcessed, true); assert.equal(dup.didWin, true); assert.equal(dup.buddyUnitsGranted, 1);
  assert.deepEqual(await user(uid), userAfterSettle); assert.deepEqual((await ref.get()).data(), stored);
  // An unsettled battle past expiresAtMs is still battle_expired, even though its record has not been cleaned up yet.
  const jAt = T0 + 60000 + L.RIVAL_COOLDOWN_MS; // the first issue after the settle waits out the rival cooldown
  const j = await rival(uid, { operation: 'issue' }, jAt);
  await assert.rejects(() => rival(uid, { operation: 'settle', battleId: j.battleId, didWin: true }, jAt + L.RIVAL_BATTLE_TTL_MS + 1), /battle_expired/);
  // Simulate the TTL delete: a later duplicate settle is unknown_battle and still grants nothing.
  await ref.delete();
  await assert.rejects(() => rival(uid, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + 8 * 86400000), /unknown_battle/);
  assert.deepEqual(await user(uid), userAfterSettle);
});

test('parallel wins on different battles in one UTC day grant the daily Unit once and count every win', async () => {
  const uid = await setup({ buddyUnits: light(0) });
  const issued = []; for (let k = 0; k < L.RIVAL_MAX_OPEN_BATTLES; k++) issued.push(await rival(uid, { operation: 'issue' }));
  const rs = await Promise.all(issued.map(i => rival(uid, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + L.RIVAL_MIN_WIN_MS)));
  assert.equal(rs.reduce((n, r) => n + r.buddyUnitsGranted, 0), 1);
  const p = await user(uid); assert.deepEqual(p.buddyUnits, light(1)); assert.equal(p.rivalWins, L.RIVAL_MAX_OPEN_BATTLES); assert.equal(p.rivalRewardDay, '2026-09-30');
});

test('max 3 open battles: a 4th issue is too_many_open (nothing written); settle or expiry frees a slot', async () => {
  const uid = await setup({ buddyUnits: light(0) });
  const ids = []; for (let k = 0; k < 3; k++) ids.push((await rival(uid, { operation: 'issue' })).battleId);
  const before = { user: await user(uid), battles: (await db.collection(`rivalBattles/${uid}/battles`).get()).size };
  await assert.rejects(() => rival(uid, { operation: 'issue' }, T0 + 1), /too_many_open/);
  assert.deepEqual(await user(uid), before.user); assert.equal((await db.collection(`rivalBattles/${uid}/battles`).get()).size, before.battles);
  assert.deepEqual(Object.keys((await db.doc(`rivalBattles/${uid}`).get()).data().openBattles).sort(), [...ids].sort());
  // A loss settles immediately and frees a slot.
  await rival(uid, { operation: 'settle', battleId: ids[0], didWin: false }, T0 + 2);
  // DECISIONS #58 am. 1: the settle starts the same rival's 5-min cooldown; the freed slot is usable once it ends.
  await assert.rejects(() => rival(uid, { operation: 'issue' }, T0 + 3), /rival_cooldown/);
  const after = T0 + 2 + L.RIVAL_COOLDOWN_MS;
  await rival(uid, { operation: 'issue' }, after);
  await assert.rejects(() => rival(uid, { operation: 'issue' }, after + 1), /too_many_open/);
  // Expiry frees every slot (the last of the three expires at T0 + 3 + TTL); expired entries are pruned from the ledger.
  const fresh = await rival(uid, { operation: 'issue' }, after + L.RIVAL_BATTLE_TTL_MS + 1);
  assert.deepEqual(Object.keys((await db.doc(`rivalBattles/${uid}`).get()).data().openBattles), [fresh.battleId]);
  // The callable maps it to failed-precondition / too_many_open.
  const live = await setup({ buddyUnits: light(0) });
  for (let k = 0; k < 3; k++) await rivalBattleHost.run({ auth: { uid: live }, data: { operation: 'issue' } });
  await assert.rejects(() => rivalBattleHost.run({ auth: { uid: live }, data: { operation: 'issue' } }), e => e.code === 'failed-precondition' && e.details.rejectionCode === 'too_many_open');
});

test('parallel issues never exceed 3 open battles', async () => {
  const uid = await setup({ buddyUnits: light(0) });
  const rs = await Promise.allSettled(Array.from({ length: 8 }, () => rival(uid, { operation: 'issue' })));
  assert.equal(rs.filter(r => r.status === 'fulfilled').length, 3);
  for (const r of rs.filter(r => r.status === 'rejected')) assert.match(String(r.reason), /too_many_open/);
  assert.equal((await db.collection(`rivalBattles/${uid}/battles`).get()).size, 3);
  assert.equal(Object.keys((await db.doc(`rivalBattles/${uid}`).get()).data().openBattles).length, 3);
});

test('too_fast: a win under 20 s after issue is rejected with nothing written; it can settle once 20 s have passed', async () => {
  const uid = await setup({ buddyUnits: light(0) });
  const i = await rival(uid, { operation: 'issue' });
  const ref = db.doc(`rivalBattles/${uid}/battles/${i.battleId}`);
  const before = { user: await user(uid), battle: (await ref.get()).data(), ledger: (await db.doc(`rivalBattles/${uid}`).get()).data() };
  await assert.rejects(() => rival(uid, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + L.RIVAL_MIN_WIN_MS - 1), /too_fast/);
  assert.deepEqual({ user: await user(uid), battle: (await ref.get()).data(), ledger: (await db.doc(`rivalBattles/${uid}`).get()).data() }, before);
  const ok = await rival(uid, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + L.RIVAL_MIN_WIN_MS);
  assert.equal(ok.alreadyProcessed, false); assert.equal(ok.buddyUnitsGranted, 1);
  assert.deepEqual((await db.doc(`rivalBattles/${uid}`).get()).data().openBattles, {});
  const live = await setup({ buddyUnits: light(0) });
  const j = await rivalBattleHost.run({ auth: { uid: live }, data: { operation: 'issue' } });
  await assert.rejects(() => rivalBattleHost.run({ auth: { uid: live }, data: { operation: 'settle', battleId: j.battleId, didWin: true } }), e => e.code === 'failed-precondition' && e.details.rejectionCode === 'too_fast');
  const loss = await rivalBattleHost.run({ auth: { uid: live }, data: { operation: 'settle', battleId: j.battleId, didWin: false } });
  assert.equal(loss.didWin, false);
});

test('#44 per-tier inventory: status reports every tier, the daily win grants Light only, a #43 integer migrates once', async () => {
  const uid = await setup({ buddyUnits: light(0, 2, 1) });
  assert.deepEqual((await rival(uid, { operation: 'status' })).status.buddyUnits, light(0, 2, 1));
  const i = await rival(uid, { operation: 'issue' });
  const s = await rival(uid, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + L.RIVAL_MIN_WIN_MS);
  assert.equal(s.buddyUnitTierGranted, 'buddy_light'); assert.deepEqual(s.status.buddyUnits, light(1, 2, 1)); assert.deepEqual((await user(uid)).buddyUnits, light(1, 2, 1));
  assert.equal((await db.doc(`rivalBattles/${uid}/battles/${i.battleId}`).get()).data().settlement.buddyUnitTierGranted, 'buddy_light');
  const legacy = await setup({ buddyUnits: 4 });
  assert.deepEqual((await rival(legacy, { operation: 'status' })).status.buddyUnits, light(4)); assert.deepEqual((await user(legacy)).buddyUnits, light(4));
  const snap = await desktopAccountSnapshot.run({ auth: { uid: legacy }, data: V2 }); assert.deepEqual(snap.buddyUnits, light(4));
  const legacyZero = await setup({ buddyUnits: 0 });
  assert.deepEqual((await desktopAccountSnapshot.run({ auth: { uid: legacyZero }, data: V2 })).buddyUnits, light(0), 'migrated, no starter');
  assert.deepEqual((await user(legacyZero)).buddyUnits, light(0));
});

// ---- #44 wire versions: v2 on request; the deployed v1 shape for everything else (shipped Unity build) ----
const fixtureDir = new URL('../../Documentation/QA/2026-10-01-buddy-unit-tiers/fixtures/', import.meta.url);
async function exportFixture(name, reply) {
  const text = JSON.stringify(reply, null, 2).replace(/"uid": "[^"]+"/g, '"uid": "<uid>"') + '\n';
  if (/"(?:token|secret|rollSeed|openBattles|expireAt)"\s*:/.test(text)) throw new Error('Unexpected internal field in public reply');
  await mkdir(fixtureDir, { recursive: true }); await writeFile(new URL(name + '.json', fixtureDir), text);
}
const V1_STATUS_KEYS = ['buddyUnits', 'dailyRewardAvailable', 'rivalWins', 'rivalsThisTier', 'tier', 'tierLabel', 'winsToNextTier'];

test('rival-battle-1 (no schemaVersion, as the shipped Unity build sends): exact deployed shape, buddyUnits = total int, same rulings', async () => {
  const uid = await setup({ buddyUnits: light(1, 2, 3), holobots: [{ name: 'ACE', level: 3 }] });
  const host = data => rivalBattleHost.run({ auth: { uid }, data });
  const st = await host({ operation: 'status' });
  assert.equal(st.schemaVersion, 'rival-battle-1'); assert.equal(st.status.buddyUnits, 6); assert.deepEqual(Object.keys(st.status).sort(), V1_STATUS_KEYS);
  const i = await host({ operation: 'issue' }); assert.equal(i.schemaVersion, 'rival-battle-1'); assert.equal(i.status.buddyUnits, 6);
  // The ledger is shared: settle through v1, replay through v2 (and back) returns one ruling.
  await db.doc(`rivalBattles/${uid}/battles/${i.battleId}`).update({ issuedAtMs: Date.now() - L.RIVAL_MIN_WIN_MS - 1000, expiresAtMs: Date.now() + L.RIVAL_BATTLE_TTL_MS });
  const s1 = await host({ operation: 'settle', battleId: i.battleId, didWin: true });
  assert.equal(s1.schemaVersion, 'rival-battle-1'); assert.equal(s1.buddyUnitsGranted, 1); assert.equal('buddyUnitTierGranted' in s1, false); assert.equal(s1.status.buddyUnits, 7);
  assert.deepEqual(Object.keys(s1).sort(), ['alreadyProcessed', 'battleId', 'buddyUnitsGranted', 'didWin', 'schemaVersion', 'status', 'tierAfter', 'tierBefore']);
  const s2 = await host({ operation: 'settle', battleId: i.battleId, didWin: true, schemaVersion: 'rival-battle-2' });
  assert.equal(s2.schemaVersion, 'rival-battle-2'); assert.equal(s2.alreadyProcessed, true); assert.equal(s2.buddyUnitTierGranted, 'buddy_light'); assert.deepEqual(s2.status.buddyUnits, light(2, 2, 3));
  assert.deepEqual((await user(uid)).buddyUnits, light(2, 2, 3));
  await exportFixture('rival-battle-1_settle_compat', s1); await exportFixture('rival-battle-2_settle', s2);
  await exportFixture('rival-battle-2_status', await host({ operation: 'status', schemaVersion: 'rival-battle-2' }));
  // A pilot still on the #43 integer reads the same int through v1 (migrated to the tier map underneath).
  const legacy = await setup({ buddyUnits: 3 });
  const lv1 = await rivalBattleHost.run({ auth: { uid: legacy }, data: { operation: 'status', schemaVersion: 'rival-battle-1' } });
  assert.equal(lv1.status.buddyUnits, 3); assert.deepEqual((await user(legacy)).buddyUnits, light(3));
});

// Key set pinned with HOLOCITY_READINESS_ACCRUE OFF (no syncReadiness); production runs it ON (#72.86), asserted in the next test.
test('desktop-account-1 (no data, as the shipped Unity build sends): deployed fields plus storyFlags/pilotRank, buddyUnits = total int; desktop-account-2 on request', () => withFlagsAsync({ HOLOCITY_READINESS_ACCRUE: undefined }, async () => {
  const uid = await setup({ buddyUnits: light(1, 2, 3), holobots: [{ name: 'ACE', level: 3 }] });
  for (const data of [undefined, {}, { schemaVersion: 'desktop-account-1' }]) {
    const v1 = await desktopAccountSnapshot.run({ auth: { uid }, data });
    assert.equal(v1.schemaVersion, 'desktop-account-1'); assert.equal(v1.buddyUnits, 6);
    assert.equal(v1.pilotRank, 0);
    // + #124 dashboard identity (username, pilotPortraitId, pilotColourwayId, syncPoints, zones), tournamentUnlocks (728854d)
    // and dailyMissionLedger (hardening-2, daily-mission-ledger-1), onboarding (onboarding-host-1, onboarding-1).
    assert.deepEqual(Object.keys(v1).sort(), ['blueprintTiers', 'blueprints', 'buddyUnits', 'dailyMissionLedger', 'holobots', 'onboarding', 'pilotColourwayId', 'pilotPortraitId', 'pilotRank', 'schemaVersion', 'storyFlags', 'syncPoints', 'tournamentUnlocks', 'travelSquad', 'uid', 'username', 'zones']);
  }
  const v2 = await desktopAccountSnapshot.run({ auth: { uid }, data: V2 });
  assert.equal(v2.schemaVersion, 'desktop-account-2'); assert.deepEqual(v2.buddyUnits, light(1, 2, 3));
  await assert.rejects(() => desktopAccountSnapshot.run({ auth: { uid }, data: { schemaVersion: 'desktop-account-9' } }), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'invalid_request');
  await exportFixture('desktop-account-1_compat', await desktopAccountSnapshot.run({ auth: { uid } })); await exportFixture('desktop-account-2', v2);
  // v1 on a never-seen pilot still grants the starter once (reported as 1).
  const fresh = newUid('desk_v1'); await db.doc(`users/${fresh}`).set({ holobots: [] });
  assert.equal((await desktopAccountSnapshot.run({ auth: { uid: fresh } })).buddyUnits, 1); assert.deepEqual((await user(fresh)).buddyUnits, light(1));
  assert.equal((await desktopAccountSnapshot.run({ auth: { uid: fresh } })).buddyUnits, 1);
}));

test('desktop-account-1 with HOLOCITY_READINESS_ACCRUE on (#72.86): adds exactly one key, syncReadiness; everything else unchanged', () => withFlagsAsync({ HOLOCITY_READINESS_ACCRUE: '1' }, async () => {
  const uid = await setup({ buddyUnits: light(1, 2, 3), holobots: [{ name: 'ACE', level: 3 }] });
  const v1 = await desktopAccountSnapshot.run({ auth: { uid }, data: { schemaVersion: 'desktop-account-1' } });
  assert.equal(v1.schemaVersion, 'desktop-account-1'); assert.equal(v1.buddyUnits, 6);
  assert.deepEqual(Object.keys(v1).sort(), ['blueprintTiers', 'blueprints', 'buddyUnits', 'dailyMissionLedger', 'holobots', 'onboarding', 'pilotColourwayId', 'pilotPortraitId', 'pilotRank', 'schemaVersion', 'storyFlags', 'syncPoints', 'syncReadiness', 'tournamentUnlocks', 'travelSquad', 'uid', 'username', 'zones']);
}));

// ---- P33 option A: daily paid caps on the legacy rival settle. At the cap the settle still SUCCEEDS: it closes the
// battle, writes HP, frees the one open slot, starts the cooldown and pays 0 (payoutWithheld 'daily_cap'). ----
const { gatheringRoster } = require('../lib/story/arenaGathering.js');
const { recordFightLog, smartPlayer, verifyFightReplay } = await import('./lib/fight-replay-helpers.mjs');
const CAP_LEGACY = { issueLegacy: true, allowLegacySettlement: true, fightReplay: false };
const capDay = now => new Date(now).toISOString().slice(0, 10);
const capRef = uid => db.doc(`rivalBattles/${uid}/ledger/legacyPayouts`);
const seedCap = (uid, over, day = capDay(T0)) => capRef(uid).set({ schemaVersion: 'legacy-payouts-1', day, rivalWins: 0, rivalLosses: 0, zoneRuns: 0, zoneKits: 0, ...over });
const capCounts = async uid => { const d = (await capRef(uid).get()).data(); return d && { day: d.day, rivalWins: d.rivalWins, rivalLosses: d.rivalLosses }; };
const capSetup = () => setup({ buddyUnits: light(0), holosTokens: 0, rivalWins: 0, storyFlags: { arenaGatheringSeen: true },
  holobots: [{ name: 'ACE', level: 5, experience: 0, nextLevelExp: 400, attributePoints: 0 }],
  travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] } });
// The shipped phone's realtime legacy issue: rival-battle-3 + healthSchema (so ONE open battle at a time).
const phone = (uid, data, now) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', healthSchema: 'rival-health-1', ...data }, now, undefined, CAP_LEGACY);

test('P33 known-bad first: with today\'s 60 paid wins spent, a legacy win pays 0 Holos (base pays 100) and still closes', async () => {
  const uid = await capSetup();
  await seedCap(uid, { rivalWins: 60 });
  const a = await phone(uid, { operation: 'issue' }, T0);
  const s = await phone(uid, { operation: 'settle', battleId: a.battleId, didWin: true, fielded: ['ace'] }, T0 + L.RIVAL_MIN_WIN_MS);
  assert.equal(s.holosGranted, 0, 'over the daily limit the win must pay 0 Holos');
  assert.equal((await user(uid)).holosTokens, 0, 'no Holos reached the account');
  assert.equal(s.payoutWithheld, 'daily_cap');
  assert.deepEqual((await db.doc(`rivalBattles/${uid}`).get()).data().openBattles, {}, 'closed: the slot is free');
});

test('P33 cap: win 60 pays and fills the counter; win 61 closes, pays 0, frees the slot, starts the cooldown; another rival can be issued', async () => {
  const uid = await capSetup();
  await seedCap(uid, { rivalWins: 59 });
  const a = await phone(uid, { operation: 'issue' }, T0);
  assert.equal(a.duel.mode, 'legacy');
  const hp = a.playerCombatants[0].currentHealth;
  const sa = await phone(uid, { operation: 'settle', battleId: a.battleId, didWin: true, fielded: ['ace'], health: [{ holobotId: 'ace', currentHealth: hp - 10 }] }, T0 + L.RIVAL_MIN_WIN_MS);
  assert.equal(sa.holosGranted, 100, 'below the cap: paid'); assert.equal('payoutWithheld' in sa, false);
  assert.deepEqual(await capCounts(uid), { day: capDay(T0), rivalWins: 60, rivalLosses: 0 });
  const u1 = await user(uid);
  assert.equal(u1.holosTokens, 100); assert.equal(u1.rivalWins, 1);
  // over the cap (the ladder pilot rests 5 min first)
  const t2 = T0 + L.RIVAL_MIN_WIN_MS + L.RIVAL_COOLDOWN_MS;
  const b = await phone(uid, { operation: 'issue' }, t2);
  const hp2 = b.playerCombatants[0].currentHealth;
  const sb = await phone(uid, { operation: 'settle', battleId: b.battleId, didWin: true, fielded: ['ace'], health: [{ holobotId: 'ace', currentHealth: hp2 - 7 }] }, t2 + L.RIVAL_MIN_WIN_MS);
  assert.equal(sb.alreadyProcessed, false); assert.equal(sb.didWin, true);
  assert.equal(sb.holosGranted, 0, 'known-bad on base: the over-cap win still pays 100'); assert.equal(sb.payoutWithheld, 'daily_cap');
  assert.equal(sb.buddyUnitsGranted, 0); assert.deepEqual(sb.progression.map(r => r.expGained), [0]);
  const u2 = await user(uid);
  assert.equal(u2.holosTokens, 100, 'no Holos'); assert.equal(u2.rivalWins, 1, 'the win is not counted'); assert.deepEqual(u2.holobots, u1.holobots, 'no EXP');
  assert.equal(u2.emergencyPatches ?? 0, u1.emergencyPatches ?? 0, 'no Repair item');
  assert.equal(u2.holobotVitals.ace.currentHealth, hp2 - 7, 'the HP rows are written');
  const stored = (await db.doc(`rivalBattles/${uid}/battles/${b.battleId}`).get()).data();
  assert.equal(stored.settlement.payoutWithheld, 'daily_cap'); assert.equal(stored.settlement.holosGranted, 0);
  const ledger = (await db.doc(`rivalBattles/${uid}`).get()).data();
  assert.deepEqual(ledger.openBattles, {}, 'the slot is free');
  assert.deepEqual(await capCounts(uid), { day: capDay(T0), rivalWins: 60, rivalLosses: 0 }, 'a capped settle spends no slot');
  // the replay says the same
  const rep = await phone(uid, { operation: 'settle', battleId: b.battleId, didWin: true }, t2 + L.RIVAL_MIN_WIN_MS + 1);
  assert.equal(rep.alreadyProcessed, true); assert.equal(rep.payoutWithheld, 'daily_cap'); assert.equal(rep.holosGranted, 0);
  // cooldown started: the same ladder pilot is refused; a town citizen (another rival) is issued, so no too_many_open lock-out
  const t3 = t2 + L.RIVAL_MIN_WIN_MS + 2;
  await assert.rejects(() => phone(uid, { operation: 'issue' }, t3), /rival_cooldown/);
  const c = await phone(uid, { operation: 'issue', storySchema: 'arena-gathering-1', rivalId: gatheringRoster(uid)[0].citizenId }, t3);
  assert.equal(c.duel.mode, 'legacy'); assert.equal(c.encounter.opponentPilot.pilotId, gatheringRoster(uid)[0].citizenId);
});

test('P33 cap: losses use their own counter; a loss inside the 20 s window pays 0 and spends no slot; yesterday\'s counter is ignored', async () => {
  const uid = await capSetup();
  await seedCap(uid, { rivalWins: 60, rivalLosses: 29 });
  const a = await phone(uid, { operation: 'issue' }, T0);
  const fast = await phone(uid, { operation: 'settle', battleId: a.battleId, didWin: false }, T0 + 10_000);
  assert.equal(fast.holosGranted, 0); assert.equal('payoutWithheld' in fast, false, 'the anti-farm window, not the cap');
  assert.deepEqual(await capCounts(uid), { day: capDay(T0), rivalWins: 60, rivalLosses: 29 }, 'a 0-pay loss spends nothing');
  const t1 = T0 + L.RIVAL_COOLDOWN_MS + 10_000;
  const b = await phone(uid, { operation: 'issue' }, t1);
  const lb = await phone(uid, { operation: 'settle', battleId: b.battleId, didWin: false }, t1 + L.RIVAL_MIN_WIN_MS);
  assert.equal(lb.holosGranted, 25, 'loss 30 is paid although wins are at the cap'); assert.equal('payoutWithheld' in lb, false);
  assert.deepEqual(await capCounts(uid), { day: capDay(T0), rivalWins: 60, rivalLosses: 30 });
  const t2 = t1 + L.RIVAL_MIN_WIN_MS + L.RIVAL_COOLDOWN_MS;
  const c = await phone(uid, { operation: 'issue' }, t2);
  const lc = await phone(uid, { operation: 'settle', battleId: c.battleId, didWin: false }, t2 + L.RIVAL_MIN_WIN_MS);
  assert.equal(lc.holosGranted, 0); assert.equal(lc.payoutWithheld, 'daily_cap');
  // yesterday's full counter: a new UTC day pays again and starts today's count at 1
  const y = await capSetup();
  await seedCap(y, { rivalWins: 60, rivalLosses: 30 }, capDay(T0 - 86400000));
  const d = await phone(y, { operation: 'issue' }, T0);
  const sd = await phone(y, { operation: 'settle', battleId: d.battleId, didWin: true }, T0 + L.RIVAL_MIN_WIN_MS);
  assert.equal(sd.holosGranted, 100); assert.deepEqual(await capCounts(y), { day: capDay(T0), rivalWins: 1, rivalLosses: 0 });
});

test('P33 cap: live duel and resolver wins at the cap are paid and never counted', async () => {
  const ON = { fightReplay: true, issueLegacy: false, allowLegacySettlement: false };
  const mk = async () => { const uid = await setup({ buddyUnits: light(0), holosTokens: 0, holobots: [{ name: 'ACE', level: 99, experience: 0, nextLevelExp: 400, attributePoints: 0 }],
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] } }); await seedCap(uid, { rivalWins: 60, rivalLosses: 30 }); return uid; };
  const a = await mk();
  const ia = await transactRivalBattle(db, a, { schemaVersion: 'rival-battle-3', operation: 'issue', duelInputs: 'duel-inputs-2' }, T0, () => 0.4, { ...ON, fightSeed: () => '44'.repeat(32) });
  assert.equal(ia.duel.mode, 'input-log');
  const log = recordFightLog(ia.duel, smartPlayer(ia.duel, 'ace', 'Legendary')).wire;
  assert.equal(verifyFightReplay(ia.duel, log, { battleId: ia.battleId }).receipt.winner, 'player', 'premise: a verified win');
  const ra = await transactRivalBattle(db, a, { schemaVersion: 'rival-battle-3', operation: 'settle', battleId: ia.battleId, inputLog: log, didWin: false }, T0 + 20000, () => 0.4, ON);
  assert.equal(ra.didWin, true); assert.ok(ra.holosGranted >= 100, 'a live duel win is paid at the cap'); assert.equal('payoutWithheld' in ra, false);
  assert.deepEqual(await capCounts(a), { day: capDay(T0), rivalWins: 60, rivalLosses: 30 }, 'and not counted');
  const b = await mk();
  const ib = await transactRivalBattle(db, b, { schemaVersion: 'rival-battle-3', operation: 'issue', duelSchema: 'duel-receipt-1' }, T0, () => 0.4, ON);
  assert.equal(ib.duel.mode, 'resolver');
  const rb = await transactRivalBattle(db, b, { schemaVersion: 'rival-battle-3', operation: 'settle', battleId: ib.battleId, playerIntents: ['strike'], didWin: false }, T0 + 20000, () => 0.4, ON);
  assert.equal(rb.didWin, true); assert.equal(rb.holosGranted, 100); assert.equal('payoutWithheld' in rb, false);
  assert.deepEqual(await capCounts(b), { day: capDay(T0), rivalWins: 60, rivalLosses: 30 });
});

test('P33 cap: HOLOCITY_LEGACY_PAY_CAP=0 turns the cap off (an over-cap win pays, nothing is counted)', () => withFlagsAsync({ HOLOCITY_LEGACY_PAY_CAP: '0' }, async () => {
  const uid = await capSetup();
  await seedCap(uid, { rivalWins: 60 });
  const a = await phone(uid, { operation: 'issue' }, T0);
  const s = await phone(uid, { operation: 'settle', battleId: a.battleId, didWin: true }, T0 + L.RIVAL_MIN_WIN_MS);
  assert.equal(s.holosGranted, 100); assert.equal('payoutWithheld' in s, false);
  assert.deepEqual(await capCounts(uid), { day: capDay(T0), rivalWins: 60, rivalLosses: 0 });
}));

test('P33 cap: two parallel legacy wins at 59 paid wins: exactly one is paid, the counter ends at 60', async () => {
  const uid = await capSetup();
  await seedCap(uid, { rivalWins: 59 });
  // without healthSchema the legacy issue keeps up to RIVAL_MAX_OPEN_BATTLES open, so two settles can race
  const issue = now => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'issue' }, now, undefined, CAP_LEGACY);
  const a = await issue(T0), b = await issue(T0 + 1);
  const settle = (id, at) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'settle', battleId: id, didWin: true, fielded: ['ace'] }, at, undefined, CAP_LEGACY);
  const both = await Promise.all([settle(a.battleId, T0 + L.RIVAL_MIN_WIN_MS + 1), settle(b.battleId, T0 + L.RIVAL_MIN_WIN_MS + 1)]);
  assert.deepEqual(both.map(s => s.holosGranted).sort((x, y) => x - y), [0, 100], 'one paid, one capped');
  assert.equal(both.filter(s => s.payoutWithheld === 'daily_cap').length, 1);
  assert.equal((await user(uid)).holosTokens, 100);
  assert.deepEqual(await capCounts(uid), { day: capDay(T0), rivalWins: 60, rivalLosses: 0 });
});
