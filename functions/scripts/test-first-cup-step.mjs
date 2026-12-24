// C7.25 / P34 (2026-12-24): one bout won in a cup is enough for the First Steps' win_arena_battle.
// Real Arena admission, bracket and intro quest stores, on the in-memory Firestore double (npm test) or on the Firestore emulator when
// FIRESTORE_EMULATOR_HOST and a demo- project are set. The bouts play out by themselves, so a test enters cups until it has the course it needs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const emulator = !!process.env.FIRESTORE_EMULATOR_HOST;
if (emulator && (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST) || !process.env.GCLOUD_PROJECT?.startsWith('demo-'))) throw new Error('loopback demo emulator only');
const T0 = Date.UTC(2026, 11, 24, 12, 0, 0);
const db = emulator ? require('../lib/admin.js').db : fakeDb({ now: T0 });
const A = require('../lib/arena/arenaMatchStore.js');
const BR = require('../lib/story/tournamentBracketStore.js');
const I = require('../lib/quests/introQuestStore.js');
const M = require('../lib/missionBoard/missionBoardStore.js');
const Q = require('../lib/lib/introQuests.js');

let serial = 0;
const STEP = 'win_arena_battle', AT = Q.INTRO_QUEST_STEPS.findIndex((s) => s.stepId === STEP);
const doc = async (path) => (await db.doc(path).get()).data();
/** A pilot of level 2 whose current step is `index` since T0. */
async function pilot(index = AT) {
  const uid = `first_cup_${Date.now()}_${serial++}`;
  await db.doc(`users/${uid}`).set({ holobots: [{ name: 'ACE', level: 2, experience: 200, nextLevelExp: 450, attributePoints: 0, boostedAttributes: {} }], arenaPassses: 5, holosTokens: 1000,
    gachaTickets: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, syncPoints: 0, wins: 0, losses: 0, storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false } });
  await db.doc(`introQuests/${uid}`).set({ schemaVersion: Q.INTRO_QUEST_SCHEMA, currentIndex: index, stepStartedAtMs: T0, rivalWinsAtStepStart: 0,
    claims: Object.fromEntries(Q.INTRO_QUEST_STEPS.slice(0, index).map((s, i) => [s.stepId, { requestId: `old_${i}`, claimedAtMs: T0 - 100, reward: { ...s.reward } }])) });
  return uid;
}
const claim = (uid, stepId = STEP, requestId = 'claim_1', now = T0 + 60_000) => I.transactIntroQuest(db, uid, { operation: 'claim', stepId, requestId, ...(stepId === 'visit_portal' ? { destinationId: 'portal_terminal' } : {}) }, now);
const bracket = (uid, operation, matchId, now, extra = {}) => BR.transactTournamentBracket(db, uid, { schemaVersion: 'arena-bracket-1', operation, matchId, ...extra }, now);
async function start(uid, now = T0 + 1000) {
  const a = await A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: `first_cup_req_${serial++}`, tierId: 'rookie', paymentMethod: 'pass', holobotId: 'ace', opponentName: 'HARE', tournamentId: 'starter' }, now);
  const s = await bracket(uid, 'start', a.matchId, now + 1);
  return { matchId: a.matchId, b: s.bracket };
}
const advance = async (uid, matchId, b, now) => (await bracket(uid, 'advance', matchId, now, { expectedRound: b.round })).bracket;
const mine = (b) => b.matches.filter((m) => m.leftId === 'player' || m.rightId === 'player');
const wins = (b) => mine(b).filter((m) => m.winnerId === 'player').length;
/** Enters fresh pilots' cups (issued at `now`) until one plays to an end that `want` accepts. */
async function playedCup(want, now = T0 + 1000, index = AT) {
  for (let i = 0; i < 400; i++) {
    const uid = await pilot(index);
    let { matchId, b } = await start(uid, now);
    while (!b.done && b.playerAlive) b = await advance(uid, matchId, b, now + 2);
    if (want(b)) return { uid, matchId, b };
  }
  throw new Error('no cup took the wanted course');
}

test('C7.25 known-bad first: a cup lost after one won bout meets the step; it pays once, and the steps after it open', async () => {
  const { uid, matchId, b } = await playedCup((x) => !x.playerAlive && wins(x) === 1);
  const m = await doc(`arenaMatches/${uid}/matches/${matchId}`);
  assert.equal(m.state, 'settled'); assert.equal(m.settlementReceipt.outcome, 'loss'); assert.equal(b.done, false);
  const before = (await doc(`users/${uid}`)).holosTokens;
  const r = await claim(uid);
  assert.equal(r.alreadyProcessed, false); assert.equal(r.reward.holos, 150); assert.equal(r.status.currentStepId, 'visit_portal');
  const again = await claim(uid);
  assert.equal(again.alreadyProcessed, true); assert.equal(again.reward.holos, 150);
  await assert.rejects(claim(uid, STEP, 'claim_2'), (e) => e.code === 'already_claimed');
  assert.equal((await doc(`users/${uid}`)).holosTokens, before + 150, 'paid once');
  assert.equal((await claim(uid, 'visit_portal', 'claim_3')).status.currentStepId, 'chain_complete');
  assert.equal((await claim(uid, 'chain_complete', 'claim_4')).status.complete, true);
  assert.equal((await doc(`users/${uid}`)).storyFlags.tournamentsWon, 0, 'the cup itself stays lost');
});

test('C7.25: the board forwards the claim the same way (the call both city clients make)', async () => {
  const { uid } = await playedCup((x) => !x.playerAlive && wins(x) >= 1);
  const board = (command) => M.transactMissionBoard(db, uid, command, T0 + 60_000, 'ab'.repeat(16));
  assert.equal((await board({ operation: 'status' })).intro.currentStepId, STEP);
  assert.equal((await board({ operation: 'claim', postingId: STEP, requestId: 'board_1' })).intro.reward.holos, 150);
  const after = await board({ operation: 'status' });
  assert.equal(after.introPending, true); assert.equal(after.intro.currentStepId, 'visit_portal');
});

test('C7.25 control: a cup lost in the first bout, also after a bye, does not meet the step', async () => {
  for (const bye of [false, true]) {
    const { uid, b } = await playedCup((x) => !x.playerAlive && wins(x) === 0 && (x.round > 1) === bye);
    assert.equal(mine(b).length, 1);
    await assert.rejects(claim(uid), (e) => e.code === 'not_met', bye ? 'a bye' : 'the play-in');
  }
});

test('C7.25 control: a whole cup won still meets the step', async () => {
  const { uid } = await playedCup((x) => x.done && x.playerAlive);
  assert.equal((await claim(uid)).reward.holos, 150);
});

test('C7.25: leaving a cup is no won bout (before the first bout, after a bye, before the start); a bout won before leaving counts once the cup is closed', async () => {
  const unstarted = await pilot();
  const a = await A.transactArenaMatch(db, unstarted, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: 'first_cup_unstarted', tierId: 'rookie', paymentMethod: 'pass', holobotId: 'ace', opponentName: 'HARE', tournamentId: 'starter' }, T0 + 1000);
  await A.transactArenaMatch(db, unstarted, { schemaVersion: 'arena-match-1', operation: 'cancel', matchId: a.matchId }, T0 + 2000);
  await assert.rejects(claim(unstarted), (e) => e.code === 'not_met', 'never started');

  const early = await pilot(), e0 = await start(early);
  await bracket(early, 'cancel', e0.matchId, T0 + 2000);
  await assert.rejects(claim(early), (e) => e.code === 'not_met', 'left before the first bout');

  const leave = async (want) => {
    for (let i = 0; i < 400; i++) {
      const uid = await pilot(); let { matchId, b } = await start(uid);
      while (!b.done && b.playerAlive && !want(b)) b = await advance(uid, matchId, b, T0 + 1500);
      if (!b.done && b.playerAlive && want(b)) return { uid, matchId };
    }
    throw new Error('no cup took the wanted course');
  };
  const bye = await leave((b) => b.round === 1 && mine(b).length === 0);
  await bracket(bye.uid, 'cancel', bye.matchId, T0 + 2000);
  await assert.rejects(claim(bye.uid), (e) => e.code === 'not_met', 'left after a bye');

  const won = await leave((b) => wins(b) === 1);
  await assert.rejects(claim(won.uid), (e) => e.code === 'not_met', 'the cup is still open: it counts when it is over, like every match');
  await bracket(won.uid, 'cancel', won.matchId, T0 + 2000);
  assert.equal((await claim(won.uid)).reward.holos, 150, 'the won bout stays won');
});

test('C7.25 control: a won bout in a cup closed before the step became current does not count, as for every earlier win', async () => {
  const { uid } = await playedCup((x) => !x.playerAlive && wins(x) >= 1, T0 - 600_000);
  await assert.rejects(claim(uid), (e) => e.code === 'not_met');
  // The same cup before an earlier step: the arena step is not current, so nothing can be claimed for it.
  const other = await playedCup((x) => !x.playerAlive && wins(x) >= 1, T0 + 1000, AT - 1);
  await assert.rejects(claim(other.uid), (e) => e.code === 'out_of_order');
});

test('C7.25: a bracket record that does not recompute never counts and never blocks', async () => {
  const { uid, matchId } = await playedCup((x) => !x.playerAlive && wins(x) === 0);
  const path = `arenaBrackets/${uid}/brackets/${matchId}`, stored = await doc(path);
  stored.bracket.matches = stored.bracket.matches.map((m) => ({ ...m, winnerId: 'player' }));
  await db.doc(path).set(stored);
  await assert.rejects(claim(uid), (e) => e.code === 'not_met');
});
