// cup-live-1: whole cups on the in-memory Firestore double, with the real entry, fight core and replay check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
import { pinFlags } from './lib/flag-env.mjs';
import { F, recordFightLog, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
import { CONFIG } from './zone-expedition-fixtures.mjs';
const require = createRequire(import.meta.url);
const A = require('../lib/arena/arenaMatchStore.js');
const BR = require('../lib/story/tournamentBracketStore.js');
const C = require('../lib/story/cupLive.js');
const S = require('../lib/story/cupLiveStore.js');
const P = require('../lib/lib/progression.js');

pinFlags({ HOLOCITY_RULES_10: '1', HOLOCITY_RIVAL_SCALING: undefined, HOLOCITY_CUP_LIVE: undefined, HOLOCITY_FIGHT_REPLAY: undefined });
const T0 = Date.UTC(2026, 11, 27, 12), FIGHT = { cupLive: true, fightReplay: true, fightChase: true, fightAttrs: true };
const code = (c, more = () => true) => (e) => e.code === c && more(e);
const dump = (db) => JSON.stringify([...db.docs.entries()].map(([k, v]) => [k, v.data]).sort(([a], [b]) => (a < b ? -1 : 1)));
const ENTRY = { schemaVersion: 'arena-match-1', operation: 'issue', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', tournamentId: 'starter' };
const LIVE = { duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' };
/** Walks in and jabs: a win in seconds for the strong Holobot below. */
const rush = (duel) => recordFightLog(duel, { read: (t) => ({ ...F.idleInput(), moveX: 127, press: t % 8 === 0 ? F.Press.Light : F.Press.None }) }).wire;
const idle = (duel) => recordFightLog(duel, { read: () => F.idleInput() }).wire;

let serial = 0;
function account(strong = true) {
  const db = fakeDb({ now: T0 }), uid = `cup_live_${serial++}`, boost = strong ? 2000 : 0;
  db.put(`users/${uid}`, { holobots: [{ name: 'ACE', level: 21, experience: 0, nextLevelExp: P.calculateExperience(22), attributePoints: 0, boostedAttributes: { attack: boost, defense: boost, health: boost, speed: boost } }],
    arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false } });
  return { db, uid, user: () => db.read(`users/${uid}`), lease: () => db.read(`arenaMatches/${uid}`),
    issue: (extra, options, at = T0) => A.transactArenaMatch(db, uid, { ...ENTRY, requestId: `req_entry_${serial}`, ...extra }, at, options) };
}
async function cup(strong) {
  const a = account(strong), paid = await a.issue(LIVE, FIGHT), matchId = paid.matchId;
  const call = (c, ms, options = FIGHT) => S.transactCupLive(a.db, a.uid, { schemaVersion: 'cup-live-1', matchId, ...c }, T0 + ms, options);
  let n = 0;
  return { ...a, matchId, call, match: () => a.db.read(`arenaMatches/${a.uid}/matches/${matchId}`), started: await call({ operation: 'start' }, 1_000),
    bout: (cupNow, ms) => call({ operation: 'bout', requestId: `req_bout_${++n}`, expectedRound: cupNow.round }, ms) };
}

test('switched off: a cup issue with the live fields is refused before any charge; without them it is today\'s cup', async () => {
  const a = account(), before = dump(a.db);
  for (const options of [{ ...FIGHT, cupLive: false }, {}]) await assert.rejects(a.issue(LIVE, options), code('invalid_request'));
  for (const half of [{ duelInputs: LIVE.duelInputs }, { fightRules: LIVE.fightRules }, { ...LIVE, fightRules: 'duel-rules-9' }]) await assert.rejects(a.issue(half, FIGHT), code('invalid_request'));
  await assert.rejects(a.issue(LIVE, { ...FIGHT, fightAttrs: false }), code('live_unavailable'));
  assert.equal(dump(a.db), before);
  const old = await a.issue({}, FIGHT);
  assert.ok(!('cupLive' in old.match)); assert.equal(old.match.expiresAtMs, T0 + A.ARENA_MATCH_TTL_MS); assert.equal(a.user().holosTokens, 950);
  await assert.rejects(S.transactCupLive(a.db, a.uid, { schemaVersion: 'cup-live-1', operation: 'start', matchId: old.matchId }, T0, FIGHT), code('not_admitted'));
  const start = (w, matchId) => BR.transactTournamentBracket(w.db, w.uid, { schemaVersion: 'arena-bracket-1', operation: 'start', matchId }, T0);
  assert.equal((await start(a, old.matchId)).bracket.round, 0);
  // paid live, started by an app without live bouts: the old cup, and the live way is closed
  const b = account(), paid = await b.issue(LIVE, FIGHT);
  assert.deepEqual(paid.match.cupLive, { schemaVersion: 'cup-live-1', fightRules: 'duel-rules-10' }); assert.equal(paid.match.expiresAtMs, T0 + C.CUP_LIVE_ENTRY_TTL_MS);
  assert.equal((await start(b, paid.matchId)).bracket.entrants.length, 9);
  await assert.rejects(S.transactCupLive(b.db, b.uid, { schemaVersion: 'cup-live-1', operation: 'start', matchId: paid.matchId }, T0 + 1, FIGHT), code('not_admitted'));
});

test('a cup won live: health carried with the rest between bouts, paid once with the prize, the last settle can be sent again', async () => {
  const w = await cup(); let c = w.started.cup, ms = 60_000; const hp = c.entrants[0].currentHealth; let last;
  assert.ok(!('seed' in c));
  while (c.phase === 'ready') {
    const b = await w.bout(c, ms); assert.ok(b.duel.rulesId.startsWith('duel-rules-10:cb_')); assert.equal(b.cup.phase, 'bout_open');
    assert.equal(w.lease().open, true);
    last = { operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel), prizeSchema: 'cup-prize-1', progressionSchema: 'battle-progression-1' };
    const r = await w.call(last, ms + 60_000); assert.equal(r.fightReceipt.winner, 'player');
    c = r.cup; assert.ok(c.entrants[0].currentHealth <= hp); ms += 120_000;
    if (c.phase === 'won') { assert.equal(r.cupPrize.holos, 750); assert.equal(r.settlement.holos, 100); assert.equal(r.storyFlags.tournamentsWon, 1); assert.equal(r.progression.length, 1); }
  }
  assert.equal(c.phase, 'won'); assert.deepEqual([w.match().state, w.lease().open, w.user().wins], ['settled', false, 1]);
  const before = dump(w.db), again = await w.call(last, ms);
  assert.equal(again.alreadyProcessed, true); assert.equal(again.fightReceipt.battleId, last.battleId); assert.equal(again.cupPrize.alreadyPaid, true);
  assert.equal(dump(w.db), before, 'nothing is paid twice');
});

test('a lost bout ends the cup with the loss pay and frees the account', async () => {
  const w = await cup(false), b = await w.bout(w.started.cup, 10_000), r = await w.call({ operation: 'settle', battleId: b.battleId, inputLog: idle(b.duel) }, 200_000);
  assert.equal(r.cup.phase, 'lost'); assert.deepEqual([r.settlement.exp, r.settlement.holos], [28, 0]);
  assert.deepEqual([w.match().settlementReceipt.outcome, w.lease().open, w.user().losses], ['loss', false, 1]);
});

const FREE = (w) => w.db.read(`rivalBattles/${w.uid}/ledger/freeLeaves`), DAY = '2026-12-27';
test('before FIGHT! a bout is left for free and the same fight comes again; the block itself only within 12 s', async () => {
  const w = await cup(), ask = { operation: 'bout', requestId: 'req_restart_1', expectedRound: w.started.cup.round };
  const b = await w.call(ask, 10_000), soon = await w.call(ask, 15_000), late = await w.call(ask, 30_000);
  assert.deepEqual([soon.battleId, soon.duel.seed, soon.alreadyProcessed], [b.battleId, b.duel.seed, true]); assert.ok(late.duelWithheld && !late.duel);
  let c = b.cup, last = b, ms = 10_000;
  for (let n = 1; n <= 5; n++) { // in time: as often as one likes
    const free = await w.call({ operation: 'leave', battleId: last.battleId, leftBeforeFight: true }, ms + 9_000);
    assert.deepEqual([free.free, free.cup.phase, free.cup.open], [true, 'ready', null]); c = free.cup; ms += 60_000;
    assert.equal((await w.call({ operation: 'leave', battleId: last.battleId, leftBeforeFight: true }, ms)).alreadyProcessed, true);
    last = await w.bout(c, ms);
    assert.deepEqual([last.duel.seed, last.opponentId, last.duel.rules.fighters], [b.duel.seed, b.opponentId, b.duel.rules.fighters]); assert.notEqual(last.battleId, b.battleId);
  }
  assert.deepEqual([FREE(w).days[DAY], FREE(w).kept], [{ cup: 5 }, undefined]);
  for (let n = 1; n <= 3; n++) { // late and without a mark: three a day, over all kinds of duel
    const free = await w.call({ operation: 'leave', battleId: last.battleId, leftBeforeFight: true }, ms + 20_000); assert.equal(free.free, true);
    ms += 60_000; last = await w.bout(free.cup, ms);
  }
  const out = await w.call({ operation: 'leave', battleId: last.battleId, leftBeforeFight: true }, ms + 20_000);
  assert.deepEqual([out.free, out.cup.phase, out.settlement], [false, 'forfeited', null]); assert.deepEqual(FREE(w).days[DAY], { cup: 8, late: 3 });
  assert.equal(w.match().settlementReceipt.report.playerFinalHealth, w.match().entrant.currentHealth); assert.deepEqual([w.lease().open, w.user().holosTokens], [false, 950]);
});

test('after FIGHT! the cup is lost by leaving, whatever the leave says', async () => {
  const w = await cup(), b = await w.bout(w.started.cup, 10_000), mark = { operation: 'fight_started', battleId: b.battleId };
  assert.deepEqual(await w.call(mark, 14_000), { schemaVersion: 'cup-live-1', matchId: w.matchId, battleId: b.battleId, started: true, alreadyProcessed: false });
  const before = dump(w.db); assert.equal((await w.call(mark, 15_000)).alreadyProcessed, true); assert.equal(dump(w.db), before);
  const seen = await w.call({ operation: 'resume' }, 15_500); assert.equal(seen.cup.open.started, true); assert.ok(!JSON.stringify(seen).includes('fightStartedAtMs'));
  const again = await w.call({ operation: 'bout', requestId: 'req_bout_1', expectedRound: b.round - 1 }, 16_000); assert.ok(again.duelWithheld);
  const out = await w.call({ operation: 'leave', battleId: b.battleId, leftBeforeFight: true }, 17_000);
  assert.deepEqual([out.free, out.cup.phase, out.cup.endedBy, w.lease().open, FREE(w)], [false, 'forfeited', 'bout_left', false, undefined]);
  assert.equal((await w.call(mark, 18_000)).closedBy, 'bout_left');
});

test('a leave that does not say it came before FIGHT! ends the cup, also in the first second', async () => {
  const w = await cup(), b = await w.bout(w.started.cup, 10_000), out = await w.call({ operation: 'leave', battleId: b.battleId }, 10_500);
  assert.deepEqual([out.free, out.cup.phase, FREE(w)], [false, 'forfeited', undefined]);
});

test('the second and third cup bring their own rival rank, whatever tier was paid', async () => {
  for (const [won, tournamentId, rank] of [[1, 'champion', 'champion'], [2, 'rare', 'rare']]) {
    const a = account(), user = a.user(); a.db.put(`users/${a.uid}`, { ...user, storyFlags: { ...user.storyFlags, tournamentsWon: won } });
    const { matchId } = await a.issue({ ...LIVE, tournamentId, tierId: 'rookie' }, FIGHT), call = (c) => S.transactCupLive(a.db, a.uid, { schemaVersion: 'cup-live-1', matchId, ...c }, T0 + 1_000, FIGHT);
    const { cup: c } = await call({ operation: 'start' }), b = await call({ operation: 'bout', requestId: 'req_rank_1', expectedRound: c.round });
    assert.equal(b.duel.cpu.rank.rank, rank);
  }
});

test('a cup that has begun is fought to its end when the switch goes off; one that has not goes back to the automatic cup', async () => {
  const w = await cup(), b = await w.bout(w.started.cup, 10_000), off = { ...FIGHT, cupLive: false };
  const r = await w.call({ operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel) }, 70_000, off); assert.equal(r.cup.phase, 'ready');
  assert.ok((await w.call({ operation: 'bout', requestId: 'req_bout_off', expectedRound: r.cup.round }, 80_000, off)).duel.rulesId.startsWith('duel-rules-10:'));
  const a = account(), paid = await a.issue(LIVE, FIGHT);
  await assert.rejects(S.transactCupLive(a.db, a.uid, { schemaVersion: 'cup-live-1', operation: 'start', matchId: paid.matchId }, T0 + 1, off), code('live_unavailable'));
  assert.equal((await BR.transactTournamentBracket(a.db, a.uid, { schemaVersion: 'arena-bracket-1', operation: 'start', matchId: paid.matchId }, T0 + 2)).bracket.entrants.length, 9);
});

test('a log that does not replay closes the cup without pay; one that cannot be read changes nothing', async () => {
  const w = await cup(), b = await w.bout(w.started.cup, 10_000), before = dump(w.db);
  await assert.rejects(w.call({ operation: 'settle', battleId: b.battleId, inputLog: '{' }, 60_000), code('invalid_request', (e) => e.detail.reason === 'invalid_log'));
  assert.equal(dump(w.db), before);
  const log = F.parseInputLog(rush(b.duel)); for (let t = 5; t < log.tickCount; t++) log.sides[0].ticks[t] = { ...log.sides[0].ticks[t], moveX: -127 };
  await assert.rejects(w.call({ operation: 'settle', battleId: b.battleId, inputLog: F.inputLogToWire(log) }, 60_000), code('replay_mismatch'));
  assert.deepEqual([w.match().state, w.lease().open, w.user().holosTokens], ['cancelled', false, 950]);
});

test('a bout that ran out after FIGHT! closes the cup before the refusal', async () => {
  const w = await cup(), b = await w.bout(w.started.cup, 10_000); await w.call({ operation: 'fight_started', battleId: b.battleId }, 14_000);
  await assert.rejects(w.call({ operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel) }, 10_001 + C.CUP_LIVE_BOUT_TTL_MS), code('bout_expired'));
  assert.equal(w.lease().open, false);
});

const HOUR = 3_600_000;
test('back later the same day: the cup waits, a bout closed by the app in the countdown comes again, and the cup can still be given up', async () => {
  for (const how of ['resume', 'bout', 'leave']) {
    const w = await cup(), b = await w.bout(w.started.cup, 10_000);
    let r = how === 'bout' ? undefined : await w.call({ operation: how, ...(how === 'leave' ? { battleId: b.battleId, leftBeforeFight: true } : {}) }, 9 * HOUR);
    if (r) assert.deepEqual([r.cup.phase, r.cup.open, r.free], ['ready', null, how === 'leave' ? true : undefined]);
    const again = await w.call({ operation: 'bout', requestId: 'req_evening_1', expectedRound: w.started.cup.round }, 9 * HOUR + 1_000);
    assert.deepEqual([again.duel.seed, again.opponentId], [b.duel.seed, b.opponentId]); assert.deepEqual(FREE(w).days[DAY], { cup: 1, late: 1 });
    assert.equal((await w.call({ operation: 'settle', battleId: again.battleId, inputLog: rush(again.duel) }, 9 * HOUR + 60_000)).cup.phase, 'ready');
    r = await w.call({ operation: 'give_up' }, 23 * HOUR); assert.deepEqual([r.cup.phase, r.cup.endedBy, w.lease().open], ['forfeited', 'gave_up', false]);
  }
});

test('a bout that ran out unmarked: a late result is refused and nothing is written; a leave that says it was after FIGHT!, or a fourth time a day, loses', async () => {
  const w = await cup(), b = await w.bout(w.started.cup, 10_000), late = 10_001 + C.CUP_LIVE_BOUT_TTL_MS, before = dump(w.db);
  await assert.rejects(w.call({ operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel) }, late), code('unknown_bout')); assert.equal(dump(w.db), before);
  await assert.rejects(w.call({ operation: 'leave', battleId: b.battleId }, late), code('bout_expired')); assert.equal(w.lease().open, false);
  const v = await cup(); let c = v.started.cup;
  for (let n = 1; n <= 4; n++) { const at = (n - 1) * 2.3 * HOUR + 10_000; await v.bout(c, at); c = (await v.call({ operation: 'resume' }, at + 2.1 * HOUR)).cup; assert.equal(c.phase, n <= 3 ? 'ready' : 'forfeited'); }
});

test('the sweep closes a live cup nobody came back to, and leaves one that still has time', async () => {
  const { sweepExpiredCupLeases, CUP_LEASE_SWEEP_GRACE_MS } = require('../lib/arena/cupLeaseSweep.js');
  const w = await cup(), page = { docs: [{ id: w.uid, data: w.lease }] }, query = { where: () => query, orderBy: () => query, limit: () => query, get: async () => page };
  const run = (ms) => sweepExpiredCupLeases({ doc: w.db.doc, runTransaction: w.db.runTransaction, collection: () => query }, T0 + ms, { clock: () => 0, writes: true });
  const end = C.CUP_LIVE_ENTRY_TTL_MS + CUP_LEASE_SWEEP_GRACE_MS;
  assert.equal((await run(end)).unexpired, 1); assert.equal(w.lease().open, true);
  const n = await run(end + 1);
  assert.deepEqual([n.forfeited, n.failed, n.refused, w.lease().open, w.match().state], [1, 0, 0, false, 'expired']);
});

test('First Steps: a bout won live in a cup counts, also when the cup is given up later', async () => {
  const I = require('../lib/quests/introQuestStore.js'), Q = require('../lib/lib/introQuests.js'), at = Q.INTRO_QUEST_STEPS.findIndex((s) => s.stepId === 'win_arena_battle');
  for (const fought of [true, false]) {
    const w = await cup();
    w.db.put(`introQuests/${w.uid}`, { schemaVersion: Q.INTRO_QUEST_SCHEMA, currentIndex: at, stepStartedAtMs: T0, rivalWinsAtStepStart: 0,
      claims: Object.fromEntries(Q.INTRO_QUEST_STEPS.slice(0, at).map((s, i) => [s.stepId, { requestId: `old_${i}`, claimedAtMs: T0 - 100, reward: { ...s.reward } }])) });
    if (fought) { const b = await w.bout(w.started.cup, 10_000); await w.call({ operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel) }, 60_000); }
    await w.call({ operation: 'give_up' }, 70_000);
    const claim = I.transactIntroQuest(w.db, w.uid, { operation: 'claim', stepId: 'win_arena_battle', requestId: 'claim_1' }, T0 + 80_000);
    if (fought) assert.equal((await claim).reward.holos, 150); else await assert.rejects(claim);
  }
});

test('an open live cup is named in every refusal it causes; the automatic cup and any other Arena match are not', async () => {
  const R = require('../lib/rival/rivalBattleStore.js'), Z = require('../lib/holozone/holoZoneStore.js'), W = require('../lib/city/wildDuelHost.js'), City = require('../lib/city/cityEncounterHost.js'), H = require('../lib/workshop/workshopHealHost.js'),
    D = require('../lib/vendors/desktopItemsHost.js'), U = require('../lib/duels/duelHealingHost.js'), E = require('../lib/holozone/expeditionStore.js');
  const tries = {
    rival: (w, t) => R.transactRivalBattle(w.db, w.uid, { schemaVersion: 'rival-battle-3', operation: 'issue' }, t),
    court: (w, t) => Z.transactHoloZoneRun(w.db, w.uid, { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId: 'guild_court' }, t),
    arena: (w, t) => w.issue({ requestId: 'req_second_1', tournamentId: undefined }, {}, t),
    expedition: (w, t) => E.transactExpedition(w.db, w.uid, { schemaVersion: 'zone-run-3', operation: 'buy', itemId: 'item.expedition_energy', requestId: 'req_buy_1' }, t, { config: CONFIG }),
    workshop: (w, t) => H.transactWorkshopHeal(w.db, w.uid, { schemaVersion: 'healing-workshop-1', operation: 'heal', requestId: 'req_heal_1' }, t),
    item: (w, t) => D.transactDesktopItems(w.db, w.uid, { schemaVersion: 'desktop-items-2', operation: 'use', itemId: 'item.repair_kit', requestId: 'req_kit_1', holobotId: 'ace' }, t),
    bench: (w, t) => U.transactDuelHealing(w.db, w.uid, { schemaVersion: 'duel-healing-1', operation: 'issue', fielded: ['ace'] }, t),
    wild: async (w, t) => { await City.provisionCityEncounter(w.db, w.uid, { schemaVersion: 'city-encounter-1', operation: 'provisionSpot', spotId: 'kuma_transit' }, 'cd'.repeat(32), t);
      return W.transactWildDuel(w.db, w.uid, { schemaVersion: 'wild-duel-1', operation: 'issue', requestId: 'req_wild_1', spotId: 'kuma_transit', tier: 'light', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-9' }, t, { enabled: true, fightChase: true, fightAttrs: true }); },
  };
  const heals = ['workshop', 'item', 'bench'], said = (e) => e.detail ?? e.extra ?? e.details;
  for (const kind of ['paid', 'fought', 'automatic']) for (const [name, attempt] of Object.entries(tries)) {
    let w;
    if (kind === 'fought') { w = await cup(); const b = await w.bout(w.started.cup, 10_000); await w.call({ operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel) }, 60_000); }
    else { w = account(); w.matchId = (await w.issue(kind === 'paid' ? LIVE : {}, FIGHT)).matchId; }
    w.db.put(`users/${w.uid}`, { ...w.user(), travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, buddyUnits: { light: 1, medium: 0, heavy: 0 } });
    const at = T0 + 120_000, before = w.user();
    await assert.rejects(attempt(w, at), (e) => {
      assert.equal(e.code, heals.includes(name) ? 'arena_no_heal' : 'activity_conflict', `${kind} ${name}`);
      if (kind === 'automatic') assert.equal(said(e)?.reason, undefined, name);
      else assert.deepEqual([said(e)?.reason, said(e)?.cup], ['cup_open', { matchId: w.matchId, tournamentId: 'starter', started: kind === 'fought', expiresAtMs: T0 + C.CUP_LIVE_ENTRY_TTL_MS }], `${kind} ${name}`);
      return true;
    });
    assert.deepEqual(w.user(), before, name);
  }
});

test('CONTINUE and GIVE UP work from the refusal alone, before the first call and after a bout', async () => {
  const a = account(), { matchId } = await a.issue(LIVE, FIGHT), live = (operation, ms) => S.transactCupLive(a.db, a.uid, { schemaVersion: 'cup-live-1', operation, matchId }, T0 + ms, FIGHT);
  assert.equal((await live('start', 1_000)).alreadyProcessed, false); const again = await live('start', 5 * HOUR); assert.deepEqual([again.alreadyProcessed, again.cup.phase], [true, 'ready']);
  await live('give_up', 6 * HOUR); assert.deepEqual([a.lease().open, a.user().holosTokens], [false, 950]);
  const b = account(), paid = await b.issue(LIVE, FIGHT);
  await A.transactArenaMatch(b.db, b.uid, { schemaVersion: 'arena-match-1', operation: 'cancel', matchId: paid.matchId }, T0 + 6 * HOUR); assert.deepEqual([b.lease().open, b.user().holosTokens], [false, 1000]);
});

test('the refusals reach the app with the cup in their details', async () => {
  const { cupRefusal } = require('../lib/lib/arenaActivity.js'), w = await cup(), detail = cupRefusal(w.lease());
  assert.deepEqual(Object.keys(detail), ['reason', 'cup']); for (const raw of [undefined, null, 1, {}, { ...w.lease(), open: false }, { ...w.lease(), cup: undefined }, { ...w.lease(), cup: { tournamentId: 7 } }]) assert.equal(cupRefusal(raw), undefined);
  const { RepairError } = require('../lib/lib/repairItems.js'), { RivalError } = require('../lib/lib/rivalLadder.js'), { ExpeditionError } = require('../lib/holozone/expedition.js');
  const { healRefusalDetails } = require('../lib/lib/healingGuards.js'), { pvpErrorDetails } = require('../lib/pvp/pvpDailyStore.js'), { expeditionRejection } = require('../lib/holozone/expeditionErrors.js');
  assert.deepEqual(healRefusalDetails(new RepairError('arena_no_heal', detail)), { ...detail, rejectionCode: 'arena_no_heal' });
  assert.deepEqual(healRefusalDetails(new RepairError('over_cap', { cap: 9 })), { rejectionCode: 'over_cap' });
  assert.deepEqual(pvpErrorDetails(new RivalError('activity_conflict', undefined, detail)), { ...detail, rejectionCode: 'activity_conflict' });
  assert.deepEqual(expeditionRejection(new ExpeditionError('activity_conflict', detail)).details, { rejectionCode: 'activity_conflict', ...detail });
});

test('a marked bout won out of reach waits two hours for its result, like a rival fight', async () => {
  assert.equal(C.CUP_LIVE_BOUT_TTL_MS, require('../lib/lib/rivalLadder.js').RIVAL_BATTLE_TTL_MS);
  for (const [ms, counts] of [[11 * 60_000, true], [2 * HOUR, true], [2 * HOUR + 1, false]]) {
    const w = await cup(), b = await w.bout(w.started.cup, 10_000); await w.call({ operation: 'fight_started', battleId: b.battleId }, 14_000);
    const sent = w.call({ operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel) }, 10_000 + ms);
    if (counts) assert.equal((await sent).cup.phase, 'ready'); else { await assert.rejects(sent, code('bout_expired')); assert.equal(w.lease().open, false); }
  }
});

test('a live-paid entry started as the automatic cup is that cup: no refusal names it, and it runs out after half an hour', async () => {
  const a = account(), { matchId } = await a.issue(LIVE, FIGHT), at = T0 + 5 * HOUR, old = (operation, t, extra) => BR.transactTournamentBracket(a.db, a.uid, { schemaVersion: 'arena-bracket-1', operation, matchId, ...extra }, t);
  assert.equal(a.lease().cup.started, false); await old('start', at);
  assert.equal('cup' in a.lease(), false);
  await assert.rejects(a.issue({ requestId: 'req_second_1', tournamentId: undefined }, {}, at + 1_000), code('activity_conflict', (e) => e.detail === undefined));
  assert.deepEqual([a.lease().expiresAtMs, a.db.read(`arenaMatches/${a.uid}/matches/${matchId}`).expiresAtMs], [at + A.ARENA_MATCH_TTL_MS, at + A.ARENA_MATCH_TTL_MS]);
  assert.equal((await old('advance', at + 60_000, { expectedRound: 0 })).bracket.round, 1); await old('cancel', at + 120_000).catch(() => {}); assert.equal(a.lease().open, false);
  // near the end of the day the entry's own end holds; an entry paid for the automatic cup keeps its lease as it was written
  const b = account(), late = await b.issue(LIVE, FIGHT), end = b.lease().expiresAtMs; await BR.transactTournamentBracket(b.db, b.uid, { schemaVersion: 'arena-bracket-1', operation: 'start', matchId: late.matchId }, end - 60_000); assert.equal(b.lease().expiresAtMs, end);
  const c = account(), plain = await c.issue({}, FIGHT), before = c.lease(); await BR.transactTournamentBracket(c.db, c.uid, { schemaVersion: 'arena-bracket-1', operation: 'start', matchId: plain.matchId }, T0 + 1_000); assert.deepEqual(c.lease(), before);
});

const { effectiveHealth } = require('../lib/lib/autoHeal.js');
async function hurtCup(share = 0.3) { // walks in hurt
  const a = account(); await a.issue({ requestId: 'req_probe' }, FIGHT); const max = a.db.read(`arenaMatches/${a.uid}/matches/${a.lease().matchId}`).entrant.maxHealth;
  const w = account(), hp = Math.floor(max * share); w.db.put(`users/${w.uid}`, { ...w.user(), holobotVitals: { ace: { currentHealth: hp, maxHealth: max, hpUpdatedAt: T0 } } });
  const { matchId } = await w.issue(LIVE, FIGHT), call = (c, ms) => S.transactCupLive(w.db, w.uid, { schemaVersion: 'cup-live-1', matchId, ...c }, T0 + ms, FIGHT); let n = 0;
  return { ...w, max, hp, matchId, call, started: await call({ operation: 'start' }, 1_000), bout: (c, ms) => call({ operation: 'bout', requestId: `req_bout_${++n}`, expectedRound: c.round }, ms),
    now: (ms) => effectiveHealth(w.user().holobotVitals.ace, T0 + ms) };
}
const healed = (hp, max, ms) => Math.min(max, hp + Math.floor((max * ms) / (6 * HOUR)));

test('a cup eats no natural healing: given up, run out or left, the hours since the last bout count', async () => {
  const none = await hurtCup(); await none.call({ operation: 'give_up' }, 2 * HOUR); assert.equal(none.now(2 * HOUR), healed(none.hp, none.max, 2 * HOUR), 'no bout: since the entry');
  const day = await hurtCup(); await day.call({ operation: 'resume' }, 25 * HOUR); assert.equal(day.now(25 * HOUR), day.max);
  // the cup draws its own seed: a cup whose first bout the script below wins
  let won, b; do { won = await hurtCup(); b = await won.bout(won.started.cup, HOUR); } while (verifyFightReplay(b.duel, rush(b.duel), { battleId: b.battleId }).receipt.winner !== 'player');
  const r = await won.call({ operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel) }, HOUR + 60_000), after = r.cup.entrants[0].currentHealth;
  assert.ok(after < won.max); assert.equal((await won.bout(r.cup, 3 * HOUR)).duel.rules.fighters[0].hp, b.duel.rules.fighters[0].hp, 'in the cup only the rest between bouts');
  await won.call({ operation: 'leave', battleId: (await won.call({ operation: 'resume' }, 3 * HOUR + 1_000)).cup.open.battleId, leftBeforeFight: true }, 3 * HOUR + 2_000);
  await won.call({ operation: 'give_up' }, 4 * HOUR); assert.equal(won.now(4 * HOUR), healed(after, won.max, 3 * HOUR - 60_000)); assert.equal(won.now(5 * HOUR), healed(after, won.max, 4 * HOUR - 60_000), 'and goes on');
  const m = won.db.read(`arenaMatches/${won.uid}/matches/${won.matchId}`); assert.equal(m.settlementReceipt.report.playerFinalHealth, after, 'the record keeps the health of the cup');
  const lost = await hurtCup(), open = await lost.bout(lost.started.cup, HOUR); await lost.call({ operation: 'fight_started', battleId: open.battleId }, HOUR + 4_000);
  await lost.call({ operation: 'leave', battleId: open.battleId }, 2 * HOUR); assert.equal(lost.now(2 * HOUR), healed(lost.hp, lost.max, HOUR), 'a bout that was left: since it was opened');
});

test('a started live cup can be closed by code that does not know it: the old bracket lies beside it, and goes with it', async () => {
  const { cupLeaseAction, CUP_LEASE_SWEEP_GRACE_MS } = require('../lib/arena/cupLeaseSweep.js'), w = await cup(), beside = () => w.db.read(`arenaBrackets/${w.uid}/brackets/${w.matchId}`);
  assert.equal(cupLeaseAction(w.lease(), w.match(), beside(), w.lease().expiresAtMs + CUP_LEASE_SWEEP_GRACE_MS + 1), 'forfeit');
  const before = dump(w.db), old = (operation, extra) => BR.transactTournamentBracket(w.db, w.uid, { schemaVersion: 'arena-bracket-1', operation, matchId: w.matchId, ...extra }, T0 + 60_000);
  for (const [operation, extra] of [['start'], ['resume'], ['advance', { expectedRound: 0 }], ['cancel']]) await assert.rejects(old(operation, extra), code('not_admitted'), operation);
  assert.equal(dump(w.db), before, 'here the old calls cannot touch it');
  await w.call({ operation: 'give_up' }, 90_000); assert.equal(beside(), undefined);
});

test('the sweep closes a live cup whose own record cannot be read, and counts a close once', async () => {
  const { sweepExpiredCupLeases } = require('../lib/arena/cupLeaseSweep.js'), end = C.CUP_LIVE_ENTRY_TTL_MS + HOUR;
  const run = (w, seen) => { const page = { docs: [{ id: w.uid, data: () => w.db.read(`arenaMatches/${w.uid}`) }] }, query = { where: () => query, orderBy: () => query, limit: () => query, get: async () => page };
    const doc = (path) => (seen && path.endsWith(`matches/${w.matchId}`) ? { ...w.db.doc(path), get: async () => ({ exists: true, data: () => seen }) } : w.db.doc(path));
    return sweepExpiredCupLeases({ doc, runTransaction: w.db.runTransaction, collection: () => query }, T0 + end, { clock: () => 0, writes: true }); };
  for (const damage of ['changed', 'gone']) {
    const w = await cup(), path = `arenaBrackets/${w.uid}/live/${w.matchId}`;
    if (damage === 'gone') w.db.docs.delete(path); else w.db.put(path, { ...w.db.read(path), schemaVersion: 'cup-live-9' });
    const n = await run(w); assert.deepEqual([n.forfeited, n.failed, w.lease().open, w.match().state], [1, 0, false, 'expired'], damage);
  }
  const w = await cup(), lease = w.lease(), seen = w.match(); await w.call({ operation: 'resume' }, end - 1); w.db.put(`arenaMatches/${w.uid}`, lease);
  const n = await run(w, seen); assert.deepEqual([n.forfeited, n.alreadyClosed], [0, 1]);
});

test('a commit whose answer got lost: the database client runs the transaction again; the answer is whole and nothing counts twice', async () => {
  const play = async (again) => {
    const a = account(), { matchId } = await a.issue(LIVE, FIGHT), db = { ...a.db, runTransaction: async (fn) => { const r = await a.db.runTransaction(fn); return again ? a.db.runTransaction(fn) : r; } };
    const seen = [], call = async (c, ms) => { const r = await S.transactCupLive(db, a.uid, { schemaVersion: 'cup-live-1', matchId, ...c }, T0 + ms, FIGHT); seen.push([c.operation, Object.keys(r).sort(), r.alreadyProcessed, r.free, r.started, !!r.duel, r.settlement ? [r.settlement.exp, r.settlement.holos, r.settlement.syncPoints, r.settlement.blueprints?.amount] : null, r.cupPrize?.holos, r.storyFlags?.tournamentsWon]); return r; };
    let { cup: c } = await call({ operation: 'start' }, 1_000), ms = 10_000, n = 0;
    const bout = () => call({ operation: 'bout', requestId: `req_bout_${++n}`, expectedRound: c.round }, ms);
    const left = await bout(); await call({ operation: 'leave', battleId: left.battleId, leftBeforeFight: true }, ms + 1_000);
    while (c.phase === 'ready') { const b = await bout(); await call({ operation: 'fight_started', battleId: b.battleId }, ms + 4_000);
      c = (await call({ operation: 'settle', battleId: b.battleId, inputLog: rush(b.duel), prizeSchema: 'cup-prize-1', progressionSchema: 'battle-progression-1' }, ms + 60_000)).cup; ms += 120_000; }
    const { wins, losses, holosTokens, storyFlags } = a.user(); return { seen, end: [c.phase, wins, losses, holosTokens, storyFlags.tournamentsWon, a.lease().open], leaves: a.db.read(`rivalBattles/${a.uid}/ledger/freeLeaves`).days };
  };
  const once = await play(false), twice = await play(true);
  assert.deepEqual(twice.end, once.end); assert.deepEqual(twice.leaves, once.leaves);
  for (const x of [once, twice]) for (const s of x.seen) { assert.ok(s[2] === (x === twice), `${s[0]}: says it was done before`); s[2] = null; }
  const perKind = (x) => Object.fromEntries(x.seen.map((s) => [s[0], s])); assert.deepEqual(perKind(twice), perKind(once));
});
