// C4.1 lock-order STRUCTURE test (emulator, deterministic: no concurrency). Each host transaction runs once through a recording
// proxy of `db` that logs every tx.get / tx.getAll call as its list of paths. Rule: in the transaction under test (the LAST one
// that reads users/{uid}; the pre-transaction sweeps run before it), no read call AFTER the one holding users/{uid} may name a
// per-account doc whose path sorts before "users/". Those are the docs a concurrent commit locks BEFORE it waits on users/{uid}
// (the lock cycle test-lock-order-races-emulator.mjs reproduces). A doc whose id only an earlier read can supply (an issue replay's
// match, a resume without an id) may still be read later; none of the ops below reach one.
// Loopback demo emulator only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { T as ZONE_T, CONFIG, profile as zoneProfile } from './zone-expedition-fixtures.mjs';
const require = createRequire(import.meta.url);
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') || !process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('Loopback demo Firestore emulator only; production forbidden');
const { db } = require('../lib/admin.js');
const { transactArenaGathering } = require('../lib/story/arenaGathering.js');
const { transactTournamentResult } = require('../lib/story/tournamentResultStore.js');
const { tournamentAdmission } = require('../lib/story/arenaTournament.js');
const { transactArenaMatch, ARENA_MIN_SETTLE_MS_CPU } = require('../lib/arena/arenaMatchStore.js');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const { transactExpedition } = require('../lib/holozone/expeditionStore.js');
const { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js');
const { transactDesktopItems } = require('../lib/vendors/desktopItemsHost.js');
const { transactWorkshopHeal } = require('../lib/workshop/workshopHealHost.js');
const { RIVAL_MIN_WIN_MS } = require('../lib/lib/rivalLadder.js');
const { calculateExperience } = require('../lib/lib/progression.js');
const T0 = Date.UTC(2026, 9, 14, 20);
let serial = 0;
const rid = () => `c41s_request_${Date.now()}_${serial++}`;
const bot = (name, level) => ({ name, level, experience: 0, nextLevelExp: calculateExperience(level + 1), attributePoints: 0, boostedAttributes: {} });
async function setup(extra = {}, level = 21) {
  const uid = `c41s_${Date.now()}_${serial++}`;
  await db.doc(`users/${uid}`).set({ storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: true },
    holobots: [bot('ACE', level)], travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, buddyUnits: { light: 0, medium: 0, heavy: 0 },
    holosTokens: 1000, arenaPassses: 20, syncPoints: 0, wins: 0, losses: 0, ...extra });
  return uid;
}
function recording(base) {
  const calls = [];
  const wrapTx = tx => new Proxy(tx, { get(t, k) {
    if (k === 'get') return ref => { calls.push([ref.path]); return t.get(ref); };
    if (k === 'getAll') return (...refs) => { calls.push(refs.map(r => r.path)); return t.getAll(...refs); };
    const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } });
  const proxy = new Proxy(base, { get(t, k) {
    if (k === 'runTransaction') return (fn, o) => { calls.push('BEGIN'); return t.runTransaction(tx => fn(wrapTx(tx)), o); };
    const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } });
  return { db: proxy, calls };
}
/** Late reads (paths) in the LAST transaction attempt that read users/{uid}. */
function lateReads(calls, uid) {
  const begins = calls.map((c, i) => c === 'BEGIN' ? i : -1).filter(i => i >= 0);
  let late = [];
  for (const [n, b] of begins.entries()) {
    const body = calls.slice(b + 1, begins[n + 1] ?? calls.length);
    const at = body.findIndex(c => c.includes(`users/${uid}`));
    if (at < 0) continue;
    late = [];
    for (const c of body.slice(at + 1)) for (const p of c) if (p.includes(uid) && p < 'users/') late.push(p);
  }
  return late;
}
async function check(name, uid, run, { mustSucceed = true } = {}) {
  const rec = recording(db);
  let error;
  try { await run(rec.db); } catch (e) { error = e; }
  if (mustSucceed) assert.equal(error, undefined, `${name}: the op itself must succeed in this fixture (${error?.code ?? error?.message})`);
  assert.ok(rec.calls.some(c => Array.isArray(c) && c.includes(`users/${uid}`)), `${name}: the transaction under test never ran`);
  const late = lateReads(rec.calls, uid);
  assert.deepEqual(late, [], `${name}: read after users/{uid} in a later call: ${late.join(', ')}`);
}
const arena = (d, uid, operation, fields, now = T0) => transactArenaMatch(d, uid, { schemaVersion: 'arena-match-1', operation, ...fields }, now);
const issueFields = () => ({ requestId: rid(), tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE' });
const rival = (d, uid, fields, now = T0) => transactRivalBattle(d, uid, { schemaVersion: 'rival-battle-3', ...fields }, now, () => 0, { issueLegacy: true });

test('C41-S tournament result', async () => {
  const uid = `c41s_${Date.now()}_${serial++}`;
  await db.doc(`users/${uid}`).set({ holobots: [bot('ACE', 2)], travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, buddyUnits: { light: 0, medium: 0, heavy: 0 }, holosTokens: 1000, arenaPassses: 20, syncPoints: 0, wins: 0, losses: 0 });
  await transactArenaGathering(db, uid, { schemaVersion: 'arena-gathering-1' });
  const issued = await arena(db, uid, 'issue', { ...issueFields(), paymentMethod: 'pass' }), id = issued.matchId;
  await arena(db, uid, 'start', { matchId: id });
  await arena(db, uid, 'settle', { matchId: id, playerFinalHealth: issued.match.entrant.currentHealth, opponentFinalHealth: 0, combosCompleted: 0, perfectDefenses: 0 }, T0 + 1500 + ARENA_MIN_SETTLE_MS_CPU);
  const flags = (await db.doc(`users/${uid}`).get()).data().storyFlags;
  await db.doc(`arenaMatches/${uid}/matches/${id}`).update({ tournament: tournamentAdmission(flags, 'starter', issued.match.entrant.level) });
  await check('tournament result', uid, d => transactTournamentResult(d, uid, { schemaVersion: 'arena-tournament-1', tournamentId: 'starter', matchId: id }));
});
test('C41-S Arena issue', async () => {
  const uid = await setup();
  await check('Arena issue', uid, d => arena(d, uid, 'issue', issueFields()));
});
test('C41-S Arena cancel (unstarted)', async () => {
  const uid = await setup();
  const m = await arena(db, uid, 'issue', issueFields());
  await check('Arena cancel', uid, d => arena(d, uid, 'cancel', { matchId: m.matchId }, T0 + 1));
});
test('C41-S expedition issue', async () => {
  const uid = `c41s_${Date.now()}_${serial++}`; await db.doc(`users/${uid}`).set(JSON.parse(JSON.stringify(zoneProfile())));
  await check('expedition issue', uid, d => transactExpedition(d, uid, { schemaVersion: 'zone-run-3', operation: 'issue', requestId: rid(), repairKits: 2, carryExtractionCharge: true }, ZONE_T, { config: CONFIG }));
});
test('C41-S expedition fight (advance)', async () => {
  const uid = `c41s_${Date.now()}_${serial++}`; await db.doc(`users/${uid}`).set(JSON.parse(JSON.stringify(zoneProfile())));
  const call = (d, c) => transactExpedition(d, uid, c, ZONE_T, { config: CONFIG });
  const runId = (await call(db, { schemaVersion: 'zone-run-3', operation: 'issue', requestId: rid(), repairKits: 2, carryExtractionCharge: true })).run.runId;
  await call(db, { schemaVersion: 'zone-run-3', operation: 'move', requestId: rid(), runId, sectorId: 'gate1' });
  await call(db, { schemaVersion: 'zone-run-3', operation: 'move', requestId: rid(), runId, sectorId: 'b1a' });
  await check('expedition fight', uid, d => call(d, { schemaVersion: 'zone-run-3', operation: 'fight', requestId: rid(), runId, playerIntents: ['strike'] }));
});
test('C41-S rival settle', async () => {
  const uid = await setup();
  const i = await rival(db, uid, { operation: 'issue' });
  await check('rival settle', uid, d => rival(d, uid, { operation: 'settle', battleId: i.battleId, didWin: true }, T0 + RIVAL_MIN_WIN_MS));
});
test('C41-S rival issue', async () => {
  const uid = await setup();
  await check('rival issue', uid, d => rival(d, uid, { operation: 'issue' }));
});
test('C41-S HoloZone issue', async () => {
  const uid = await setup();
  await check('zone issue', uid, d => transactHoloZoneRun(d, uid, { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId: 'neonforest' }, T0));
});
test('C41-S healing item use', async () => {
  const uid = await setup({ itemStocks: { repair_kit: 1 }, holobotVitals: { ace: { currentHealth: 10, maxHealth: 172, hpUpdatedAt: T0 } } }, 4);
  await check('healing item use', uid, d => transactDesktopItems(d, uid, { schemaVersion: 'desktop-items-2', operation: 'use', itemId: 'item.repair_kit', holobotId: 'ace', requestId: rid() }, T0));
});
test('C41-S Workshop heal', async () => {
  const uid = await setup({ holobotVitals: { ace: { currentHealth: 10, maxHealth: 172, hpUpdatedAt: T0 } } }, 4);
  await check('Workshop heal', uid, d => transactWorkshopHeal(d, uid, { schemaVersion: 'healing-workshop-1', operation: 'heal', requestId: rid() }, T0));
});
