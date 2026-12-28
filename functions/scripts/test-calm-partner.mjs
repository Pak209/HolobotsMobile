// The first duel as a live one: duel-rules-10 against a calm partner, issued only to a pilot who still has that duel before him and only when
// the app asks for it by name. The partner is the phone app's practice partner to the bit; what the duel pays is what the warm-up pays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as H from './lib/live-hosts.mjs';
import { pinFlags } from './lib/flag-env.mjs';
import { F, recordFightLog, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
const require = createRequire(import.meta.url);
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js'), { transactPvpDaily } = require('../lib/pvp/pvpDailyStore.js'), { cpuBrainForIssue } = require('../lib/sim/fight/koBrain.js');
const { readIssue } = require('../lib/sim/fight/replay.js'), { CALM } = require('../lib/sim/fight/calmPartner.js'), R = require('../lib/lib/rules10Issue.js'), P = require('../lib/lib/progression.js');
const on = () => pinFlags({ HOLOCITY_RULES_10: '1', HOLOCITY_RIVAL_SCALING: '1', HOLOCITY_REWARDS_79: undefined }); on();
const ASK = 'duel-rules-10-calm', T0 = H.T0, code = H.code, FIRST = { onboarding: { step: 3, skipped: false, stepAt: null } };
const OLD = JSON.parse(readFileSync(new URL('./fixtures/duel-rules-10/calm-cases.json', import.meta.url)));
const hosts = { fightReplay: true, issueLegacy: true, allowLegacySettlement: true, ...H.FIGHT };
function pilot(extra = {}, level = 1) {
  const a = H.account({ holobots: [{ name: 'ACE', level, experience: 0, nextLevelExp: P.calculateExperience(level + 1), attributePoints: 0, boostedAttributes: {} }], holosTokens: 300, buddyUnits: { light: 0, medium: 0, heavy: 0 }, ...FIRST, ...extra });
  const call = (c, t, o = {}) => transactRivalBattle(a.db, a.uid, { schemaVersion: 'rival-battle-3', ...c }, t, () => 0.4, { ...hosts, ...o });
  return { ...a, call, first: (t = T0, o, c = {}) => call({ operation: 'issue', duelInputs: 'duel-inputs-2', fightRules: ASK, ...c }, t, o), stored: (id) => a.db.read(`rivalBattles/${a.uid}/battles/${id}`) };
}
const own = (rows) => { let i = 0, left = rows[0][0]; return { read: () => { while (left === 0 && i < rows.length - 1) left = rows[++i][0]; if (left > 0) left--; const [, moveX, moveZ, guard, press, stepX, stepZ, specialTier, deploy, target] = rows[i]; return F.toInput({ ...F.idleRecord(), moveX, moveZ, guard, press, stepX, stepZ, specialTier, deploy, target }); } }; };
/** Plays an issued fight for `ticks` and says what the partner did. */
function play(issue, player, ticks = 5400, look = () => {}) {
  const { rules, chase, attrs, tempo } = F.rulesDocFromJson(issue.rules), stream = [], hashes = [], strikes = []; let other = 0, hp0;
  const core = new F.FightCore(rules, issue.seed, chase, attrs, tempo), view = new F.FightView(core, 1), brain = cpuBrainForIssue(tempo, issue.cpu); brain.begin(1, issue.cpu.profile, issue.cpu.rank);
  hp0 = core.F[0].hp;
  while (core.tick < ticks && !core.ended) {
    const c = brain.decide(view, core.rng[1]), p = player.read(core.tick + 1, 0, core); stream.push([c.moveX, c.moveZ, c.guard ? 1 : 0, c.press, c.stepX, c.stepZ, c.specialTier, c.deploy, c.target]); const seen = core.events.length; core.step(p, c); look(core);
    for (const e of core.events.slice(seen)) if (e.side === 1) { if (e.kind === F.EventKind.Telegraph) strikes.push({ t: e.tick, move: e.move }); else if ([F.EventKind.Feint, F.EventKind.Shove, F.EventKind.GuardRaise].includes(e.kind)) other++; }
    if (core.tick % 15 === 0) hashes.push(core.stateHash().slice(0, 12));
  }
  return { core, stream, hashes, strikes, other, hp0 };
}
for (const f of OLD.fights) test(`the partner is the one of the phone app and of the city, to the bit: ${f.name}`, () => {
  const r = play(f.issue, own(f.player), f.endTick); assert.deepEqual(r.hashes, f.hashes); assert.equal(r.core.stateHash(), f.finalHash); assert.equal(r.core.ended ? r.core.winner : -1, f.winner);
  assert.equal(createHash('sha256').update(JSON.stringify(r.stream)).digest('hex'), f.cpuStream);
});

test('the issue: the first duel as today, by the new rules, and the partner is named', async () => {
  const w = pilot(), i = await w.first(); const c = i.duel.cpu;
  assert.equal(H.id(i.duel), 'duel-rules-10'); assert.deepEqual([c.calm, Object.keys(c).at(-1), c.rank.rank, c.roster.map((x) => x.holobotId)], [1, 'calm', 'rookie', ['wolf']]);
  assert.equal(i.duel.rules.ko.rows[1].hpPm, 3000); assert.ok(readIssue(i.duel)); assert.equal(w.stored(i.battleId).onboardingMentor, true);
  // against the ordinary rules-10 issue of the same pilot: his health and his name are all that differs
  const o = await pilot().first(T0, {}, { fightRules: 'duel-rules-10' }), a = structuredClone(i.duel), b = structuredClone(o.duel); a.rules.ko.rows[1].hpPm = b.rules.ko.rows[1].hpPm; delete a.cpu.calm;
  for (const d of [a, b]) { delete d.rulesHash; delete d.rulesId; for (const k of ['maxHp', 'hp']) delete d.rules.fighters[1][k]; } assert.deepEqual(a, b); assert.ok(!('calm' in o.duel.cpu));
});
test('who no longer has the first duel before him gets the ordinary issue; the ordinary ask never gets the partner', async () => {
  for (const onboarding of [{ step: 4, skipped: false, stepAt: 1 }, { step: 7, skipped: true, stepAt: null }, undefined]) { const i = await pilot({ onboarding }).first(); assert.equal(H.id(i.duel), 'duel-rules-10'); assert.ok(!('calm' in i.duel.cpu)); assert.notEqual(i.duel.rules.ko.rows.at(-1).hpPm, 3000); }
});
test('refused before anything is written: the switch off, no replay, no input log, another host', async () => {
  const w = pilot(), before = H.dump(w.db);
  pinFlags({ HOLOCITY_RULES_10: undefined }); await assert.rejects(w.first(), code('invalid_request')); on();
  await assert.rejects(w.first(T0, { fightReplay: false }), code('live_unavailable')); await assert.rejects(w.first(T0, { fightReplay: false }, { duelSchema: 'duel-receipt-1' }), code('live_unavailable'));
  await assert.rejects(w.first(T0, { fightAttrs: false }), code('live_unavailable')); await assert.rejects(w.first(T0, {}, { duelInputs: undefined }), code('invalid_request')); assert.equal(H.dump(w.db), before);
  await assert.rejects(transactPvpDaily(w.db, w.uid, { schemaVersion: 'pvp-daily-1', operation: 'issue', opponentId: 'x', duelInputs: 'duel-inputs-2', fightRules: ASK }, T0), code('invalid_request'));
  for (const host of ['arena', 'wild']) await assert.rejects(H.HOSTS[host](ASK), code('invalid_request'), host); assert.equal(H.dump(w.db), before);
  assert.ok(!('calm' in (await H.HOSTS.court(ASK, FIRST)).duel.cpu), 'the court reads an unknown ask as none, as ever');
});

const jab = (every = 30) => ({ read: (t) => ({ ...F.idleInput(), moveX: 127, press: t % every === 0 ? F.Press.Light : F.Press.None }) });
const settleWin = async (w, i, at) => { const log = recordFightLog(i.duel, jab()).wire; assert.equal(verifyFightReplay(i.duel, log, { battleId: i.battleId }).receipt.winner, 'player'); return w.call({ operation: 'settle', battleId: i.battleId, inputLog: log }, at); };
const RIVAL_DOC = (w) => { const d = w.db.read(`rivalBattles/${w.uid}`); return d; };
for (const rewards of [undefined, '1']) test(`a win pays exactly what the warm-up pays and moves the same flags${rewards ? ' (rewards-79 on)' : ''}`, async () => {
  pinFlags({ HOLOCITY_REWARDS_79: rewards });
  try {
    const at = T0 + 300_000, old = pilot(), o = await old.call({ operation: 'issue', healthSchema: 'rival-health-1' }, T0); assert.equal(old.stored(o.battleId).onboardingMentor, true);
    const paid = await old.call({ operation: 'settle', battleId: o.battleId, didWin: true, fielded: ['ace'], healthSchema: 'rival-health-1' }, at);
    const w = pilot(), i = await w.first(), won = await settleWin(w, i, at), a = structuredClone(old.user()), b = structuredClone(w.user());
    assert.equal(won.didWin, true); const { fightReceipt, battleId, ...reply } = won, { battleId: _b, ...was } = paid; assert.ok(fightReceipt.verified); assert.deepEqual(reply, was);
    // health is the fight's own, and a lesson the fight showed is noted; nothing else differs
    assert.ok(a.onboarding.step === 4 && b.onboarding.step === 4); for (const u of [a, b]) { delete u.holobotVitals; delete u.duelLessons; } assert.deepEqual(b, a); assert.deepEqual(RIVAL_DOC(w), RIVAL_DOC(old));
    // the first live win of the day is still to come
    assert.equal(w.db.read(`firstWinOfDay/${w.uid}`), undefined);
    const again = await w.call({ operation: 'settle', battleId: i.battleId, inputLog: recordFightLog(i.duel, jab()).wire }, at + 1_000); assert.equal(again.alreadyProcessed, true); assert.equal(again.holosGranted, won.holosGranted); assert.ok(!('winBonus' in again));
  } finally { on(); }
});
test('a duel lost on time costs nothing, as the warm-up; leaving it after FIGHT! does not move First Steps', async () => {
  const w = pilot(), i = await w.first(), log = recordFightLog(i.duel, { read: () => F.idleInput() }).wire, before = structuredClone(w.user()), r = await w.call({ operation: 'settle', battleId: i.battleId, inputLog: log }, T0 + 300_000);
  assert.equal(r.didWin, false); assert.equal(r.fightReceipt.playerFinal[0].knockedOut, false); assert.deepEqual(w.user().holobotVitals, before.holobotVitals); assert.equal(w.user().onboarding.step, 4); assert.deepEqual(RIVAL_DOC(w).rivalLastSettledAtMs, {});
  const l = pilot(), j = await l.first(); await l.call({ operation: 'fight_started', battleId: j.battleId }, T0 + 4_000); await l.call({ operation: 'forfeit', battleId: j.battleId }, T0 + 20_000); assert.equal(l.user().onboarding.step, 3); assert.equal((await l.first(T0 + 21_000)).duel.cpu.calm, 1);
});

/** Any pilot who can still have it: levels, Holobots, seeds. */
async function issues() {
  const out = []; for (const [name, level] of [['ACE', 1], ['KUMA', 1], ['HARE', 1], ['SHADOW', 5], ['ACE', 21]]) for (const seed of ['3e', '71', 'c4']) {
    H.next.seed = seed.repeat(32); const w = pilot({ holobots: [{ name, level, experience: 0, nextLevelExp: P.calculateExperience(level + 1), attributePoints: 0, boostedAttributes: {} }], travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: [name.toLowerCase()] } }); out.push([`${name} ${level} ${seed}`, (await w.first()).duel]);
  } H.next.seed = H.SEED; return out;
}
test('one slow strike at a time, four seconds apart; no string, no SPECIAL, no guard, no fake; he knocks nobody out', async () => {
  for (const [name, issue] of await issues()) for (const [hand, p] of [['walks in and does nothing else', { read: () => ({ ...F.idleInput(), moveX: 127 }) }], ['steps about', { read: (t) => ({ ...F.idleInput(), moveX: t % 60 < 30 ? 127 : -127, moveZ: 60 }) }], ['mashes', jab(6)]]) {
    const r = play(issue, p), who = `${name}, ${hand}`; assert.ok(r.core.F[0].hp > 0 && !(r.core.ended && r.core.winner === 1 && r.core.F[0].ko), who); assert.equal(r.other, 0, who);
    r.strikes.forEach((s, k) => { assert.equal(s.move, F.Move.Heavy, who); if (k) assert.ok(s.t - r.strikes[k - 1].t >= CALM.pauseTicks, who); });
  }
});
test('he waits when the player waits', async () => { for (const [name, issue] of await issues()) { const r = play(issue, { read: () => F.idleInput() }); assert.deepEqual([r.strikes.length, r.core.F[0].hp], [0, r.hp0], name); } });
test('a player who strikes wins, slowly or fast; nobody wins before the first slow strike has come', async () => {
  for (const [name, issue] of await issues()) for (const every of [6, 30]) { const r = play(issue, jab(every)); assert.equal(r.core.winner, 0, name); assert.ok(r.strikes.length >= 1 && r.core.tick > 150, `${name} ${every}: ${r.core.tick / 30} s`); }
});
test('a stored first duel is replayed with the partner; another value of the mark is not a fight this server reads', async () => {
  const i = await pilot().first(), log = recordFightLog(i.duel, jab()).wire, v = verifyFightReplay(i.duel, log, { battleId: i.battleId }); assert.equal(v.receipt.verified, true);
  for (const calm of [0, 2, true, null]) assert.throws(() => readIssue({ ...i.duel, cpu: { ...i.duel.cpu, calm } }), (e) => e.code === 'invalid_issue', String(calm));
  const { calm: _c, ...rookie } = i.duel.cpu; assert.throws(() => verifyFightReplay({ ...i.duel, cpu: rookie }, log, { battleId: i.battleId }), (e) => e.code === 'replay_mismatch');
  assert.deepEqual(Object.keys(R.rules10Cpu('Rookie', 0)), ['ko', 'lesson']);
});
