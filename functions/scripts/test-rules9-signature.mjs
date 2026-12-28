// rules9-pace-signature (Pak 2026-11-17: Pokkén pace S5 + the Signature move purchase under ONE new rules id, duel-rules-9).
//  A  the shared Signature table (13 moves, ids = the Lite Move Lab's, block arithmetic = Lite sigMoves.sigMoveFor, block bounds)
//  B  unlockSyncMove: success, not enough SP, SPECIAL rank 0, another bot's move, double purchase, not owned, strict requests
//  C  equipSyncMove: equip without unlock, equip after unlock, back to standard, idempotent, another bot's move
//  D  the stored field: defensive read, only the bot's own move fights, syncMove survives every other writer of the holobots array
//  E  the rules-9 ask in every live host (rival, Arena, wild, Guild Court, expedition, PvP daily): accepted, implies -8/-7/-6, falls
//     back to the rules-8 issue byte for byte until the rules-9 sim is copied; the player side carries its stored Signature, the CPU
//     side never does, a real player's PvP ghost carries its owner's
//  F  the per-fighter move block builder and the rival-scaling bench (Signature never copied to a CPU)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
import { F, combatant } from './lib/fight-replay-helpers.mjs';
const require = createRequire(import.meta.url);
const S = require('../lib/lib/signatureMoves.js');
const R9 = require('../lib/lib/rules9Issue.js');
const FI = require('../lib/rival/fightReplayIssue.js');
const P = require('../lib/lib/progression.js');
const A = require('../lib/arena/arenaMatchStore.js');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const { courtLiveIssue } = require('../lib/lib/holoZoneCourtLive.js');
const HZ = require('../lib/lib/holoZoneRuns.js');
const { EMPTY_PART_BOOSTS } = require('../lib/lib/partStats.js');
const PV = require('../lib/lib/pvpDaily.js');

const SEED = '9a'.repeat(32), T0 = Date.UTC(2026, 10, 17, 9);
const bot = (name, level, extra = {}) => ({ name, level, experience: 0, nextLevelExp: P.calculateExperience(level + 1), attributePoints: 0, boostedAttributes: {}, ...extra });
const ranks = (special) => ({ schemaVersion: 'live-moves-1', ranks: { jab: 0, heavy: 0, guard: 0, dash: 0, special }, carryOver: { spentSp: 0, carriedSp: 0, refundSp: 0 } });
const owned = (moveId, equipped = moveId) => ({ unlocked: [moveId], equipped });
/** The issue without its host-minted battle id (rival / Arena ids are random per call). */
const sameIssue = (a, b, msg) => assert.equal(JSON.stringify({ ...a, rulesId: a.rulesId.split(':')[0] }), JSON.stringify({ ...b, rulesId: b.rulesId.split(':')[0] }), msg);
/** Capture every buildFightReplayIssue input the hosts pass (the hosts call it through the module export). */
async function capturing(f) {
  const orig = FI.buildFightReplayIssue, calls = [];
  FI.buildFightReplayIssue = (input) => { calls.push(input); return orig(input); };
  try { await f(); } finally { FI.buildFightReplayIssue = orig; }
  return calls;
}

// ------------------------------------------------------------------ A the table
test('A: 13 Signature moves, one per Holobot, ids = the Lite Move Lab ids (the name in kebab case), 750 SP at SPECIAL rank 1', () => {
  assert.equal(S.SIGNATURE_MOVES.length, 13);
  assert.deepEqual(S.SIGNATURE_MOVES.map(r => r.bot).sort(), [...F.KIT_IDS].sort(), 'every kit Holobot, no beast');
  assert.deepEqual([...S.SIGNATURE_MOVE_IDS], ['comet-cross', 'phantom-pass', 'intercept-edge', 'lunar-rush', 'time-slip', 'stalk-pounce', 'blade-storm',
    'anchor-leap', 'bearwall-slam', 'moon-hop', 'void-cut', 'mirror-spin', 'riptide-wave']);
  assert.equal(new Set(S.SIGNATURE_MOVE_IDS).size, 13);
  assert.equal(S.SIGNATURE_MOVE_SP_COST, 750);
  assert.equal(S.SIGNATURE_MIN_SPECIAL_RANK, 1);
  assert.equal(S.signatureMoveForBot('ACE').moveId, 'comet-cross');
  assert.equal(S.signatureMoveForBot('cacheback'), null, 'beasts have no Signature');
  assert.equal(S.signatureMoveById('comet-cross').bot, 'ace');
  assert.equal(S.signatureMoveForBot('jusan').liteClip, false, 'JUSAN: Unity-only clip (Lite plays the standard Special art)');
  assert.deepEqual([...S.SIGNATURE_BLOCK_KEYS], ['trait', 'telegraphTicks', 'reachMm', 'lungeMm', 'damagePm', 'costPm', 'recoveryTicks', 'traitValue', 'traitTicks']);
});

test('A: the block entry is Lite sigMoveFor (ACE Comet Cross, SHADOW Phantom Pass, HARE Moon Hop on the default rules / kit)', () => {
  const rules = F.defaultRulesValues();
  const block = id => S.signatureMoveBlock(S.signatureMoveForBot(id), F.kitFighter(id), rules);
  assert.deepEqual(block('ace'), { trait: 2, telegraphTicks: 15, reachMm: 8000, lungeMm: 900, damagePm: 360, costPm: 200, recoveryTicks: 20, traitValue: 500, traitTicks: 8 });
  assert.deepEqual(block('shadow'), { trait: 1, telegraphTicks: 17, reachMm: 4000, lungeMm: 2200, damagePm: 480, costPm: 220, recoveryTicks: 20, traitValue: 12, traitTicks: 0 });
  assert.deepEqual(block('hare'), { trait: 5, telegraphTicks: 15, reachMm: 2400, lungeMm: 1000, damagePm: 440, costPm: 200, recoveryTicks: 20, traitValue: 12, traitTicks: 8 });
  assert.deepEqual(Object.keys(block('ace')), [...S.SIGNATURE_BLOCK_KEYS], 'hash order');
});

test('A: every move on every Holobot kit is inside the Lite validateSigRules bounds', () => {
  const rules = F.defaultRulesValues();
  for (const r of S.SIGNATURE_MOVES) {
    const m = S.signatureMoveBlock(r, F.kitFighter(r.bot), rules);
    for (const k of S.SIGNATURE_BLOCK_KEYS) assert.ok(Number.isSafeInteger(m[k]) && m[k] >= 0, `${r.bot} ${k}`);
    assert.ok(m.trait >= 1 && m.trait <= 5 && m.telegraphTicks >= 1 && m.telegraphTicks <= 60 && m.reachMm <= 8000 && m.lungeMm <= 3000 && m.damagePm <= 2000
      && m.costPm <= 1000 && m.recoveryTicks >= 1 && m.recoveryTicks <= 90 && m.traitValue <= 5000 && m.traitTicks <= 60, `${r.bot} ${JSON.stringify(m)}`);
  }
});

// ------------------------------------------------------------------ B unlockSyncMove
const user = (extra = {}, aceExtra = { liveMoves: ranks(1) }) => ({ syncPoints: 1000, holobots: [bot('ACE', 10, aceExtra), bot('WOLF', 8, { liveMoves: ranks(2) })], ...extra });

test('B: unlock success: 750 SP taken in the same write as the unlock; equipped stays standard; nothing else changes', () => {
  const u = user();
  const r = S.transactUnlockSyncMove(u, { holobotId: 'ace', moveId: 'comet-cross' });
  assert.deepEqual(r.reply, { schemaVersion: 'sync-move-1', holobotId: 'ace', moveId: 'comet-cross', cost: 750, alreadyUnlocked: false, syncPoints: 250,
    syncMove: { unlocked: ['comet-cross'], equipped: 'standard' } });
  assert.deepEqual(Object.keys(r.updates).sort(), ['holobots', 'syncPoints']);
  assert.equal(r.updates.syncPoints, 250);
  assert.deepEqual(r.updates.holobots[0], { ...u.holobots[0], syncMove: { unlocked: ['comet-cross'], equipped: 'standard' } }, 'liveMoves and every other field kept');
  assert.deepEqual(r.updates.holobots[1], u.holobots[1], 'WOLF untouched');
  assert.deepEqual(u.holobots[0].syncMove, undefined, 'input not mutated');
  // exactly 750 is enough
  assert.equal(S.transactUnlockSyncMove(user({ syncPoints: 750 }), { holobotId: 'ace', moveId: 'comet-cross' }).reply.syncPoints, 0);
});

test('B: not enough SP (749) is refused not_enough_sp with nothing written', () => {
  assert.throws(() => S.transactUnlockSyncMove(user({ syncPoints: 749 }), { holobotId: 'ace', moveId: 'comet-cross' }),
    e => e.code === 'not_enough_sp' && e.detail.cost === 750 && e.detail.syncPoints === 749);
  assert.throws(() => S.transactUnlockSyncMove(user({ syncPoints: undefined }), { holobotId: 'ace', moveId: 'comet-cross' }), e => e.code === 'not_enough_sp');
  assert.throws(() => S.transactUnlockSyncMove(user({ syncPoints: -5 }), { holobotId: 'ace', moveId: 'comet-cross' }), e => e.code === 'not_enough_sp');
});

test('B: SPECIAL rank 0 is refused special_rank_required (stored live ranks, else the carried old FINISHER card rank, as fights read it)', () => {
  assert.throws(() => S.transactUnlockSyncMove(user({}, { liveMoves: ranks(0) }), { holobotId: 'ace', moveId: 'comet-cross' }),
    e => e.code === 'special_rank_required' && e.detail.specialRank === 0 && e.detail.requiredRank === 1);
  assert.throws(() => S.transactUnlockSyncMove(user({}, {}), { holobotId: 'ace', moveId: 'comet-cross' }), e => e.code === 'special_rank_required', 'no ranks at all');
  // not migrated yet, with an old finisher card at rank 1: carried as SPECIAL rank 1 (liveMoveRanksOf)
  const legacy = S.transactUnlockSyncMove(user({}, { moveProgress: { 'finisher.novaBurst': { rank: 1 } } }), { holobotId: 'ace', moveId: 'comet-cross' });
  assert.equal(legacy.reply.cost, 750);
  // the rank check comes before the balance check (the Move Lab shows "Needs SPECIAL rank 1" first)
  assert.throws(() => S.transactUnlockSyncMove(user({ syncPoints: 0 }, { liveMoves: ranks(0) }), { holobotId: 'ace', moveId: 'comet-cross' }), e => e.code === 'special_rank_required');
});

test('B: another bot\'s move (or an unknown id) is refused wrong_move; a bot the player does not own is not_owned', () => {
  assert.throws(() => S.transactUnlockSyncMove(user(), { holobotId: 'ace', moveId: 'lunar-rush' }), e => e.code === 'wrong_move' && e.detail.expectedMoveId === 'comet-cross');
  assert.throws(() => S.transactUnlockSyncMove(user(), { holobotId: 'ace', moveId: 'mega-punch' }), e => e.code === 'wrong_move');
  assert.throws(() => S.transactUnlockSyncMove(user(), { holobotId: 'kuma', moveId: 'bearwall-slam' }), e => e.code === 'not_owned');
});

test('B: double purchase is idempotent: no second charge, no write, the same unlocked state', () => {
  const u = user();
  const first = S.transactUnlockSyncMove(u, { holobotId: 'ace', moveId: 'comet-cross' });
  const after = { ...u, ...first.updates };
  const again = S.transactUnlockSyncMove(after, { holobotId: 'ace', moveId: 'comet-cross' });
  assert.equal(again.updates, null);
  assert.deepEqual(again.reply, { ...first.reply, cost: 0, alreadyUnlocked: true });
  // a repeat succeeds even after the SPECIAL rank or the balance dropped (it buys nothing)
  const poor = { ...after, syncPoints: 3, holobots: after.holobots.map((h, i) => i ? h : { ...h, liveMoves: ranks(0) }) };
  assert.deepEqual(S.transactUnlockSyncMove(poor, { holobotId: 'ace', moveId: 'comet-cross' }).reply.cost, 0);
});

test('B/C: requests are strict (holobotId pattern, moveId pattern, no extra fields, schemaVersion sync-move-1 only)', () => {
  const ok = S.validateUnlockSyncMoveRequest({ holobotId: 'ace', moveId: 'comet-cross' });
  assert.deepEqual(ok, { holobotId: 'ace', moveId: 'comet-cross' });
  assert.deepEqual(S.validateUnlockSyncMoveRequest({ schemaVersion: 'sync-move-1', holobotId: 'ace', moveId: 'comet-cross' }), ok);
  for (const bad of [null, [], 'ace', {}, { holobotId: 'ACE', moveId: 'comet-cross' }, { holobotId: 'ace' }, { holobotId: 'ace', moveId: 'Comet Cross' },
    { holobotId: 'ace', moveId: 'comet-cross', cost: 0 }, { holobotId: 'ace', moveId: 'comet-cross', schemaVersion: 'sync-move-2' }, { holobotId: 7, moveId: 'comet-cross' }])
    assert.throws(() => S.validateUnlockSyncMoveRequest(bad), e => e.code === 'invalid_request', JSON.stringify(bad));
  assert.deepEqual(S.validateEquipSyncMoveRequest({ holobotId: 'ace', equipped: 'standard' }), { holobotId: 'ace', equipped: 'standard' });
  for (const bad of [{ holobotId: 'ace' }, { holobotId: 'ace', equipped: '' }, { holobotId: 'ace', equipped: 'STANDARD' }, { holobotId: 'ace', equipped: 'comet-cross', moveId: 'x' }])
    assert.throws(() => S.validateEquipSyncMoveRequest(bad), e => e.code === 'invalid_request', JSON.stringify(bad));
  assert.equal(S.syncMoveHttpsCode('invalid_request'), 'invalid-argument');
  assert.equal(S.syncMoveHttpsCode('wrong_move'), 'invalid-argument');
  for (const c of ['not_owned', 'special_rank_required', 'not_enough_sp', 'not_unlocked']) assert.equal(S.syncMoveHttpsCode(c), 'failed-precondition');
});

// ------------------------------------------------------------------ C equipSyncMove
test('C: equip without unlock is refused not_unlocked; after the unlock it equips; standard goes back; repeats write nothing', () => {
  const u = user();
  assert.throws(() => S.transactEquipSyncMove(u, { holobotId: 'ace', equipped: 'comet-cross' }), e => e.code === 'not_unlocked');
  const bought = { ...u, ...S.transactUnlockSyncMove(u, { holobotId: 'ace', moveId: 'comet-cross' }).updates };
  const on = S.transactEquipSyncMove(bought, { holobotId: 'ace', equipped: 'comet-cross' });
  assert.deepEqual(on.reply, { schemaVersion: 'sync-move-1', holobotId: 'ace', equipped: 'comet-cross', changed: true, syncMove: { unlocked: ['comet-cross'], equipped: 'comet-cross' } });
  assert.deepEqual(Object.keys(on.updates), ['holobots'], 'no SP moves');
  const equipped = { ...bought, ...on.updates };
  assert.equal(S.equippedSignatureFor(equipped, 'ace').moveId, 'comet-cross');
  const repeat = S.transactEquipSyncMove(equipped, { holobotId: 'ace', equipped: 'comet-cross' });
  assert.equal(repeat.updates, null); assert.equal(repeat.reply.changed, false);
  const off = S.transactEquipSyncMove(equipped, { holobotId: 'ace', equipped: 'standard' });
  assert.equal(off.reply.changed, true);
  const standard = { ...equipped, ...off.updates };
  assert.deepEqual(standard.holobots[0].syncMove, { unlocked: ['comet-cross'], equipped: 'standard' }, 'still owned');
  assert.equal(S.equippedSignatureFor(standard, 'ace'), null);
  // standard on a Holobot that never bought anything: nothing to write
  assert.equal(S.transactEquipSyncMove(u, { holobotId: 'ace', equipped: 'standard' }).updates, null);
  assert.throws(() => S.transactEquipSyncMove(u, { holobotId: 'kuma', equipped: 'standard' }), e => e.code === 'not_owned');
});

test('C: another bot\'s move cannot be equipped, even when its id was planted in this bot\'s stored unlocked list', () => {
  const planted = user({}, { liveMoves: ranks(1), syncMove: { unlocked: ['lunar-rush', 'comet-cross'], equipped: 'lunar-rush' } });
  assert.throws(() => S.transactEquipSyncMove(planted, { holobotId: 'ace', equipped: 'lunar-rush' }), e => e.code === 'wrong_move');
  assert.equal(S.equippedSignatureFor(planted, 'ace'), null, 'a stored foreign id never fights');
});

// ------------------------------------------------------------------ D the stored field
test('D: readSyncMove is defensive (junk = nothing bought; unknown ids dropped; equipped must be unlocked)', () => {
  for (const junk of [undefined, null, 'x', [], { unlocked: 'comet-cross' }, { unlocked: [7, null] }, { equipped: 'comet-cross' }])
    assert.deepEqual(S.readSyncMove(junk), { unlocked: [], equipped: 'standard' }, JSON.stringify(junk));
  assert.deepEqual(S.readSyncMove({ unlocked: ['mega', 'comet-cross', 'comet-cross'], equipped: 'mega' }), { unlocked: ['comet-cross'], equipped: 'standard' });
  assert.equal(S.equippedSignatureOf(bot('ACE', 1, { syncMove: owned('comet-cross') })).moveId, 'comet-cross');
  assert.equal(S.equippedSignatureOf(bot('ACE', 1, { syncMove: owned('comet-cross', 'standard') })), null);
  assert.equal(S.equippedSignatureFor({ holobots: [bot('ACE', 1, { syncMove: owned('comet-cross') })] }, 'wolf'), null);
});

test('D: syncMove survives a write by every other writer of the holobots array', () => {
  const PE = require('../lib/lib/progressionEconomy.js');
  const FS = require('../lib/lib/fitnessSyncOutcome.js');
  const AE = require('../lib/lib/arenaEconomy.js');
  const BP = require('../lib/lib/battleProgression.js');
  const HL = require('../lib/lib/holobotLoadout.js');
  const ME = require('../lib/lib/mintingEconomy.js');
  const L = require('../lib/lib/liveMoveRanks.js');
  const sm = owned('comet-cross');
  const u = () => ({ syncPoints: 5000, holosTokens: 100, blueprints: { ace: 500 }, legendaryBlueprints: 1, rankSkips: 1,
    holobots: [bot('ACE', 5, { syncMove: sm, liveMoves: ranks(1), moveSystemVersion: 2, attributePoints: 3, syncAbilityUnlocks: ['x'], syncStats: { bond: 0, focus: 0, guard: 0, power: 0, tempo: 0 } }), bot('KUMA', 3)] });
  const keeps = (label, holobots) => assert.deepEqual(holobots.find(h => h && h.name === 'ACE').syncMove, sm, `${label}: syncMove kept`);
  keeps('fitnessSyncOutcome', FS.computeFitnessSyncOutcome(u(), {}, { date: '2026-11-11', stepsTotal: 4000, expAwarded: 500, holobotName: 'ACE', sessionIncrement: 1, distanceMeters: 1000 }).userUpdates.holobots);
  keeps('syncWatchWorkoutRewards', [P.applyWorkoutCareer(P.applyHolobotExperience(u().holobots[0], 500), { date: '2026-11-11', distanceMeters: 100 })]);
  keeps('applyQuestClaim', PE.applyQuestClaim(u(), { questId: 'forest_patrol', holobotName: 'ACE', holobotPower: 99999 }, 0).updates.holobots);
  keeps('applyTrainingClaim', PE.applyTrainingClaim(u(), { courseId: 'attack', holobotName: 'ACE', statBoosts: { attack: 12 } }).updates.holobots);
  keeps('buildSyncStatUpgrade', PE.buildSyncStatUpgrade(u(), 'ACE', 'power').updates.holobots);
  keeps('buildAttributeBoostRaw', PE.buildAttributeBoostRaw(u(), { holobotName: 'ACE', attribute: 'attack', requestId: 'req_sig_boost_1' }).updates.holobots);
  keeps('buildArenaSettlementUpdatesRaw', AE.buildArenaSettlementUpdatesRaw(u(), 'ACE', { combosCompleted: 0, didWin: true, opponentName: 'HARE', perfectDefenses: 0, tierId: 'rookie' }).updates.holobots);
  keeps('awardBattleExperienceRaw', BP.awardBattleExperienceRaw(u(), ['ace'], { kind: 'rival', tier: 3, didWin: true }, T0).holobots);
  keeps('buildEquipSyncAbility', HL.buildEquipSyncAbility(u(), { holobotName: 'ACE', abilityId: 'x' }).updates.holobots);
  keeps('buildRankUpgradeUpdates', ME.buildRankUpgradeUpdates(u(), 'ACE', 'Champion').updates.holobots);
  keeps('buildLegendaryAscensionRaw', ME.buildLegendaryAscensionRaw(u(), 'ACE').updates.holobots);
  keeps('buildRankSkipRaw', ME.buildRankSkipRaw(u(), 'ACE').updates.holobots);
  keeps('upgradeHolobotMove (live form)', L.transactMoveUpgrade(u(), { holobotName: 'ACE', liveMoveSlot: 'special', expectedRank: 1 }).updates.holobots);
  // and the reverse: an unlock keeps the Move Lab ranks
  const fresh = u(); fresh.holobots[0] = { ...fresh.holobots[0], syncMove: undefined };
  assert.deepEqual(S.transactUnlockSyncMove(fresh, { holobotId: 'ace', moveId: 'comet-cross' }).updates.holobots[0].liveMoves, ranks(1));
});

// ------------------------------------------------------------------ E the rules-9 ask in every live host
test('E: the ask: duel-rules-9 is a live ask and implies -8 / -7 / -6; anything else is not', () => {
  assert.equal(R9.RULES_SCHEMA_9_ID, 'duel-rules-9');
  assert.deepEqual([...R9.LIVE_FIGHT_RULES_ASKS], ['duel-rules-6', 'duel-rules-7', 'duel-rules-8', 'duel-rules-9', 'duel-rules-10']);
  assert.deepEqual(R9.rulesAskFlags('duel-rules-9'), { rules9: true, rules8: true, rules7: true, rules6: true });
  assert.deepEqual(R9.rulesAskFlags('duel-rules-8'), { rules9: false, rules8: true, rules7: true, rules6: true });
  assert.deepEqual(R9.rulesAskFlags(undefined), { rules9: false, rules8: false, rules7: false, rules6: false });
  for (const bad of ['duel-rules-5', 'duel-rules-11', '', 9, null]) assert.equal(R9.isLiveFightRulesAsk(bad), false, String(bad));
  assert.deepEqual([9, 8, 7, 6, null].map(l => R9.rulesAskLevel(R9.rulesAskForLevel(l).rules9 ? 'duel-rules-9' : R9.rulesAskForLevel(l).rules8 ? 'duel-rules-8' : R9.rulesAskForLevel(l).rules7 ? 'duel-rules-7' : R9.rulesAskForLevel(l).rules6 ? 'duel-rules-6' : undefined)), [9, 8, 7, 6, null]);
  assert.equal(F.RULES_SCHEMA_9, 'duel-rules-9', 'the copied sim (rules9.ts)');
  assert.equal(R9.RULES_SCHEMA_9_ID, F.RULES_SCHEMA_9);
  assert.equal(R9.RULES_9_SIM_READY, true);
  assert.deepEqual([...F.SIG_MOVE_KEYS], [...S.SIGNATURE_BLOCK_KEYS], 'the move block keys are the sim\'s');
  assert.deepEqual({ ...F.SigTrait }, { Rush: S.SIG_TRAIT.RUSH, Double: S.SIG_TRAIT.DOUBLE, Armor: S.SIG_TRAIT.ARMOR, Crush: S.SIG_TRAIT.CRUSH, Slip: S.SIG_TRAIT.SLIP });
});

/**
 * A rules-9 issue against the rules-8 issue of the same inputs: rulesId / schema / simVersion say rules-9; pace, phase and jump are
 * the sim defaults (all three always); the sig block's traits are `traits` per fighter (null = no move; all null = no sig block);
 * hpScaleLights is the rules-8 value x the rank's pace per mille; every other number, fighter, CPU row and the seed are unchanged;
 * the stored issue passes the host's readIssue (hash + shape).
 */
const { readIssue } = require('../lib/sim/fight/replay.js');
function assertRules9Of(nine, eight, traits, rank) {
  assert.match(nine.rulesId, /^duel-rules-9:/); assert.match(eight.rulesId, /^duel-rules-8:/);
  const n = nine.rules, e = eight.rules;
  assert.equal(n.schemaVersion, 'duel-rules-9'); assert.equal(n.simVersion, 'duel-sim-8');
  assert.deepEqual(n.pace, F.PACE_DEFAULTS); assert.deepEqual(n.phase, F.PHASE_DEFAULTS); assert.deepEqual(n.jump, F.JUMP_DEFAULTS);
  if (traits.every(t => t === null)) assert.equal('sig' in n, false, 'no move anywhere: no sig block');
  else assert.deepEqual(n.sig.moves.map(m => m && m.trait), traits, 'sig block per fighter');
  // the issued CPU rank decides the pace per mille (rank names: 'champion' etc. in the issued skill row)
  assert.equal(eight.cpu.rank.rank, String(rank).toLowerCase(), 'expected rank');
  assert.equal(n.rules.hpScaleLights, R9.rules9HpScaleLights(e.rules.hpScaleLights, rank), 'rules-9 fight length');
  assert.deepEqual({ ...n.rules, hpScaleLights: 0 }, { ...e.rules, hpScaleLights: 0 });
  for (const k of ['fighters', 'chase', 'attrs', 'tempo', 'guard', 'stamina']) assert.deepEqual(n[k], e[k], k);
  assert.deepEqual(nine.cpu, eight.cpu); assert.deepEqual(nine.player, eight.player); assert.equal(nine.seed, eight.seed);
  assert.ok(readIssue(nine));
}
const T = S.SIG_TRAIT;

const issueArgs = { battleId: 'rb_r9', seed: SEED, tier: 4, mentor: false, chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true };
const pc = (extra = {}) => ({ ...combatant('ace', 480, 90, 200), speed: 60, intelligence: 50, level: 5, ...extra });

test('E: buildFightReplayIssue: a rules-9 ask issues duel-rules-9 (pace + phase + jump always, the player\'s Signature in the sig block, CPU null)', () => {
  const eight = FI.buildFightReplayIssue({ ...issueArgs, player: [pc()], opponent: [combatant('wolf', 450, 85, 40)] });
  const nine = FI.buildFightReplayIssue({ ...issueArgs, paceRules: true, player: [FI.withSignatureMove(pc(), S.signatureMoveForBot('ace'))], opponent: [combatant('wolf', 450, 85, 40)] });
  assertRules9Of(nine, eight, [T.DOUBLE, null], 'Champion');
  assert.deepEqual(nine.rules.sig.moves[0], S.signatureMoveBlock(S.signatureMoveForBot('ace'), eight.rules.fighters[0], eight.rules.rules));
  // no Signature equipped: rules-9 without a sig block
  assertRules9Of(FI.buildFightReplayIssue({ ...issueArgs, paceRules: true, player: [pc()], opponent: [combatant('wolf', 450, 85, 40)] }), eight, [null, null], 'Champion');
  // the mentor issue is Rookie
  const m8 = FI.buildFightReplayIssue({ ...issueArgs, mentor: true, player: [pc()], opponent: [combatant('wolf', 450, 85, 40)] });
  assertRules9Of(FI.buildFightReplayIssue({ ...issueArgs, mentor: true, paceRules: true, player: [pc()], opponent: [combatant('wolf', 450, 85, 40)] }), m8, [null, null], 'Rookie');
  // the ask falls back exactly as the older asks do: without the stamina block (no rules-8 issue) it changes nothing
  for (const extra of [{ staminaWind: false }, { guardHold: false, staminaWind: false }, { live: false }, { tempo: false }, { attrs: false }]) {
    const a = FI.buildFightReplayIssue({ ...issueArgs, ...extra, player: [pc()], opponent: [combatant('wolf', 450, 85, 40)] });
    const b = FI.buildFightReplayIssue({ ...issueArgs, ...extra, paceRules: true, player: [FI.withSignatureMove(pc(), S.signatureMoveForBot('ace'))], opponent: [combatant('wolf', 450, 85, 40)] });
    assert.equal(JSON.stringify(b), JSON.stringify(a), JSON.stringify(extra));
  }
  // a Signature on any older issue changes nothing either
  for (const extra of [{}, { staminaWind: false }, { guardHold: false, staminaWind: false }, { tempo: false, guardHold: false, staminaWind: false }]) {
    const a = FI.buildFightReplayIssue({ ...issueArgs, ...extra, player: [pc()], opponent: [combatant('wolf', 450, 85, 40)] });
    const b = FI.buildFightReplayIssue({ ...issueArgs, ...extra, player: [FI.withSignatureMove(pc(), S.signatureMoveForBot('ace'))], opponent: [combatant('wolf', 450, 85, 40)] });
    assert.equal(JSON.stringify(b), JSON.stringify(a), JSON.stringify(extra));
  }
  assert.equal(FI.withSignatureMove(pc(), null).signatureMove, undefined);
});

const sigBot = (name, level, extra = {}) => bot(name, level, { liveMoves: ranks(1), syncMove: owned(S.signatureMoveForBot(name).moveId), ...extra });

test('E: rival host: the rules-9 ask issues duel-rules-9; the player carries its stored Signature, the CPU never does; the fight settles verified', async () => {
  const opts = { fightReplay: true, issueLegacy: false, allowLegacySettlement: false, fightChase: true, fightAttrs: true, fightSeed: () => SEED };
  const issueRival = async (holobot, fightRules) => {
    const rdb = fakeDb({ now: T0 }), uid = 'r9_rival';
    rdb.put(`users/${uid}`, { holobots: [holobot], holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] } });
    let reply;
    const calls = await capturing(async () => { reply = await transactRivalBattle(rdb, uid, { schemaVersion: 'rival-battle-3', operation: 'issue', duelInputs: 'duel-inputs-2', fightRules }, T0, () => 0.4, opts); });
    return { duel: reply.duel, input: calls[0] };
  };
  const eight = await issueRival(sigBot('ACE', 20), 'duel-rules-8'), nine = await issueRival(sigBot('ACE', 20), 'duel-rules-9');
  assertRules9Of(nine.duel, eight.duel, [T.DOUBLE, null], 'Rookie');   // a new pilot's town rival (tier 0)
  assert.equal(nine.input.paceRules, true); assert.equal(eight.input.paceRules, false);
  assert.equal(nine.input.player[0].signatureMove.moveId, 'comet-cross', 'read from the stored profile');
  assert.ok(nine.input.opponent.every(c => !c.signatureMove), 'the town rival CPU never carries one');
  assert.notEqual(nine.input.ghostSignatures, true);
  const plain = await issueRival(bot('ACE', 20, { liveMoves: ranks(1) }), 'duel-rules-9');
  assert.equal(plain.input.player[0].signatureMove, undefined, 'nothing bought: no move');
  await assert.rejects(issueRival(sigBot('ACE', 20), 'duel-rules-11'), /invalid_request/);
  // end to end: issue -> a smart player's log -> the rival settle verifies it with the rules-9 core + rules-9 CPU brain
  const { recordFightLog, smartPlayer, verifyFightReplay } = await import('./lib/fight-replay-helpers.mjs');
  const rdb = fakeDb({ now: T0 }), uid = 'r9_rival_settle';
  rdb.put(`users/${uid}`, { holobots: [sigBot('ACE', 30)], holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] } });
  const call = (c, t) => transactRivalBattle(rdb, uid, { schemaVersion: 'rival-battle-3', ...c }, t, () => 0.4, opts);
  const issue = await call({ operation: 'issue', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-9' }, T0);
  assert.match(issue.duel.rulesId, /^duel-rules-9:/);
  const log = recordFightLog(issue.duel, smartPlayer(issue.duel, 'ace', 'Legendary')).wire;
  const expected = verifyFightReplay(issue.duel, log, { battleId: issue.battleId });
  const settled = await call({ operation: 'settle', battleId: issue.battleId, inputLog: log }, T0 + 120_000);
  assert.equal(settled.didWin, expected.receipt.winner === 'player');
  assert.deepEqual(settled.fightReceipt, expected.receipt, 'the host settled from its own rules-9 replay');
});

test('E: Arena host: rules-9 ask issues duel-rules-9 (never on a cup), player Signature from storage, Arena CPU none', async () => {
  const issueArena = async (holobot, fightRules, extra = {}) => {
    const adb = fakeDb({ now: T0 }), uid = 'r9_arena';
    await adb.doc(`users/${uid}`).set({ holobots: [holobot], arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false } });
    let reply;
    const calls = await capturing(async () => { reply = await A.transactArenaMatch(adb, uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: 'req_r9_0001', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', duelSchema: 'duel-receipt-1', duelInputs: 'duel-inputs-2', fightRules, ...extra },
      T0, { arenaFightReplay: true, fightChase: true, fightAttrs: true, fightSeed: () => SEED }); });
    return { duel: reply.duel, input: calls[0] };
  };
  const eight = await issueArena(sigBot('ACE', 4), 'duel-rules-8'), nine = await issueArena(sigBot('ACE', 4), 'duel-rules-9');
  assertRules9Of(nine.duel, eight.duel, [T.DOUBLE, null], FI.fightRankForTier(A.ARENA_FIGHT_RANK_TIER[0]));
  assert.equal(nine.input.paceRules, true);
  assert.equal(nine.input.player[0].signatureMove.moveId, 'comet-cross');
  assert.ok(nine.input.opponent.every(c => !c.signatureMove));
  await assert.rejects(issueArena(sigBot('ACE', 4), 'duel-rules-9', { tournamentId: 'starter', duelSchema: undefined, duelInputs: undefined }), /invalid_request/);
});

test('E: Guild Court: the rules-9 ask issues duel-rules-9 for the court; the beast never carries a Signature', async () => {
  const c = HZ.validateHoloZoneCommand({ operation: 'issue', zoneId: 'guild_court', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-9' });
  assert.deepEqual(c.live, { rules6: true, liveOnly: true, rules7: true, rules8: true, rules9: true });
  const fighter = { ...pc(), holobotId: 'ace', currentHealth: 480 };
  const base = { fighter, gear: EMPTY_PART_BOOSTS, zoneId: 'guild_court', tier: 0, runId: 'zr_r9', seed: SEED, chase: true, attrs: true, tempo: true, guardHold: true, staminaWind: true };
  let k9;
  const calls = await capturing(async () => { k9 = courtLiveIssue({ ...base, paceRules: true, signature: S.signatureMoveForBot('ace') }); });
  const k8 = courtLiveIssue(base);
  assert.ok(k8, 'court issue expressible');
  assertRules9Of(k9, k8, [T.DOUBLE, null], 'Rookie');
  assert.equal(calls[0].paceRules, true);
  assert.equal(calls[0].player[0].signatureMove.moveId, 'comet-cross');
  assert.ok(calls[0].opponent.every(o => !o.signatureMove), 'court beast: none');
});

test('E: wild duel host: the rules-9 ask issues duel-rules-9; the player carries its Signature, the wild Holobot never does', async () => {
  const Host = require('../lib/city/wildDuelHost.js');
  const City = require('../lib/city/cityEncounterHost.js');
  const issueWild = async (fightRules) => {
    const db = fakeDb({ now: T0 }), uid = `r9_wild_${fightRules}`;
    const strong = sigBot('ACE', 21, { boostedAttributes: { attack: 2000, defense: 2000, health: 2000, speed: 2000 } });
    db.put(`users/${uid}`, { holosTokens: 0, buddyUnits: { light: 3, medium: 0, heavy: 0 }, holobots: [strong], travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] } });
    await City.provisionCityEncounter(db, uid, { schemaVersion: 'city-encounter-1', operation: 'provisionSpot', spotId: 'kuma_transit' }, 'cd'.repeat(32), T0);
    let reply;
    const calls = await capturing(async () => { reply = await Host.transactWildDuel(db, uid, { schemaVersion: 'wild-duel-1', operation: 'issue', requestId: `req_${uid}`, spotId: 'kuma_transit', tier: 'light', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules },
      T0, { enabled: true, fightChase: true, fightAttrs: true, fightSeed: () => SEED, battleId: () => 'wd_' + '9'.repeat(32) }); });
    return { duel: reply.duel, input: calls[0] };
  };
  const eight = await issueWild('duel-rules-8'), nine = await issueWild('duel-rules-9');
  const W = require('../lib/lib/wildDuel.js');
  assertRules9Of(nine.duel, eight.duel, [T.DOUBLE, null], FI.fightRankForTier(W.WILD_DUEL_RANK_TIER));
  assert.equal(nine.input.paceRules, true);
  assert.equal(nine.input.player[0].signatureMove.moveId, 'comet-cross');
  assert.ok(nine.input.opponent.every(c => !c.signatureMove), 'wild CPU: none');
});

test('E: PvP daily: a real player\'s ghost carries its owner\'s equipped Signature (server-only), a seeded squad never does', () => {
  const profile = { rivalWins: 15, username: 'Nyx', holobots: [sigBot('ACE', 5), bot('KUMA', 6, { syncMove: owned('bearwall-slam', 'standard') })], travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace', 'kuma'] } };
  const cand = PV.candidateFromProfile('near1', profile, ['ace', 'kuma']);
  assert.equal(cand.squad.find(m => m.holobotId === 'ace').signatureMoveId, 'comet-cross');
  assert.equal('signatureMoveId' in cand.squad.find(m => m.holobotId === 'kuma'), false, 'owned but not equipped: no move');
  const g = PV.pvpGhostSignatures('player', cand.squad);
  assert.deepEqual(Object.keys(g.moves), ['ace']); assert.equal(g.moves.ace.moveId, 'comet-cross');
  assert.ok(g.squad.every(m => !('signatureMoveId' in m)), 'the reply / battle lineup never carries the field');
  assert.deepEqual(PV.pvpGhostSignatures('seeded', cand.squad).moves, {}, 'a seeded opponent is a CPU squad');
  // a forged / foreign id on a ghost member is ignored
  assert.deepEqual(PV.pvpGhostSignatures('player', [{ ...cand.squad[1], signatureMoveId: 'comet-cross' }]).moves, {});
  // the list reply never shows it
  const doc = PV.buildPvpDaily('me', 1, [cand], T0);
  assert.ok(!JSON.stringify(PV.pvpDailyView(doc, T0)).includes('comet-cross'));
});

test('E: PvP daily store: the issue gives the ghost its owner\'s Signature, the player its own; reply and stored battle carry no ghost field', async () => {
  const { transactPvpDaily } = require('../lib/pvp/pvpDailyStore.js');
  const db = fakeDb({ now: T0 });
  const pilot = (wins, name, holobots) => ({ buddyUnits: { light: 1, medium: 0, heavy: 0 }, rivalWins: wins, username: name, holobots, travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: holobots.map(h => h.name.toLowerCase()) } });
  db.put('users/me', pilot(25, 'Me', [sigBot('WOLF', 6)]));
  db.put('users/near1', pilot(15, 'Nyx', [sigBot('ACE', 5)]));
  // fakeDb has no range query: the store's candidate read is served from a list built here exactly as readCandidates does
  db.collection = () => { const q = { where: () => q, select: () => q, limit: () => q, get: async () => ({ docs: [{ id: 'near1', data: () => structuredClone(db.read('users/near1')) }] }) }; return q; };
  const saved = { c: process.env.HOLOCITY_FIGHT_CHASE, a: process.env.HOLOCITY_FIGHT_ATTRS };
  process.env.HOLOCITY_FIGHT_CHASE = '1'; process.env.HOLOCITY_FIGHT_ATTRS = '1';
  try {
    const list = await transactPvpDaily(db, 'me', { operation: 'list' }, T0, 'gate');
    const target = list.opponents.find(o => o.callsign === 'Nyx');
    assert.ok(target, 'the real player is listed');
    let issued;
    const calls = await capturing(async () => { issued = await transactPvpDaily(db, 'me', { operation: 'issue', opponentId: target.opponentId, duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-9' }, T0, 'gate'); });
    assert.equal(issued.duel.mode, 'input-log');
    assert.match(issued.duel.rulesId, /^duel-rules-9:/);
    for (const k of ['pace', 'phase', 'jump']) assert.ok(issued.duel.rules[k], k);
    const input = calls[0];
    assert.equal(input.paceRules, true);
    assert.equal(input.ghostSignatures, true);
    assert.equal(input.player[0].signatureMove.moveId, 'lunar-rush', 'the player: its own stored move');
    assert.equal(input.opponent[0].signatureMove.moveId, 'comet-cross', 'the ghost: its owner\'s move');
    assert.equal(input.rivalScale, undefined, 'a PvP ghost is never rival-scaled');
    assert.ok(!JSON.stringify(issued).includes('signatureMoveId'), 'reply');
    assert.ok(!JSON.stringify(db.read(`rivalBattles/me/battles/${issued.battleId}`)).includes('signatureMoveId'), 'stored battle');
    // the issued sig block: side 0 = LUNAR RUSH (the player's), side 1 = COMET CROSS (the ghost owner's)
    assert.deepEqual(issued.duel.rules.sig.moves.map(b => b && b.trait), [S.SIG_TRAIT.RUSH, S.SIG_TRAIT.DOUBLE]);
    assert.ok(readIssue(issued.duel));
  } finally {
    for (const [k, v] of [['HOLOCITY_FIGHT_CHASE', saved.c], ['HOLOCITY_FIGHT_ATTRS', saved.a]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

// ------------------------------------------------------------------ F the move block + the rival-scaling bench
test('F: issuedSignatureBlocks: side 0 = the player\'s own equipped move; side 1 null for every CPU; a PvP ghost carries its owner\'s', () => {
  const rules = F.defaultRulesValues();
  const fighters = [F.kitFighter('ace'), F.kitFighter('kuma'), { ...F.kitFighter('wolf'), side: 1 }];
  const player = [{ holobotId: 'ace', signatureMove: S.signatureMoveForBot('ace') }, { holobotId: 'kuma' }];
  const ghost = [{ holobotId: 'wolf', signatureMove: S.signatureMoveForBot('wolf') }];
  const cpu = R9.issuedSignatureBlocks({ rules, fighters, player, opponent: ghost });
  assert.deepEqual(cpu, [S.signatureMoveBlock(S.signatureMoveForBot('ace'), fighters[0], rules), null, null], 'CPU side null even if a combatant carried one');
  const pvp = R9.issuedSignatureBlocks({ rules, fighters, player, opponent: ghost, ghostOwners: true });
  assert.deepEqual(pvp[2], S.signatureMoveBlock(S.signatureMoveForBot('wolf'), fighters[2], rules));
  assert.equal(R9.issuedSignatureBlocks({ rules, fighters, player: [{ holobotId: 'ace' }, { holobotId: 'kuma' }], opponent: [{ holobotId: 'wolf' }] }), null, 'no move anywhere: no block');
  assert.equal(R9.issuedSignatureBlocks({ rules, fighters, player: [{ holobotId: 'ace', signatureMove: S.signatureMoveForBot('wolf') }, { holobotId: 'kuma' }], opponent: [{ holobotId: 'wolf' }] }), null, 'another bot\'s row never applies');
  assert.equal(R9.issuedSignatureBlocks({ rules, fighters, player: [{ holobotId: 'ace', signatureMove: { ...S.signatureMoveForBot('ace'), damagePm: 2000 } }, { holobotId: 'kuma' }], opponent: [{ holobotId: 'wolf' }] }), null, 'a forged row (not the table object) never applies');
});

test('F: rules-9 fight length: the issued hpScaleLights x the Lite practice per-rank table', () => {
  assert.deepEqual([...R9.RULES9_PACE_LIGHTS_PM], [750, 750, 850, 850, 900, 1000]);
  assert.deepEqual(F.RANKS.map(r => R9.rules9HpScaleLights(17, r)), [13, 13, 14, 14, 15, 17]);
  assert.equal(R9.rules9HpScaleLights(0, 'Rookie'), 0);
  assert.equal(R9.rules9HpScaleLights(17, 'nope'), 17);
});

test('F: rival-scaling bench: a player\'s Signature is never copied to a scaled CPU (every rank, rival and player profile)', async () => {
  const { signatureCopyCheck } = await import('./bench-rival-scaling.mjs');
  const r = signatureCopyCheck();
  assert.ok(r.fights >= 100, `${r.fights} issues`);
  assert.equal(r.cpuBlocks, 0, 'no CPU move block');
  assert.equal(r.cpuStatDiffs, 0, 'scaled CPU numbers identical with and without the player\'s Signature');
  assert.equal(r.playerBlocks, r.fights, 'the player keeps its own move');
});
