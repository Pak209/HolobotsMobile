// cup-live-1: the pure rules of a cup the player fights live (src/story/cupLive.ts) and its fight
// block (src/story/cupLiveIssue.ts). No database, no clock. The real-fight tests use the live duel's own issue builder, recorder
// and verifier, as test-arena-live-duel.mjs does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { F, recordFightLog, smartPlayer, verifyFightReplay, FightReplayError } from './lib/fight-replay-helpers.mjs';
const require = createRequire(import.meta.url);
const C = require('../lib/story/cupLive.js');
const I = require('../lib/story/cupLiveIssue.js');
const { duelFighterFromCombatant } = require('../lib/lib/duelResolver.js');
const { playerCombatant } = require('../lib/lib/rivalLadder.js');
const { EMPTY_PART_BOOSTS } = require('../lib/lib/partStats.js');
const { gatheringRoster } = require('../lib/story/arenaGathering.js');

const T0 = Date.UTC(2026, 11, 26, 12), MATCH = 'am_' + 'a'.repeat(32), MIN = 60_000;
const bout = (n) => 'cb_' + String(n).padStart(32, '0'), req = (n) => `req_cup_${String(n).padStart(4, '0')}`, HASH = 'f'.repeat(64);
const code = (c) => (e) => e instanceof C.CupLiveError && e.code === c;
const ids = Array.from({ length: 8 }, (_, i) => `citizen_${i}`);
const citizens = () => ids.map((entrantId, i) => ({ entrantId, pilotName: `Pilot ${i}`, holobotId: 'wolf',
  fighter: duelFighterFromCombatant({ holobotId: 'wolf', level: 1, tier: 0, maxHealth: 100, currentHealth: 100, attack: 20, defense: 5, speed: 10 }) }));
/** bye: the player is first in the draw (no play-in). playIn: the player is last (plays the play-in). */
const bye = ['player', ...ids], playIn = [...ids, 'player'];
const start = (order = bye, extra = {}) => C.createCupLive({ matchId: MATCH, tournamentId: 'starter', seed: 12345, fightSeed: 'ab'.repeat(32), nowMs: T0, expiresAtMs: T0 + C.CUP_LIVE_ENTRY_TTL_MS,
  player: { holobotId: 'ace', level: 5, maxHealth: 150, currentHealth: 120 }, citizens: citizens(), order, ...extra });
const open = (s, n, now = T0) => C.openCupBout(s, { battleId: bout(n), requestId: req(n), expectedRound: s.round, rulesHash: HASH }, now).state;
const won = (playerHealth = 100, tickCount = 900) => ({ kind: 'verified', won: true, playerHealth, opponentHealth: 0, tickCount });
const lost = (opponentHealth = 40) => ({ kind: 'verified', won: false, playerHealth: 0, opponentHealth, tickCount: 900 });
const settle = (s, n, r, now) => C.settleCupBout(s, bout(n), r, now).state;
/** Every state a test reaches must also pass the stored-document reader. */
const ok = (s) => { assert.deepEqual(C.readCupLive(structuredClone(s)), s); return s; };

test('off by default; ON only for exactly "1" together with the live duel and duel-rules-10; no callable of its own', () => {
  assert.equal(C.CUP_LIVE_FLAG, 'HOLOCITY_CUP_LIVE');
  const on = { HOLOCITY_CUP_LIVE: '1', HOLOCITY_FIGHT_REPLAY: '1', HOLOCITY_RULES_10: '1' };
  assert.equal(C.cupLiveEnabled(on), true); assert.equal(C.cupLiveEnabled({}), false);
  for (const key of Object.keys(on)) for (const value of [undefined, 'true']) assert.equal(C.cupLiveEnabled({ ...on, [key]: value }), false, key);
  assert.ok(!readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8').includes('cupLive'), 'index.ts exports nothing of it');
});

test('the time limits fit together: four bouts in one entry, a full 180 s fight in the least time left', () => {
  assert.ok(4 * C.CUP_LIVE_BOUT_TTL_MS <= C.CUP_LIVE_ENTRY_TTL_MS);
  assert.equal(C.CUP_LIVE_ENTRY_TTL_MS, 24 * 60 * MIN, 'paid in the morning, fought in the evening');
  assert.ok(180_000 < C.CUP_LIVE_MIN_LEFT_MS && C.CUP_LIVE_MIN_LEFT_MS < C.CUP_LIVE_BOUT_TTL_MS);
  assert.ok(C.CUP_LIVE_DUEL_RESEND_MS < C.CUP_LIVE_BOUT_TTL_MS);
});

test('start with a bye: the host resolves the play-in of two citizens; the first step is the player\'s quarterfinal', () => {
  const s = ok(start());
  assert.deepEqual([s.phase, s.round, s.remaining.length, s.rows.length], ['ready', 1, 8, 1]);
  assert.deepEqual([s.rows[0].how, s.rows[0].leftId, s.rows[0].rightId, s.rows[0].battleId], ['resolver', 'citizen_6', 'citizen_7', null]);
  assert.ok(s.remaining.includes(s.rows[0].winnerId));
  assert.deepEqual(C.nextCupBout(s), { round: 2, rowId: 'round_2_match_0', opponentId: 'citizen_0' });
  assert.deepEqual(start(), s, 'the same seed draws the same cup');
});

test('start in the play-in: nothing is played for the player', () => {
  const s = ok(start(playIn));
  assert.deepEqual([s.phase, s.round, s.remaining.length, s.rows.length], ['ready', 0, 9, 0]);
  assert.deepEqual(C.nextCupBout(s), { round: 1, rowId: 'round_1_match_3', opponentId: 'citizen_7' });
});

test('start refuses a broken draw, a knocked out player and wrong stats', () => {
  const row = citizens(); row[3].fighter.attack = NaN;
  for (const extra of [{ order: bye.slice(1) }, { order: [...bye.slice(0, 8), 'player'] }, { matchId: 'am_x' }, { seed: -1 }, { expiresAtMs: T0 }, { tournamentId: 'nope' },
    { citizens: citizens().slice(1) }, { citizens: row }, { player: { holobotId: 'ace', level: 5, maxHealth: 150, currentHealth: 0 } }])
    assert.throws(() => start(bye, extra), code('unavailable'), JSON.stringify(Object.keys(extra)));
});

test('the draw order: all nine once, fixed by the seed, another seed gives another order', () => {
  const a = C.cupLiveOrder(1, 'u1', MATCH, bye);
  assert.deepEqual([...a].sort(), [...bye].sort());
  assert.deepEqual(C.cupLiveOrder(1, 'u1', MATCH, [...bye].reverse()), a, 'the input order does not matter');
  assert.ok([2, 3, 4, 5].some(seed => C.cupLiveOrder(seed, 'u1', MATCH, bye).join() !== a.join()));
});

test('bout: opens once, keeps the carried HP, and the same request answers the same bout', () => {
  const s = start(), before = structuredClone(s), o = C.openCupBout(s, { battleId: bout(1), requestId: req(1), expectedRound: 1, rulesHash: HASH }, T0 + 1);
  assert.deepEqual(s, before, 'the input state is not changed');
  assert.deepEqual([o.opened, o.serveDuel, o.state.phase], [true, true, 'bout_open']); ok(o.state);
  assert.deepEqual([o.state.open.playerHealth, o.state.open.opponentHealth, o.state.open.expiresAtMs], [120, 100, T0 + 1 + C.CUP_LIVE_BOUT_TTL_MS]);
  const again = (n, now) => C.openCupBout(o.state, { battleId: bout(9), requestId: req(n), expectedRound: 1, rulesHash: HASH }, now);
  assert.deepEqual([again(1, T0 + 2).opened, again(1, T0 + 2).serveDuel, again(1, T0 + 2).state.open.battleId], [false, true, bout(1)]);
  assert.throws(() => again(2, T0 + 2), code('bout_open'));
});

test('bout: the fight block is served again for 12 s, never after FIGHT! (no second try at a losing fight)', () => {
  const s = open(start(), 1, T0), at = (ms) => C.mayServeDuel(s.open, req(1), T0 + ms);
  assert.deepEqual([at(0), at(C.CUP_LIVE_DUEL_RESEND_MS), at(C.CUP_LIVE_DUEL_RESEND_MS + 1), at(-1)], [true, true, false, false]);
  assert.equal(C.mayServeDuel(s.open, req(2), T0), false);
  assert.equal(C.mayServeDuel(C.markCupBout(s, bout(1), T0 + 1).state.open, req(1), T0 + 2), false);
});

test('bout: refused for a wrong round, a bad id, an entry that is ending or over', () => {
  const s = start(), ask = (extra, now = T0) => () => C.openCupBout(s, { battleId: bout(1), requestId: req(1), expectedRound: 1, rulesHash: HASH, ...extra }, now);
  for (const extra of [{ expectedRound: 0 }, { expectedRound: 2 }, { battleId: 'rb_1' }, { requestId: 'x' }, { rulesHash: 'zz' }]) assert.throws(ask(extra), code('invalid_request'));
  assert.throws(ask({}, s.expiresAtMs - C.CUP_LIVE_MIN_LEFT_MS + 1), code('entry_ending'));
  assert.throws(ask({}, s.expiresAtMs + 1), code('match_expired'));
  const late = C.openCupBout(s, { battleId: bout(1), requestId: req(1), expectedRound: 1, rulesHash: HASH }, s.expiresAtMs - C.CUP_LIVE_MIN_LEFT_MS).state;
  assert.equal(late.open.expiresAtMs, s.expiresAtMs, 'a bout never outlives the paid entry');
});

test('three wins from a bye win the cup; between two bouts half of the health comes back, never above the entry', () => {
  let s = start(), now = T0;
  for (const [n, hp, next, rows, left] of [[1, 100, 120, 5, 4], [2, 20, 95, 7, 2], [3, 10, 10, 8, 1]]) { // 150 at most, 120 at the entry
    s = ok(open(s, n, now)); now += 60_000;
    s = ok(settle(s, n, won(hp), now));
    assert.deepEqual([s.rows.length, s.remaining.length, s.player.currentHealth], [rows, left, next]);
    assert.equal(s.rows.find(r => r.battleId === bout(n)).leftHealth, hp, 'the row keeps the health of the bout');
    if (n < 3) assert.equal(open(s, n + 1, now).open.playerHealth, next);
  }
  assert.deepEqual([s.phase, s.endedBy, s.round, s.remaining], ['won', 'final_won', 4, ['player']]);
  assert.equal(s.rows.filter(r => r.how === 'live').length, 3);
  const c = C.cupLiveClose(s);
  assert.deepEqual([c.helper, c.won, c.playerHealth, c.opponentHealth], ['settle', true, 10, 0], 'nothing comes back after the last bout');
  assert.throws(() => open(s, 4, now), code('cup_over'));
});

test('the next rival gets the same half back, those who are out get nothing', () => {
  assert.deepEqual(C.CUP_LIVE_REST, { player: 0.5, rival: 0.5 });
  const s = settle(open(start(), 1), 1, won(), T0 + MIN), after = new Map(s.rows.flatMap(r => [[r.leftId, r.leftHealth], [r.rightId, r.rightHealth]]));
  let hurt = 0;
  for (const c of s.citizens) {
    const hp = after.get(c.entrantId), rests = s.remaining.includes(c.entrantId);
    assert.equal(c.currentHealth, rests ? Math.min(100, hp + 50) : hp); if (rests && hp < 100) hurt++;
  }
  assert.ok(hurt > 0);
});

test('each cup has its own rival rank', () => {
  const { fightRankForTier } = require('../lib/rival/fightReplayIssue.js');
  assert.deepEqual(['starter', 'champion', 'rare'].map(cup => fightRankForTier(C.CUP_LIVE_RANK_TIER[cup])), ['Starter', 'Champion', 'Rare']);
});

test('from the play-in the cup takes four wins', () => {
  let s = start(playIn), now = T0;
  for (let n = 1; n <= 4; n++) { s = open(s, n, now); now += 60_000; s = settle(s, n, won(100 - n), now); }
  assert.deepEqual([s.phase, s.rows.length, s.rows.filter(r => r.how === 'live').length], ['won', 8, 4]);
});

test('a lost bout ends the cup and closes as a paid loss, with the rest of the round played', () => {
  const s = ok(settle(open(start(), 1), 1, lost(40), T0 + 1000));
  assert.deepEqual([s.phase, s.endedBy, s.round, s.remaining.includes('player'), s.rows.length], ['lost', 'bout_lost', 2, false, 5]);
  assert.deepEqual(C.cupLiveClose(s), { helper: 'settle', won: false, playerHealth: 0, opponentId: 'citizen_0', opponentHealth: 40 });
  assert.equal(s.citizens.find(c => c.entrantId === 'citizen_0').currentHealth, 40);
});

test('settle: a resend is counted once; another id is unknown; past the bout\'s time it is refused', () => {
  const o = open(start(), 1), s = settle(o, 1, won(), T0 + MIN);
  const again = C.settleCupBout(s, bout(1), lost(), T0 + 2 * MIN);
  assert.equal(again.alreadyProcessed, true); assert.deepEqual(again.state, s);
  assert.throws(() => C.settleCupBout(o, bout(2), won(), T0 + MIN), code('unknown_bout'));
  assert.throws(() => C.settleCupBout(o, bout(1), won(), o.open.expiresAtMs + 1), code('bout_expired'));
});

test('settle: a win before the fight could have been played is too fast; there is no shortest win, and a loss never waits', () => {
  const o = open(start(), 1), at = (tickCount, ms) => () => settle(o, 1, won(100, tickCount), T0 + ms);
  assert.deepEqual([C.cupBoutMinWinMs(1801), C.cupBoutMinWinMs(181), C.cupBoutMinWinMs(60)], [57_000, 3_000, 0], 'the fight\'s own length less 3 s of slack');
  assert.throws(at(181, 2_999), (e) => e.code === 'too_fast' && e.retryAfterMs === 1);
  assert.equal(at(181, 3_000)().phase, 'ready');
  assert.equal(settle(o, 1, lost(), T0 + 1).phase, 'lost');
});

test('a log the replay rejects loses the cup: HP as issued, closed by the no-pay helper', () => {
  const s = ok(settle(open(start(), 1), 1, { kind: 'mismatch' }, T0 + MIN));
  assert.deepEqual([s.phase, s.endedBy, s.player.currentHealth, s.rows.at(-1).how, s.rows.at(-1).winnerId], ['forfeited', 'replay_mismatch', 120, 'forfeit', 'citizen_0']);
  assert.deepEqual(C.cupLiveClose(s), { helper: 'cancel', playerHealth: 120, healthSinceMs: T0 });
});

test('a free leave gives the bout back as often as the ruling allows, and the same fight comes again; any other leave ends the cup', () => {
  let s = start();
  const seed = C.cupBoutSeed(s, 2);
  for (let n = 1; n <= 3; n++) {
    const a = C.leaveCupBout(open(s, n, T0 + n), bout(n), true, T0 + 5_000); ok(a.state);
    assert.deepEqual([a.free, a.state.phase, a.state.open, a.state.player.currentHealth, a.state.round, C.nextCupBout(a.state).opponentId], [true, 'ready', null, 120, 1, 'citizen_0']);
    assert.equal(C.cupBoutSeed(a.state, 2), seed);
    assert.deepEqual(C.leaveCupBout(a.state, bout(n), false, T0 + 6_000), { state: a.state, free: true, alreadyProcessed: true });
    assert.throws(() => C.settleCupBout(a.state, bout(n), won(), T0 + MIN), code('unknown_bout'), 'the bout that was left cannot be sent later');
    assert.throws(() => open(a.state, n, T0 + 7_000), code('request_conflict'), 'a late copy of the old request opens nothing');
    s = a.state;
  }
  const b = C.leaveCupBout(open(s, 4, T0 + 8_000), bout(4), false, T0 + 9_000); ok(b.state);
  assert.deepEqual([b.free, b.state.phase, b.state.endedBy], [false, 'forfeited', 'bout_left']);
  assert.equal(C.leaveCupBout(b.state, bout(4), true, T0 + 10_000).alreadyProcessed, true);
  const late = open(start(), 1); assert.equal(C.leaveCupBout(late, bout(1), true, late.open.expiresAtMs + 1).free, false);
});

test('each round has its own fight, fixed for the cup, and neither secret can be read from it', () => {
  const s = start(), seeds = [1, 2, 3, 4].map(round => C.cupBoutSeed(s, round));
  assert.equal(new Set(seeds).size, 4); for (const seed of seeds) assert.match(seed, /^[0-9a-f]{64}$/);
  assert.notEqual(C.cupBoutSeed(start(bye, { fightSeed: 'cd'.repeat(32) }), 2), seeds[1]);
  assert.equal(C.cupBoutSeed(start(bye, { seed: 99 }), 2), seeds[1], 'the draw\'s seed is not part of it');
  assert.throws(() => start(bye, { fightSeed: 'ab' }), code('unavailable'));
});

test('FIGHT!: stored once; a closed or unknown bout takes no mark', () => {
  const o = open(start(), 1), m = C.markCupBout(o, bout(1), T0 + 4_000); ok(m.state);
  assert.deepEqual([m.reply, m.state.open.fightStartedAtMs], [{ started: true, alreadyProcessed: false }, T0 + 4_000]);
  assert.deepEqual(C.markCupBout(m.state, bout(1), T0 + 5_000), { state: m.state, reply: { started: true, alreadyProcessed: true } });
  assert.deepEqual([C.cupLiveView(o, T0).open.started, C.cupLiveView(m.state, T0).open.started], [false, true]);
  const left = C.leaveCupBout(o, bout(1), true, T0 + 1).state, over = settle(o, 1, lost(), T0 + 1), quit = C.leaveCupBout(o, bout(1), false, T0 + 1).state;
  assert.deepEqual([left, over, quit].map(s => C.markCupBout(s, bout(1), T0 + 2).reply.closedBy), ['left_before_fight', 'settled', 'bout_left']);
  assert.throws(() => C.markCupBout(o, bout(2), T0), code('unknown_bout'));
  assert.throws(() => C.markCupBout(o, bout(1), o.open.expiresAtMs + 1), code('bout_expired'));
});

test('give up and time out: closed once, HP kept, expired after the entry\'s time', () => {
  const g = C.giveUpCup(start(), T0 + 1);
  assert.deepEqual([g.state.phase, g.state.endedBy], ['forfeited', 'gave_up']); ok(g.state);
  assert.equal(C.giveUpCup(g.state, T0 + 2).alreadyProcessed, true);
  const o = open(start(), 1);
  assert.equal(C.expireCupLive(o, o.open.expiresAtMs), o, 'nothing before the time');
  const b = C.expireCupLive(o, o.open.expiresAtMs + 1); ok(b);
  assert.deepEqual([b.phase, b.endedBy], ['forfeited', 'bout_expired']);
  const s = start(), e = C.expireCupLive(s, s.expiresAtMs + 1); ok(e);
  assert.deepEqual([e.phase, e.endedBy, C.cupLiveClose(e).helper], ['expired', 'entry_expired', 'cancel']);
  assert.equal(C.cupLiveClose(s), null, 'a running cup closes nothing');
});

test('the view hides both seeds, the request id and the rules hash', () => {
  const v = C.cupLiveView(open(start(), 1), T0 + 1), text = JSON.stringify(v);
  assert.equal('seed' in v, false);
  for (const secret of [req(1), HASH, 'ab'.repeat(32), C.cupBoutSeed(start(), 2)]) assert.ok(!text.includes(secret));
  assert.deepEqual([v.entrants.length, v.entrants[0].isPlayer, v.open.battleId, v.next], [9, true, bout(1), null]);
});

test('the hall: only the others\' bouts of the last closed round carry their receipt', () => {
  const first = C.cupLiveView(start(), T0);
  assert.equal(first.rows[0].receipt.schemaVersion, 'duel-receipt-1');
  const v = C.cupLiveView(settle(open(start(), 1), 1, won(), T0 + MIN), T0 + MIN);
  assert.deepEqual(v.rows.map(r => [r.round, r.how, 'receipt' in r]), [[1, 'resolver', false], [2, 'live', false], [2, 'resolver', true], [2, 'resolver', true], [2, 'resolver', true]]);
});

test('the stored document fails closed when its fields do not agree', () => {
  for (const change of [s => s.schemaVersion = 'x', s => s.remaining.pop(), s => s.round = 2, s => s.phase = 'won', s => s.open = null, s => s.player.currentHealth = 999,
    s => s.open.opponentId = 'citizen_3', s => s.citizens.pop(), s => s.endedBy = 'gave_up', s => s.open.expiresAtMs = s.expiresAtMs + 1, s => s.fightSeed = 'x', s => s.player.entryHealth = 10, s => s.open.fightStartedAtMs = 'x']) {
    const s = structuredClone(open(start(), 1)); change(s);
    assert.throws(() => C.readCupLive(s), code('unavailable'), String(change));
  }
});

test('messages: exact fields only', () => {
  const base = { schemaVersion: 'cup-live-1', matchId: MATCH }, V = C.validateCupLiveCommand;
  assert.deepEqual(V({ ...base, operation: 'start' }), { operation: 'start', matchId: MATCH });
  assert.deepEqual(V({ ...base, operation: 'bout', requestId: req(1), expectedRound: 1 }), { operation: 'bout', matchId: MATCH, requestId: req(1), expectedRound: 1 });
  assert.deepEqual(V({ ...base, operation: 'settle', battleId: bout(1), inputLog: '{}', prizeSchema: 'cup-prize-1' }), { operation: 'settle', matchId: MATCH, battleId: bout(1), inputLog: '{}', prize: true, progression: false });
  assert.deepEqual(V({ ...base, operation: 'leave', battleId: bout(1) }), { operation: 'leave', matchId: MATCH, battleId: bout(1), leftBeforeFight: false });
  assert.deepEqual(V({ ...base, operation: 'fight_started', battleId: bout(1) }), { operation: 'fight_started', matchId: MATCH, battleId: bout(1) });
  for (const bad of [null, {}, { ...base, operation: 'win' }, { ...base, operation: 'start', seed: 1 }, { ...base, operation: 'bout', requestId: req(1) }, { ...base, operation: 'bout', requestId: req(1), expectedRound: 4 },
    { ...base, operation: 'settle', battleId: bout(1) }, { ...base, operation: 'settle', battleId: bout(1), inputLog: '{}', won: true }, { ...base, operation: 'leave', battleId: 'cb_1' },
    { ...base, operation: 'leave', battleId: bout(1), leftBeforeFight: false }, { ...base, operation: 'fight_started' }, { ...base, operation: 'fight_started', battleId: bout(1), leftBeforeFight: true }, { ...base, operation: 'resume', prizeSchema: 'x' }]) assert.throws(() => V(bad), code('invalid_request'), JSON.stringify(bad));
});

// ---- With the real live duel ----

const ACE = playerCombatant('ace', { name: 'ACE', level: 5 }), WOLF = playerCombatant('wolf', { name: 'WOLF', level: 5 });
const live = (extra = {}) => I.buildCupBoutIssue({ battleId: bout(1), seed: '3e'.repeat(32), rankTier: C.CUP_LIVE_RANK_TIER.starter, player: { ...ACE, currentHealth: ACE.maxHealth }, parts: EMPTY_PART_BOOSTS,
  opponent: { ...WOLF, currentHealth: WOLF.maxHealth }, chase: true, attrs: true, lessonBits: 0, rivalScale: false, ...extra });
const liveCup = (hp = ACE.maxHealth) => {
  const rows = citizens(); rows[0].fighter = duelFighterFromCombatant({ ...WOLF, tier: 0 });
  return start(bye, { citizens: rows, player: { holobotId: 'ace', level: 5, maxHealth: ACE.maxHealth, currentHealth: hp } });
};
const openLive = (s, issue) => C.openCupBout(s, { battleId: bout(1), requestId: req(1), expectedRound: 1, rulesHash: issue.rulesHash }, T0).state;

test('the fight block: the live duel\'s own issue, bound to the bout, at the carried HP', () => {
  const half = live({ player: { ...ACE, currentHealth: Math.floor(ACE.maxHealth / 2) } });
  assert.equal(half.mode, 'input-log'); assert.equal(half.rulesId, `duel-rules-10:${bout(1)}`);
  assert.deepEqual([half.player.roster, half.cpu.roster.map(r => r.fighterId), half.cpu.rank.rank], [[{ fighterId: 'ace', holobotId: 'ace' }], ['cpu-wolf'], 'starter']);
  const [me, cpu] = half.rules.fighters;
  assert.ok(me.hp > 0 && me.hp < me.maxHp, 'the player comes in hurt'); assert.equal(cpu.hp, cpu.maxHp);
});

test('every citizen Holobot can be issued, standing on its last HP; a knocked out one never', () => {
  const bots = new Set(['a', 'b', 'c', 'd', 'e'].flatMap(uid => gatheringRoster(uid).map(r => r.holobotId)));
  for (const id of bots) for (const rivalScale of [false, true]) {
    const c = playerCombatant(id, { name: id.toUpperCase(), level: 12 });
    const d = live({ rivalScale, opponent: { ...c, currentHealth: 1 }, player: { ...ACE, currentHealth: 1 } });
    assert.ok(d, id); assert.ok(d.rules.fighters.every(f => f.hp >= 1), `${id}: both still stand`);
  }
  assert.equal(live({ player: { ...ACE, currentHealth: 0 } }), null);
  assert.equal(live({ opponent: { ...WOLF, currentHealth: 0 } }), null);
});

test('a played fight: the host\'s receipt decides the bout, and HP never rises above what came in', () => {
  const hp = Math.floor(ACE.maxHealth / 2), issue = live({ player: { ...ACE, currentHealth: hp } }), s = openLive(liveCup(hp), issue);
  for (const player of [smartPlayer(issue, 'ace', 'Legendary'), { read: () => F.toInput(F.idleRecord()) }]) {
    const { receipt } = verifyFightReplay(issue, recordFightLog(issue, player).wire, { battleId: bout(1) }), r = C.cupBoutResult(s, receipt);
    assert.equal(r.won, receipt.winner === 'player'); assert.equal(r.tickCount, receipt.tickCount);
    assert.ok(r.playerHealth >= 0 && r.playerHealth <= hp && r.opponentHealth <= s.open.opponentHealth);
    const next = ok(settle(s, 1, r, T0 + 5 * MIN));
    assert.equal(next.phase, r.won ? 'ready' : 'lost');
    if (!r.won) assert.ok(C.cupLiveClose(next).opponentHealth >= 1);
  }
});

test('a draw is a loss, also after a double knockout (the rival keeps 1 HP so the match can close)', () => {
  const issue = live(), s = openLive(liveCup(), issue);
  const receipt = { battleId: bout(1), rulesHash: issue.rulesHash, winner: 'draw', tickCount: 700, playerFinal: [{ holobotId: 'ace', currentHealth: 0, maxHealth: 150 }], opponentFinal: [{ holobotId: 'wolf', currentHealth: 0, maxHealth: 200 }] };
  assert.deepEqual(C.cupBoutResult(s, receipt), { kind: 'verified', won: false, playerHealth: 0, opponentHealth: 1, tickCount: 700 });
  for (const change of [{ battleId: bout(2) }, { rulesHash: HASH }, { opponentFinal: [{ holobotId: 'hare', currentHealth: 1, maxHealth: 2 }] }])
    assert.throws(() => C.cupBoutResult(s, { ...receipt, ...change }), code('unavailable'));
});

test('a log from another bout of the same cup never passes the replay check', () => {
  const first = live(), second = live({ battleId: bout(2), seed: '4f'.repeat(32) });
  const log = recordFightLog(first, smartPlayer(first)).wire;
  assert.throws(() => verifyFightReplay(second, log, { battleId: bout(2) }), (e) => e instanceof FightReplayError && e.code === 'replay_mismatch' && e.detail.reason === 'identity');
});

test('the bout carries the knockout rules and the lessons; where the live duel cannot play them there is no bout', () => {
  const ten = live({ lessonBits: 5 });
  assert.deepEqual([ten.lessonBits, ten.rules.rules.hpScaleLights, ten.rules.ko.rows.length], [5, 12, 2]);
  for (const off of [{ chase: false }, { attrs: false }]) assert.equal(live(off), null);
});

test('health carried into a duel-rules-10 bout keeps its share; everything else starts fresh', () => {
  const hp = Math.floor(ACE.maxHealth * 0.4), issue = live({ player: { ...ACE, currentHealth: hp } });
  const { rules, chase, attrs, tempo } = F.rulesDocFromJson(issue.rules), me = new F.FightCore(rules, issue.seed, chase, attrs, tempo).F[0];
  assert.ok(Math.abs(me.hp / me.maxHp - hp / ACE.maxHealth) < 0.02, `${me.hp} of ${me.maxHp}`);
  assert.deepEqual([me.sta, me.staMax, me.shock, me.rocks, me.sync], [1000, 1000, 0, 0, 0]);
});

test('pins: gear and rules as paid; a damaged pin fails closed', () => {
  const pins = I.cupLivePins({ holobots: [{ name: 'ACE', level: 5 }] }, 'ace', 'duel-rules-10');
  assert.deepEqual([pins.fightRules, pins.signature, pins.parts], ['duel-rules-10', null, EMPTY_PART_BOOSTS]); assert.ok(I.cupLivePinsOk(structuredClone(pins)));
  for (const bad of [null, {}, { ...pins, fightRules: 'duel-rules-9' }, { ...pins, signature: 'nope' }, { ...pins, parts: { attack: -1 } }, { ...pins, moves: null }]) assert.equal(I.cupLivePinsOk(bad), false);
});
