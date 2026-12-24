// C3.25 / P21, then C7.25 / P34 (2026-12-24): Starter Cup opponents have the entrant's own level (it was the entrant's level + 2), never
// above the tier's level.
// Through the real arenaMatchHost issue (arena/arenaMatchStore.ts) and tournamentBracketHost start / advance
// (story/tournamentBracketStore.ts) on the in-memory Firestore double (npm test), or on the Firestore emulator when
// FIRESTORE_EMULATOR_HOST and a demo- project are set.
// Before: every cup admission pinned the tier's fixed opponent level (rookie 12, the tier both clients send), so a LV 2 entrant
// met eight LV 12 citizens. Now: the Starter Cup pins min(tier level, entrant level) and admits on the rookie tier only (a
// higher tier would pay its rewards at the capped difficulty). The other cups are unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const emulator = !!process.env.FIRESTORE_EMULATOR_HOST;
if (emulator && (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST) || !process.env.GCLOUD_PROJECT?.startsWith('demo-'))) throw new Error('loopback demo emulator only');
const T0 = Date.UTC(2026, 11, 14, 19, 0, 0);
const db = emulator ? require('../lib/admin.js').db : fakeDb({ now: T0 });
const A = require('../lib/arena/arenaMatchStore.js');
const BR = require('../lib/story/tournamentBracketStore.js');
const P = require('../lib/lib/progression.js');
const { playerCombatant } = require('../lib/lib/rivalLadder.js');
const { duelFighterFromCombatant } = require('../lib/lib/duelResolver.js');

let serial = 0;
const bot = (level) => ({ name: 'ACE', level, experience: 0, nextLevelExp: P.calculateExperience(level + 1), attributePoints: 0, boostedAttributes: {} });
async function pilot(level, tournamentsWon = 0) {
  const uid = `cup_cap_${Date.now()}_${serial++}`;
  await db.doc(`users/${uid}`).set({ holobots: [bot(level)], arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0,
    storyFlags: { arenaGatheringSeen: true, tournamentsWon, arenaArcBuilt: tournamentsWon >= 3, holoZonesArcBuilt: false } });
  return uid;
}
const issue = (uid, extra = {}) => A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: `cup_cap_req_${serial++}`,
  tierId: 'rookie', paymentMethod: 'pass', holobotId: 'ace', opponentName: 'HARE', ...extra }, T0);
const bracket = (uid, operation, matchId, extra = {}) => BR.transactTournamentBracket(db, uid, { schemaVersion: 'arena-bracket-1', operation, matchId, ...extra }, T0 + 1000);
/** Admission + bracket start: the opponent level the match pinned and every citizen's published fighter. */
async function enter(level, tournamentId = 'starter', tournamentsWon = 0, extra = {}) {
  const uid = await pilot(level, tournamentsWon);
  const a = await issue(uid, { tournamentId, ...extra });
  const start = await bracket(uid, 'start', a.matchId);
  return { uid, a, start, citizens: start.bracket.entrants.filter((e) => !e.isPlayer) };
}
/** A citizen's fighter exactly as the host builds it at a level (stats, not only the badge). */
const citizenAt = (holobotId, level) => duelFighterFromCombatant({ ...playerCombatant(holobotId, { name: holobotId.toUpperCase(), level }), tier: 0 });

test('C7.25 known-bad first: a Starter Cup entrant meets opponents of his own level (was his level + 2), stats included', async () => {
  for (const level of [2, 3, 5]) {
    const { a, start, citizens } = await enter(level);
    const cap = level;
    assert.equal(a.match.entrant.level, level);
    assert.ok(a.match.opponent.level <= cap, `entrant LV ${level}: the admission pinned opponent LV ${a.match.opponent.level} > LV ${cap}`);
    assert.equal(a.match.opponent.level, cap, `entrant LV ${level}`);
    assert.equal(citizens.length, 8);
    for (const c of citizens) {
      assert.ok(c.fighter.level <= cap, `entrant LV ${level}: citizen ${c.holobotId} is LV ${c.fighter.level} > LV ${cap}`);
      const pick = (f) => ({ level: f.level, maxHealth: f.maxHealth, attack: f.attack, defense: f.defense, speed: f.speed });
      assert.deepEqual(pick(c.fighter), pick(citizenAt(c.holobotId, cap)), `${c.holobotId}: LV ${cap} stats`);
    }
    assert.equal(start.bracket.entrants.find((e) => e.isPlayer).fighter.level, level);
  }
});

test('C3.25: a Starter Cup issue on any tier but rookie is refused (invalid_request) and spends nothing; rookie keeps the cap', async () => {
  // The match pays its tier's rewards, and the cap held on every tier, so a LV 2 entrant sent on legend would meet LV 2 citizens
  // for legend pay (450 Holos, 20 blueprints). Both clients send rookie, so the Starter Cup now admits on rookie only.
  const uid = await pilot(2);
  const state = async () => [(await db.doc(`users/${uid}`).get()).data(), (await db.doc(`arenaMatches/${uid}`).get()).data() ?? null];
  const before = await state();
  for (const [tierId, opponentName] of [['challenger', 'KUMA'], ['elite', 'TORA'], ['legend', 'WOLF']]) {
    for (const paymentMethod of ['pass', 'tokens']) {
      await assert.rejects(issue(uid, { tournamentId: 'starter', tierId, opponentName, paymentMethod }), (e) => e.code === 'invalid_request', `${tierId} / ${paymentMethod} was admitted`);
    }
  }
  assert.deepEqual(await state(), before, 'a refused Starter Cup issue spends nothing and opens no lease');
  // Control: the same account on rookie is admitted with the cap and spends its one pass.
  const a = await issue(uid, { tournamentId: 'starter' });
  assert.equal(a.match.opponent.level, 2);
  assert.equal((await db.doc(`users/${uid}`).get()).data().arenaPassses, 4);
});

test('C3.25: a capped bracket plays to its end and settles against the capped opponent', async () => {
  const { uid, a, start } = await enter(2);
  let r = start;
  while (!r.bracket.done && r.bracket.playerAlive) r = await bracket(uid, 'advance', a.matchId, { expectedRound: r.bracket.round });
  const settled = (await db.doc(`arenaMatches/${uid}/matches/${a.matchId}`).get()).data();
  assert.equal(settled.state, 'settled');
  assert.equal(settled.opponent.level, 2);
  assert.ok(r.bracket.entrants.every((e) => e.isPlayer || e.fighter.level === 2));
});

test('C3.25 control: the cap only lowers; LV 12 and LV 21 Starter entrants still meet the tier\'s LV 12', async () => {
  for (const level of [12, 21]) {
    const { a, citizens } = await enter(level);
    assert.equal(a.match.opponent.level, 12, `entrant LV ${level}`);
    for (const c of citizens) assert.equal(c.fighter.level, 12, `entrant LV ${level}: ${c.holobotId}`);
  }
});

test('C3.25 control: the Champion, Elite and Legends Cups and Arena practice keep their tiers and opponent levels', async () => {
  const champion = await enter(11, 'champion', 1);
  assert.equal(champion.a.match.opponent.level, 12);
  for (const c of champion.citizens) assert.equal(c.fighter.level, 12);
  const elite = await enter(21, 'rare', 2);
  assert.equal(elite.a.match.opponent.level, 12);
  for (const c of elite.citizens) assert.equal(c.fighter.level, 12);
  // With a higher tier the entrant's-level cap would bite (LV 11 / LV 21); only the Starter Cup has it, so the tier level stands.
  const championHigh = await enter(11, 'champion', 1, { tierId: 'challenger', opponentName: 'KUMA' });
  assert.equal(championHigh.a.match.opponent.level, 24);
  for (const c of championHigh.citizens) assert.equal(c.fighter.level, 24);
  const eliteHigh = await enter(21, 'rare', 2, { tierId: 'elite', opponentName: 'TORA' });
  assert.equal(eliteHigh.a.match.opponent.level, 36);
  for (const c of eliteHigh.citizens) assert.equal(c.fighter.level, 36);
  // The rookie-only rule is the Starter Cup's: Legends (when live) still admits on the legend tier at its fixed LV 45.
  const SF = require('../lib/story/storyFlags.js');
  SF.STORY_CUPS.legendsLive = true;
  try {
    const legends = await enter(31, 'legends', 3, { tierId: 'legend', opponentName: 'WOLF' });
    assert.equal(legends.a.match.opponent.level, 45);
    for (const c of legends.citizens) assert.equal(c.fighter.level, 45);
  } finally { SF.STORY_CUPS.legendsLive = false; }
  // Practice (no cup) at LV 2: the resolver and legacy matches keep the fixed rookie level.
  for (const extra of [{}, { duelSchema: 'duel-receipt-1' }]) {
    const uid = await pilot(2);
    assert.equal((await issue(uid, extra)).match.opponent.level, 12, JSON.stringify(extra));
  }
});

test('C3.25 control: an admission pinned before the change (LV 12) starts its bracket at LV 12, unchanged', async () => {
  const uid = await pilot(2);
  const a = await issue(uid, { tournamentId: 'starter' });
  // The opponent a pre-change admission stored: the tier's fixed level.
  const old = { ...playerCombatant('hare', { name: 'HARE', level: 12 }), name: 'HARE' };
  await db.doc(`arenaMatches/${uid}/matches/${a.matchId}`).update({ opponent: old });
  const start = await bracket(uid, 'start', a.matchId);
  for (const c of start.bracket.entrants.filter((e) => !e.isPlayer)) assert.equal(c.fighter.level, 12, c.holobotId);
});
