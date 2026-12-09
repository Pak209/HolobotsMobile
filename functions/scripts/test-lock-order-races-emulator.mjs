// C4.1 lock-order race stress tests (emulator). Each test repeats ONE concurrent pair C41_ROUNDS times on fresh accounts and
// fails at the FIRST call rejected with the lock-cycle symptom: gRPC 3 INVALID_ARGUMENT "Transaction is invalid or closed".
// The cycle: transaction A reads users/{uid} alone, then reads doc Q in a later call; transaction B writes Q and users/{uid}, so its
// commit locks Q (every Q here sorts before "users/") and then waits on A's lock on users/{uid}, while A's later read of Q waits on
// B. The Firestore emulator times the read out and closes A; the Node SDK never retries that message, so the call fails after
// about 9 s. The fix reads every fixed-path doc of the transaction in ONE first read (lib/txFirstRead.ts).
// The window is a few milliseconds wide, so the calls start at offsets that sweep C41_SPREAD_MS in 3 ms steps: a same-op test starts
// call k at k x offset; a two-op test sweeps -spread..+spread (a positive offset delays call 1, a negative one call 0). Every round
// also asserts the pair's domain outcome, as the existing race tests do.
// Env: C41_ROUNDS (default 30), C41_SPREAD_MS (the widest offset; default per test), C41_FAN (overrides a same-op test's fan-out).
// Each test's defaults (spread, fan-out) are the ones that made it red for the stated reason on dbe3be7 in calibration.
// Loopback demo emulator only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadavg } from 'node:os';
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
const { transactDuelHealing } = require('../lib/duels/duelHealingHost.js');
const { RIVAL_MIN_WIN_MS } = require('../lib/lib/rivalLadder.js');
const { calculateExperience } = require('../lib/lib/progression.js');

const ROUNDS = Number(process.env.C41_ROUNDS || 30), FAN_ENV = process.env.C41_FAN ? Number(process.env.C41_FAN) : undefined, T0 = Date.UTC(2026, 9, 14, 20);
const spread = fallback => Number(process.env.C41_SPREAD_MS ?? fallback);
let serial = 0;
const uidFor = tag => `c41${tag}_${Date.now()}_${serial++}`;
const rid = tag => `c41_${tag}_${Date.now()}_${serial++}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const bot = (name, level) => ({ name, level, experience: 0, nextLevelExp: calculateExperience(level + 1), attributePoints: 0, boostedAttributes: {} });
async function account(tag, { level = 21, extra = {} } = {}) {
  const uid = uidFor(tag);
  await db.doc(`users/${uid}`).set({ storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: true },
    holobots: [bot('ACE', level)], travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, buddyUnits: { light: 0, medium: 0, heavy: 0 },
    holosTokens: 1000, arenaPassses: 20, syncPoints: 0, wins: 0, losses: 0, ...extra });
  return uid;
}
const arena = (uid, operation, fields = {}, now = T0) => transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', operation, ...fields }, now);
const arenaIssue = (uid, now = T0) => arena(uid, 'issue', { requestId: rid('arena'), tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE' }, now);
const rival = (uid, fields, now = T0) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', ...fields }, now, () => 0, { issueLegacy: true });

/** The lock-cycle symptom (and only it): the emulator closed the transaction while its read waited on a lock. */
const lockCycle = r => r.status === 'rejected' && (r.reason?.code === 3 || /invalid or closed/i.test(String(r.reason?.message)));
/** Runs labelled calls: call k starts k x offset ms after call 0; a negative offset (two calls) delays call 0 instead. */
async function staggered(calls, offsetMs) {
  const delay = k => offsetMs >= 0 ? k * offsetMs : (k === 0 ? -offsetMs : 0);
  return Promise.allSettled(calls.map(([, fn], k) => (delay(k) ? sleep(delay(k)) : Promise.resolve()).then(fn)));
}
function noLockCycle(results, calls, pair, round, offsetMs) {
  const k = results.findIndex(lockCycle);
  if (k >= 0) assert.fail(`C41 LOCK-CYCLE ${pair}: round ${round + 1}/${ROUNDS} (offset ${offsetMs} ms): call ${k} (${calls[k][0]}) rejected: ${results[k].reason?.code} ${String(results[k].reason?.message).split('\n')[0]}`);
}
const refusal = r => r.reason?.code ?? r.reason?.message;
/** One stress test: `round(roundIndex, fan)` prepares fresh state and returns { calls: [[label, fn], ...], check(results) }. */
function stress(name, defaultSpreadMs, round, { signed = false, min = 0, fan: defaultFan = 2 } = {}) {
  test(name, async () => {
    const width = spread(defaultSpreadMs), fan = Math.max(2, FAN_ENV ?? defaultFan), started = Date.now();
    console.log(`# C41 ${name}: rounds=${ROUNDS} spread=${signed ? '+-' : ''}${min ? min + '..' : ''}${width} ms fan=${fan} loadavg=${loadavg().map(x => x.toFixed(2)).join(' ')}`);
    for (let i = 0; i < ROUNDS; i++) {
      const offset = width <= 0 ? 0 : signed ? (i * 3) % (2 * width + 1) - width : min + (i * 3) % (width - min + 1);
      const { calls, check } = await round(i, fan);
      const results = await staggered(calls, offset);
      noLockCycle(results, calls, name, i, offset);
      await check(results, `${name} round ${i + 1} (offset ${offset} ms)`);
    }
    console.log(`# C41 ${name}: ${ROUNDS} rounds clean in ${Date.now() - started} ms loadavg=${loadavg().map(x => x.toFixed(2)).join(' ')}`);
  });
}
const fulfilled = rs => rs.filter(r => r.status === 'fulfilled');
const oneWinsOtherRefused = code => (rs, at) => {
  assert.equal(fulfilled(rs).length, 1, `${at}: exactly one call wins (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
  assert.match(String(refusal(rs.find(r => r.status === 'rejected'))), code, at);
};

// ---- tournament result x2 (story/tournamentResultStore.ts: users -> match -> cupPrizes). The arena-gathering "three historical..." race.
stress('C41-T tournament result x2', 12, async () => {
  const uid = uidFor('t');
  await db.doc(`users/${uid}`).set({ holobots: [bot('ACE', 2)], travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, buddyUnits: { light: 0, medium: 0, heavy: 0 }, holosTokens: 1000, arenaPassses: 20, syncPoints: 0, wins: 0, losses: 0 });
  await transactArenaGathering(db, uid, { schemaVersion: 'arena-gathering-1' });
  const issued = await arena(uid, 'issue', { requestId: rid('cup'), tierId: 'rookie', paymentMethod: 'pass', holobotId: 'ace', opponentName: 'HARE' }), id = issued.matchId;
  await arena(uid, 'start', { matchId: id });
  await arena(uid, 'settle', { matchId: id, playerFinalHealth: issued.match.entrant.currentHealth, opponentFinalHealth: 0, combosCompleted: 0, perfectDefenses: 0 }, T0 + 1500 + ARENA_MIN_SETTLE_MS_CPU);
  const flags = (await db.doc(`users/${uid}`).get()).data().storyFlags;
  await db.doc(`arenaMatches/${uid}/matches/${id}`).update({ tournament: tournamentAdmission(flags, 'starter', issued.match.entrant.level) });
  const call = () => transactTournamentResult(db, uid, { schemaVersion: 'arena-tournament-1', tournamentId: 'starter', matchId: id });
  return { calls: [['tournament result', call], ['tournament result', call]], check: oneWinsOtherRefused(/^already_won$/) };
});

// ---- expedition issue x Arena issue (holozone/expeditionStore.ts issue; arena/arenaMatchStore.ts issue). The zone-expedition :106 race.
stress('C41-X expedition issue x Arena issue', 30, async () => {
  const uid = uidFor('x');
  await db.doc(`users/${uid}`).set(JSON.parse(JSON.stringify(zoneProfile())));
  const enter = () => transactExpedition(db, uid, { schemaVersion: 'zone-run-3', operation: 'issue', requestId: rid('exp'), repairKits: 2, carryExtractionCharge: true }, ZONE_T, { config: CONFIG });
  return { calls: [['expedition issue', enter], ['Arena issue', () => arenaIssue(uid, ZONE_T)]], check: oneWinsOtherRefused(/activity_conflict/) };
}, { signed: true });

// ---- Arena issue xFAN, distinct request ids (the arena-match "distinct Arena request IDs racing" test).
stress('C41-A Arena issue xFAN', 40, async (_i, fan) => {
  const uid = await account('a');
  return { calls: Array.from({ length: fan }, () => ['Arena issue', () => arenaIssue(uid)]), check: (rs, at) => {
    assert.equal(fulfilled(rs).length, 1, `${at}: exactly one issue wins (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    for (const r of rs) if (r.status === 'rejected') assert.match(String(refusal(r)), /activity_conflict/, at);
  } };
}, { min: 12, fan: 5 });   // calibration on dbe3be7: the lock-cycle rounds started the second issue 12-28 ms after the first

// ---- Arena cancel xFAN of one unstarted match (the arena-match "unstarted cancellation..." test).
stress('C41-C Arena cancel xFAN', 24, async (_i, fan) => {
  const uid = await account('c');
  const issued = await arenaIssue(uid);
  const cancel = () => arena(uid, 'cancel', { matchId: issued.matchId }, T0 + 1);
  return { calls: Array.from({ length: fan }, () => ['Arena cancel', cancel]), check: async (rs, at) => {
    assert.equal(fulfilled(rs).length, rs.length, `${at}: every cancel answers (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    assert.equal(fulfilled(rs).filter(r => !r.value.alreadyProcessed).length, 1, `${at}: the refund happens once`);
    assert.equal((await db.doc(`users/${uid}`).get()).data().holosTokens, 1000, `${at}: refunded exactly once`);
  } };
}, { fan: 5 });

// ---- rival settle xFAN of one battle (the pilot-rank / zell-story "parallel duplicate wins..." tests).
stress('C41-R rival settle xFAN', 24, async (_i, fan) => {
  const uid = await account('r');
  const issued = await rival(uid, { operation: 'issue' });
  const settle = () => rival(uid, { operation: 'settle', battleId: issued.battleId, didWin: true }, T0 + RIVAL_MIN_WIN_MS);
  return { calls: Array.from({ length: fan }, () => ['rival settle', settle]), check: async (rs, at) => {
    assert.equal(fulfilled(rs).length, rs.length, `${at}: every settle answers (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    assert.equal(fulfilled(rs).filter(r => !r.value.alreadyProcessed).length, 1, `${at}: the battle settles once`);
    assert.equal((await db.doc(`users/${uid}`).get()).data().pilotRank, 1, `${at}: the win counts once (pilotRank, as the pilot-rank test asserts)`);
  } };
}, { fan: 5 });

// ---- rival issue x Arena issue (rival requireLeaseFree; the arena-match "Arena issue races against Rival and Zone" test, health on:
// a health issue writes users/{uid} with the rival ledger, which closes the cycle on the Arena issue's later rivalBattles read).
stress('C41-RI rival issue x Arena issue', 40, async () => {
  const uid = await account('ri');
  return { calls: [['rival issue', () => rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' })], ['Arena issue', () => arenaIssue(uid)]], check: oneWinsOtherRefused(/activity_conflict/) };
}, { signed: true });

// ---- HoloZone issue x Arena issue (holozone requireLeaseFree; the same arena-match test, zone half, health on: that test's bounded
// "emulator transport retry" branch exists for this pair, and with health the Arena issue is the one that loses).
stress('C41-ZI zone issue x Arena issue', 40, async () => {
  const uid = await account('zi');
  const zone = () => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId: 'neonforest', healthSchema: 'rival-health-1' }, T0);
  return { calls: [['zone issue', zone], ['Arena issue', () => arenaIssue(uid)]], check: oneWinsOtherRefused(/activity_conflict/) };
}, { signed: true });

// ---- desktop items: Repair Kit uses xFAN on one bot, distinct request ids (users -> itemInventories -> receipt read order).
stress('C41-DI healing item use xFAN', 24, async (_i, fan) => {
  const kits = fan;
  const uid = await account('di', { level: 4, extra: { itemStocks: { repair_kit: kits }, holobotVitals: { ace: { currentHealth: 10, maxHealth: 172, hpUpdatedAt: T0 } } } });
  const use = () => transactDesktopItems(db, uid, { schemaVersion: 'desktop-items-2', operation: 'use', itemId: 'item.repair_kit', holobotId: 'ace', requestId: rid('kit') }, T0);
  return { calls: Array.from({ length: kits }, () => ['item use', use]), check: async (rs, at) => {
    const after = (await db.doc(`users/${uid}`).get()).data();
    assert.ok(fulfilled(rs).length >= 1, `${at}: a use lands (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    assert.equal(after.itemStocks?.repair_kit ?? 0, kits - fulfilled(rs).length, `${at}: one kit spent per answered use`);
    for (const r of rs) if (r.status === 'rejected') assert.equal(typeof r.reason?.code, 'string', `${at}: a refusal is a domain refusal (${r.reason?.message})`);
  } };
}, { fan: 4 });

// ---- bench healing item use x duel-healing run settle (the use reads the run after users; the run settle writes run + users).
stress('C41-IH bench item use x run settle', 24, async () => {
  const uid = uidFor('ih');
  await db.doc(`users/${uid}`).set({ storyFlags: { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: true }, holobots: [{ name: 'SHADOW', level: 1 }, { name: 'ACE', level: 1 }],
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['shadow', 'ace'] }, itemStocks: { repair_kit: 2 } });
  const first = await transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'issue', healthSchema: 'rival-health-1' }, T0 - 100_000);
  await transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'settle', battleId: first.battleId, didWin: false, healthSchema: 'rival-health-1', health: first.playerCombatants.map(p => ({ holobotId: p.holobotId, currentHealth: Math.floor(p.currentHealth * .4) })) }, T0 - 99_900);
  await db.doc(`rivalBattles/${uid}`).set({ rivalLastSettledAtMs: {} }, { merge: true });
  const battle = await transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'issue', healthSchema: 'rival-health-1' }, T0);
  const run = await transactDuelHealing(db, uid, { schemaVersion: 'duel-healing-1', operation: 'issue', fielded: ['shadow'] }, T0 + 1000);
  assert.equal((await db.doc(`duelHealingRuns/${uid}`).get()).data().rivalBattleId, battle.battleId, 'the run is bound');
  const rows = Object.entries(run.vitals).map(([holobotId, v]) => ({ holobotId, currentHealth: v.currentHealth }));
  const settle = () => transactDuelHealing(db, uid, { schemaVersion: 'duel-healing-1', operation: 'settle', runId: run.runId, health: rows }, T0 + 5000);
  const use = () => transactDesktopItems(db, uid, { schemaVersion: 'desktop-items-2', operation: 'use', itemId: 'item.repair_kit', holobotId: 'ace', requestId: rid('ih') }, T0 + 5000);
  return { calls: [['bench item use', use], ['run settle', settle]], check: (rs, at) => {
    assert.equal(rs[1].status, 'fulfilled', `${at}: the run settle lands (${refusal(rs[1])})`);
    if (rs[0].status === 'fulfilled') assert.equal(rs[0].value.result.kind, 'duel_repair', `${at}: a use that lands first is the bench heal`);
    else assert.equal(refusal(rs[0]), 'between_battles_only', `${at}: a use after the run closed meets the open rival battle`);
  } };
}, { signed: true });

// ---- Arena settle xFAN of one started CPU match, the same body (the non-issue path: users -> match -> parent -> cpuPayouts).
stress('C41-AS Arena settle xFAN', 24, async (_i, fan) => {
  const uid = await account('as');
  const issued = await arenaIssue(uid), id = issued.matchId;
  await arena(uid, 'start', { matchId: id });
  const settle = () => arena(uid, 'settle', { matchId: id, playerFinalHealth: issued.match.entrant.currentHealth, opponentFinalHealth: 0, combosCompleted: 0, perfectDefenses: 0 }, T0 + 1500 + ARENA_MIN_SETTLE_MS_CPU);
  return { calls: Array.from({ length: fan }, () => ['Arena settle', settle]), check: async (rs, at) => {
    assert.equal(fulfilled(rs).length, rs.length, `${at}: every settle answers (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    assert.equal(fulfilled(rs).filter(r => !r.value.alreadyProcessed).length, 1, `${at}: the match settles once`);
    assert.equal((await db.doc(`users/${uid}`).get()).data().wins, 1, `${at}: one win`);
  } };
});

// ---- Workshop heal x duel-healing run settle (workshop reads the run after users; the run settle writes run + users).
stress('C41-WH workshop heal x run settle', 24, async () => {
  const uid = uidFor('wh');
  await db.doc(`users/${uid}`).set({ storyFlags: { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: true }, holobots: [{ name: 'SHADOW', level: 1 }, { name: 'ACE', level: 1 }],
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['shadow', 'ace'] } });
  const battle = await transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'issue', healthSchema: 'rival-health-1' }, T0);
  const run = await transactDuelHealing(db, uid, { schemaVersion: 'duel-healing-1', operation: 'issue', fielded: ['shadow'] }, T0 + 1000);
  assert.equal((await db.doc(`duelHealingRuns/${uid}`).get()).data().rivalBattleId, battle.battleId, 'the run is bound (no supersede by the workshop sweep)');
  const rows = Object.entries(run.vitals).map(([holobotId, v]) => ({ holobotId, currentHealth: Math.floor(v.currentHealth / 2) }));
  const settle = () => transactDuelHealing(db, uid, { schemaVersion: 'duel-healing-1', operation: 'settle', runId: run.runId, health: rows }, T0 + 2000);
  const heal = () => transactWorkshopHeal(db, uid, { schemaVersion: 'healing-workshop-1', operation: 'heal', requestId: rid('wh') }, T0 + 2000);
  return { calls: [['workshop heal', heal], ['run settle', settle]], check: (rs, at) => {
    assert.equal(rs[1].status, 'fulfilled', `${at}: the run settle lands (${refusal(rs[1])})`);
    assert.equal(rs[0].status, 'rejected', `${at}: the workshop refuses while the rival battle is open`);
    assert.equal(refusal(rs[0]), 'battle_open', at);
  } };
}, { signed: true });

// ---- expedition fight x2, same request (expedition advance: users -> parent -> request, then the run doc). The zone-expedition :67 race.
stress('C41-EA expedition fight x2', 24, async () => {
  const uid = uidFor('ea');
  await db.doc(`users/${uid}`).set(JSON.parse(JSON.stringify(zoneProfile())));
  const call = c => transactExpedition(db, uid, c, ZONE_T, { config: CONFIG });
  const runId = (await call({ schemaVersion: 'zone-run-3', operation: 'issue', requestId: rid('ea'), repairKits: 2, carryExtractionCharge: true })).run.runId;
  await call({ schemaVersion: 'zone-run-3', operation: 'move', requestId: rid('ea'), runId, sectorId: 'gate1' });
  await call({ schemaVersion: 'zone-run-3', operation: 'move', requestId: rid('ea'), runId, sectorId: 'b1a' });
  const fight = { schemaVersion: 'zone-run-3', operation: 'fight', requestId: rid('ea'), runId, playerIntents: ['strike'] };
  return { calls: [['expedition fight', () => call(fight)], ['expedition fight', () => call(fight)]], check: (rs, at) => {
    assert.equal(fulfilled(rs).length, 2, `${at}: both answer (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    assert.equal(fulfilled(rs).filter(r => !r.value.alreadyProcessed).length, 1, `${at}: resolved once`);
    assert.deepEqual(rs[0].value.duelReceipt, rs[1].value.duelReceipt, at);
  } };
});

// ---- expedition issue xFAN, distinct request ids (users -> holoZoneRuns parent -> request read order; the other issue writes all three).
stress('C41-EI expedition issue xFAN', 18, async (_i, fan) => {
  const uid = uidFor('ei');
  await db.doc(`users/${uid}`).set(JSON.parse(JSON.stringify(zoneProfile())));
  const enter = () => transactExpedition(db, uid, { schemaVersion: 'zone-run-3', operation: 'issue', requestId: rid('ei'), repairKits: 2, carryExtractionCharge: true }, ZONE_T, { config: CONFIG });
  return { calls: Array.from({ length: fan }, () => ['expedition issue', enter]), check: async (rs, at) => {
    assert.equal(fulfilled(rs).length, 1, `${at}: exactly one expedition opens (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    for (const r of rs) if (r.status === 'rejected') assert.match(String(refusal(r)), /expedition_open/, at);
    assert.equal((await db.doc(`users/${uid}`).get()).data().itemStocks.repair_kit, zoneProfile().itemStocks.repair_kit - 2, `${at}: the kits move once`);
  } };
}, { min: 6, fan: 4 });   // calibration on dbe3be7: the lock-cycle rounds started the next issue 10-13 ms after the first

// ---- rival issue xFAN with health (users -> zone/arena/run lease docs -> rival ledger read order; the other issue writes ledger + users).
stress('C41-RR rival issue xFAN', 24, async (_i, fan) => {
  const uid = await account('rr');
  const issue = () => rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' });
  return { calls: Array.from({ length: fan }, () => ['rival issue', issue]), check: (rs, at) => {
    assert.equal(fulfilled(rs).length, 1, `${at}: exactly one battle opens (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    for (const r of rs) if (r.status === 'rejected') assert.match(String(refusal(r)), /too_many_open/, at);
  } };
}, { fan: 4 });

// ---- HoloZone issue xFAN with health, two zones (users -> holoZoneRuns -> lease docs read order; the other issue writes runs + users).
stress('C41-ZZ zone issue xFAN', 24, async (_i, fan) => {
  const uid = await account('zz');
  const zones = ['neonforest', 'tidehollow', 'skyreach'];
  return { calls: Array.from({ length: fan }, (_, k) => ['zone issue', () => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId: zones[k % zones.length], healthSchema: 'rival-health-1' }, T0)]), check: (rs, at) => {
    assert.ok(fulfilled(rs).length >= 1, `${at}: a zone run opens (${rs.map(r => r.status === 'fulfilled' ? 'ok' : refusal(r)).join(', ')})`);
    for (const r of rs) if (r.status === 'rejected') assert.equal(typeof r.reason?.code, 'string', `${at}: a refusal is a domain refusal (${r.reason?.message})`);
  } };
}, { fan: 4 });
