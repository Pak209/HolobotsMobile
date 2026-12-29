// duel-rules-10 in the hosts, on the in-memory Firestore double: the switch (off by default) and the ask, the issue, the settle of a win
// that took seconds, the loss, the forfeit, the free cancel, the rest between two fights, the lessons. Rival, Arena, Guild Court, wild
// duel; the expedition's engage and settle; the daily PvP ghost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CONFIG, profile as zonePilot, T as ZT } from './zone-expedition-fixtures.mjs';
import { fakeDb } from './lib/fake-firestore.mjs';
import { pinFlags, withFlagsAsync } from './lib/flag-env.mjs';
import { buildFightReplayIssue, combatant, F, recordFightLog, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
import { account, code, dump, FIGHT, HOSTS, id, idleLog, played, rushLog, SEED, T0 } from './lib/live-hosts.mjs';
const require = createRequire(import.meta.url);
const R9 = require('../lib/lib/rules9Issue.js');
const R10 = require('../lib/lib/rules10Issue.js');
const Z = require('../lib/holozone/expedition.js');
const { transactExpedition } = require('../lib/holozone/expeditionStore.js');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');

pinFlags({ HOLOCITY_RULES_10: undefined, HOLOCITY_RIVAL_SCALING: undefined, HOLOCITY_BATTLE_IQ: undefined, HOLOCITY_READINESS_START: undefined });
const ON = { HOLOCITY_RULES_10: '1' }, OFF = { HOLOCITY_RULES_10: undefined };

test('the ask: known to every host, it includes the older asks; the switch is on only for exactly "1"', () => {
  assert.ok(R9.isLiveFightRulesAsk('duel-rules-10')); assert.ok(!R9.isLiveFightRulesAsk('duel-rules-11'));
  assert.deepEqual(R9.rulesAskFlags('duel-rules-10'), R9.rulesAskFlags('duel-rules-9'));
  assert.equal(R9.rulesAskLevel('duel-rules-10'), 10); assert.deepEqual(R9.rulesAskForLevel(10), R9.rulesAskFlags('duel-rules-9'));
  for (const [v, on] of [['1', true], ['0', false], ['true', false], [undefined, false]]) assert.equal(R10.rules10Granted('duel-rules-10', { HOLOCITY_RULES_10: v }), on, String(v));
  assert.equal(R10.rules10Granted('duel-rules-9', { HOLOCITY_RULES_10: '1' }), false);
});

for (const [name, open] of Object.entries(HOSTS)) {
  test(`${name}: switch off = no duel-rules-10 and no older one in its place (test-rules10-ask.mjs); an older ask never gets duel-rules-10`, async () => {
    const same = (w) => JSON.stringify(w.duel).replaceAll(w.id, 'ID');
    await withFlagsAsync(OFF, () => assert.rejects(open('duel-rules-10'), code('live_unavailable')));
    for (const ask of ['duel-rules-9', 'duel-rules-8', 'duel-rules-7', 'duel-rules-6']) {
      const [off, on] = [await withFlagsAsync(OFF, () => open(ask)), await withFlagsAsync(ON, () => open(ask))];
      assert.equal(id(on.duel), ask); assert.equal(same(on), same(off), `${ask} does not see the switch`);
      assert.ok(!('lessonBits' in on.duel)); for (const k of ['ko', 'lesson']) assert.ok(!(k in on.duel.cpu));
    }
  });

  test(`${name}: a win that took seconds settles as soon as it was played, pays what a win pays, and is stored as shown`, () => withFlagsAsync(ON, async () => {
    const w = await open('duel-rules-10');
    assert.equal(id(w.duel), 'duel-rules-10'); assert.deepEqual([w.duel.rules.rules.hpScaleLights, w.duel.rules.rules.perfectGuardTicks, w.duel.rules.rules.maxTicks], [12, 7, 5400]);
    assert.equal(w.duel.lessonBits, 0);
    const log = rushLog(w.duel), { receipt, lessonBits } = verifyFightReplay(w.duel, log, { battleId: w.id });
    assert.equal(receipt.winner, 'player'); assert.ok(receipt.endTick < 540, `${receipt.endTick} ticks`);
    const wait = played(receipt.endTick), before = dump(w.db);
    if (wait > 0) {
      await assert.rejects(w.settle(log, w.from + wait - 1), code('too_fast', (e) => e.retryAfterMs === 1));
      assert.equal(dump(w.db), before, 'a log sooner than it could be played writes nothing');
    }
    const r = await w.settle(log, w.from + wait);
    assert.equal(w.won(r), true); assert.equal(r.fightReceipt?.rulesId ?? w.duel.rulesId, w.duel.rulesId);
    assert.equal(w.user().duelLessons ?? 0, lessonBits, 'the lessons of the fight');
    // the same win a minute later pays the same
    const late = await open('duel-rules-10');
    assert.deepEqual(w.paid(r), late.paid(await late.settle(rushLog(late.duel), late.from + 60_000)));
    assert.ok(w.paid(r).some((x) => x > 0));
  }));

  test(`${name}: duel-rules-9 keeps its 20 s`, async () => {
    const w = await open('duel-rules-9'), log = rushLog(w.duel);
    assert.equal(verifyFightReplay(w.duel, log, { battleId: w.id }).receipt.winner, 'player');
    await assert.rejects(w.settle(log, w.from + 19_999), code('too_fast', (e) => e.retryAfterMs === 1));
    const r = await w.settle(log, w.from + 20_000);
    assert.equal(w.won(r), true); assert.ok(!('duelLessons' in w.user()));
  });

  test(`${name}: a lost, a forfeited and a cancelled duel-rules-10 fight close as before`, () => withFlagsAsync(ON, async () => {
    const lost = await open('duel-rules-10', { holobots: [{ name: 'ACE', level: 3, experience: 0, attributePoints: 0, boostedAttributes: {} }] }), log = idleLog(lost);
    assert.notEqual(verifyFightReplay(lost.duel, log, { battleId: lost.id }).receipt.winner, 'player');
    assert.equal(lost.won(await lost.settle(log, lost.from + 1_000)), false, 'a loss never waits');
    const gone = await open('duel-rules-10'), left = await open('duel-rules-10');
    assert.equal(gone.closedBy(await gone.leave(gone.from + 61_000)), 'forfeit');
    assert.equal(left.closedBy(await left.leave(left.from + 10_000, true)), 'left_before_fight');
    for (const w of [gone, left]) assert.ok(!('duelLessons' in w.user()));
  }));

  test(`${name}: a log that does not replay closes the fight as a loss`, () => withFlagsAsync(ON, async () => {
    const w = await open('duel-rules-10'), log = F.parseInputLog(rushLog(w.duel));
    for (let t = 5; t < log.tickCount; t++) log.sides[0].ticks[t] = { ...log.sides[0].ticks[t], moveX: -127 };
    await assert.rejects(w.settle(F.inputLogToWire(log), w.from + 60_000), code('replay_mismatch'));
    assert.ok(!('duelLessons' in w.user()));
  }));
}

const REST = { rival: require('../lib/lib/rivalLadder.js').RIVAL_COOLDOWN_MS, court: require('../lib/lib/holoZoneRuns.js').HOLOZONE_COOLDOWN_MS };
test('the rest between two rival fights is five minutes', () => assert.equal(REST.rival, 300_000));
for (const [name, rest] of Object.entries(REST)) test(`${name}: after a quick win the whole rest runs from the settle`, () => withFlagsAsync(ON, async () => {
  const w = await HOSTS[name]('duel-rules-10'), log = rushLog(w.duel), at = w.from + played(verifyFightReplay(w.duel, log, { battleId: w.id }).receipt.endTick);
  await w.settle(log, at);
  await assert.rejects(w.again(at + rest - 1), code(w.resting, (e) => e.retryAfterMs === 1));
  assert.equal(id((await w.again(at + rest)).duel), 'duel-rules-10');
}));

test('the lessons: shown fights add their bits, the next issue carries them, the teaching beat stops, nothing is ever taken away', () => withFlagsAsync(ON, async () => {
  const first = await HOSTS.rival('duel-rules-10', { duelLessons: 4 });
  assert.deepEqual([first.duel.cpu.rank.rank, first.duel.lessonBits, first.duel.cpu.lesson], ['rookie', 4, 1]);
  // guard late against every slow strike, counter after it
  const log = guardLate(first.duel), { lessonBits, receipt } = verifyFightReplay(first.duel, log, { battleId: first.id });
  assert.equal(lessonBits & 1, 1, 'guarded late');
  await first.settle(log, first.from + 120_000);
  assert.equal(first.user().duelLessons, 4 | lessonBits); assert.ok(receipt);
  const { holobotVitals: _hurt, ...healed } = first.user();
  first.db.put(`users/${first.uid}`, healed);
  const next = await first.again(T0 + 120_000 + REST.rival);
  assert.deepEqual([next.duel.lessonBits, next.duel.cpu.lesson], [4 | lessonBits, 0]);
  for (const bad of [8, -1, 1.5, '3', null]) assert.equal(R10.duelLessonsOf({ duelLessons: bad }), 0);
  assert.deepEqual(R10.duelLessonUpdates({ duelLessons: 7 }, 3), {}); assert.deepEqual(R10.duelLessonUpdates({}, undefined), {});
}));
/** A player who holds GUARD from four ticks before each HEAVY / SPECIAL lands and otherwise stands: he sees it in a first run of his own. */
function guardLate(duel) {
  const { rules, chase, attrs, tempo } = F.rulesDocFromJson(duel.rules), logged = [];
  let core = null;
  F.runFight(rules, duel.seed, { inputs: { read: (t) => {
    const i = F.idleInput(), v = core?.snapshot(1, 0);
    if (v && v.action === F.Action.Telegraph && (v.move === F.Move.Heavy || v.move === F.Move.Special) && t >= v.contactTick - 4) i.guard = true;
    logged[t] = i; return i;
  } } }, { brain: F.cpuBrainForIssue(tempo, duel.cpu), profile: duel.cpu.profile, skill: duel.cpu.rank }, { chase, attrs, tempo, onTick: (_t, _i, c) => { core = c; } });
  return recordFightLog(duel, { read: (t) => logged[t] ?? F.idleInput() }).wire;
}

const LIVE = { chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true, paceRules: true };
const built = (extra) => buildFightReplayIssue({ battleId: 'rb_x', seed: SEED, tier: 4, mentor: false, player: [combatant('ace')], opponent: [combatant('wolf', 450, 85, 40)], ...LIVE, ...extra });

test('the rows: style x the lesson column of the CPU rank; the CPU rates and the beat go with the rank', () => {
  const rows = (tier, extra) => built({ tier, knockout: true, ...extra }).rules.ko.rows.map((r) => F.KO_ROW_KEYS.map((k) => r[k]));
  const ranks = [[0, 1400, 0, 250, 1, 1350, 712, 840, 1000], [2, 1300, 200, 400, 1, 1550, 760, 945, 1000], [4, 1300, 600, 840, 1, 1480, 997, 1050, 1100],
    [5, 1250, 900, 1000, 1, 1420, 1092, 1155, 1150], [7, 1000, 1000, 1000, 0, 1200, 1140, 1155, 1150], [9, 1000, 1000, 1000, 0, 1150, 1282, 1134, 1200]];
  for (const [tier, chin, take, tank, proof, hp, cpuChin, cpuPower, cpuHp] of ranks)
    assert.deepEqual(rows(tier), [[chin, 1000, take, tank, proof, hp], [cpuChin, cpuPower, 1000, 1000, 0, cpuHp]], `tier ${tier}`);
  assert.deepEqual(rows(9, { mentor: true }), rows(0), 'the mentor fight is a first-rank fight');
  const cpu = (tier, extra) => { const { ko, lesson } = built({ tier, knockout: true, ...extra }).cpu; return [ko.finishBps, ko.guardBps, ko.slipBps, ko.pressBps, lesson, ko.breathTicks, ko.closeBps, ko.habitBps]; };
  assert.deepEqual([0, 2, 4, 5, 7, 9].map((t) => cpu(t)), [[1000, 4500, 300, 0, 1, 36, 10000, 0], [2000, 5500, 800, 3000, 0, 36, 10000, 3000], [2500, 6500, 1500, 4500, 0, 30, 10000, 9000], [3000, 7500, 2200, 6000, 0, 15, 10000, 9500], [8500, 8500, 3000, 7500, 0, 15, 10000, 10000], [9500, 9000, 3800, 8500, 0, 0, 10000, 10000]]);
  assert.equal(cpu(0, { lessonBits: 1 })[4], 0); assert.equal(cpu(0, { lessonBits: 6 })[4], 1);
  // squads: one row per Holobot, the lesson column the same for all of a side; an unknown style is neutral
  assert.deepEqual(R10.rules10Rows([{ side: 0, holobotId: 'kuma' }, { side: 0, holobotId: 'hare' }, { side: 1, holobotId: 'cacheback' }], 'Champion').map((r) => [r.chinPm, r.powerPm, r.hpPm]), [[1560, 1100, 1480], [1105, 950, 1480], [1050, 1000, 1100]]);
  // another player's Holobot: style only, and no beat
  assert.deepEqual(rows(0, { playerOpponent: true }), [[1000, 1000, 1000, 1000, 0, 1000], [950, 1050, 1000, 1000, 0, 1000]]); assert.equal(cpu(0, { playerOpponent: true })[4], 0);
});

test('GUARD does not end one\'s own recovery after a hit; an older issue is as before', () => assert.deepEqual([built({ knockout: true }).rules.tempo.cancelGuard, built({}).rules.tempo.cancelGuard, built({ knockout: true }).rules.tempo.cancelStep], [0, 1, 1]));

test('a LIGHT comes out of a ground dash two ticks later; an older issue is as before', () => assert.deepEqual([built({ knockout: true }).rules.pace.dashCancelTick, built({}).rules.pace.dashCancelTick], [8, 6]));

test('the full SPECIAL winds up as long as any other; an older issue is as before', () => assert.deepEqual([built({ knockout: true }).rules.attrs.finisherTempoCutTicks, built({}).rules.attrs.finisherTempoCutTicks], [0, 6]));

test('the counter window after a PARRY or a SLIP is 24 ticks; an older issue is as before', () => assert.deepEqual([built({ knockout: true }).rules.rules.counterWindowTicks, built({}).rules.rules.counterWindowTicks], [24, 18]));

test('a parried strike leaves its fighter open 16 ticks longer; an older issue is as before', () => assert.deepEqual([built({ knockout: true }).rules.rules.perfectRecoveryExtraTicks, built({}).rules.rules.perfectRecoveryExtraTicks], [16, 9]));

test('health is one unit: no rank stretches it, the scaled rival keeps the training and drops the rank factors, an older issue is untouched', () => {
  for (const tier of [0, 4, 9]) for (const rivalScale of [undefined, {}]) {
    const ten = built({ tier, knockout: true, ...(rivalScale ? { rivalScale } : {}) }), nine = built({ tier, ...(rivalScale ? { rivalScale } : {}) });
    assert.equal(ten.rules.rules.hpScaleLights, 12); assert.equal(nine.rules.rules.perfectGuardTicks, 5);
    if (!rivalScale) assert.deepEqual(ten.rules.fighters, nine.rules.fighters.map((f) => ({ ...f, runMmPerSec: Math.floor(f.runMmPerSec * 1.2) })));
  }
  const attack = (tier) => built({ tier, knockout: true, rivalScale: {} }).rules.fighters[1].attack;
  assert.equal(attack(9), attack(0));
  // without the pace blocks the ask falls back whole
  assert.equal(JSON.stringify(built({ knockout: true, paceRules: false })), JSON.stringify(built({ paceRules: false })));
  assert.equal(JSON.stringify(built({ knockout: true, live: false })), JSON.stringify(built({ live: false })));
});

test('the tempo: faster feet, breath and recoveries, the wind-ups of the slow strikes as before; an older issue is as before', () => {
  const ten = built({ tier: 4, knockout: true }).rules, nine = built({ tier: 4 }).rules, of = (d) => [d.rules.regenOutPmPerSec, d.rules.regenEdgePmPerSec, d.rules.regenExchangePmPerSec, d.rules.regenClosePmPerSec, d.rules.regenDelayTicks,
    d.rules.costLightPm, d.rules.costHeavyPm, d.rules.recoveryLightTicks, d.rules.recoveryHeavyTicks, d.rules.blockedRecoveryMinTicks, d.rules.knockbackMm, d.pace.launchTicks, d.pace.knockdownTicks, d.pace.getupTicks, d.phase.meterTarget, d.phase.fieldStallTicks];
  assert.deepEqual(of(ten), [300, 220, 110, 90, 6, 75, 170, 7, 11, 15, 1500, 16, 12, 8, 4, 100000]);
  assert.deepEqual(of(nine), [200, 80, 15, 10, 12, 80, 180, 8, 14, 18, 1000, 20, 18, 10, 12, 240]);
  for (const d of [ten, nine]) assert.deepEqual([d.rules.telegraphTicks, d.tempo.lightTelegraphTicks], [15, 6]);
});

test('the drive: the CPU\'s own style, pushed by rank; an older issue carries the style as it is', () => {
  const p = (tier, knockout) => { const { aggressionPmPerSec: a, chainMeanMilli: c, heavyRatioPm: h, engageMinStaminaPm: e, breakAtStaminaPm: b, burstInPm: i, guardRatePm: g } = built({ tier, ...(knockout ? { knockout } : {}) }).cpu.profile; return [a, c, h, e, b, i, g]; };
  assert.deepEqual(p(0), [700, 3500, 250, 650, 300, 600, 450]); assert.deepEqual(p(9), p(0));
  assert.deepEqual([0, 4, 7, 9].map((t) => p(t, true)), [[770, 3500, 250, 390, 250, 900, 382], [1000, 3850, 375, 390, 250, 900, 382], [1000, 4550, 175, 390, 250, 900, 382], [812, 4550, 87, 390, 250, 900, 382]]);
});

test('nobody fights in place: he goes round the player as fast as he can and both side-step faster; an older issue walks as before', () => {
  const of = (i) => [i.rules.pace.strafeFloorPm, i.rules.pace.backFloorPm, i.cpu.profile.circleBiasPm], style = F.issuedProfile(F.brainProfile('wolf')).circleBiasPm;
  assert.ok(style < 1000); for (const tier of [0, 4, 7, 9]) { assert.deepEqual(of(built({ tier, knockout: true, opponent: [combatant('wolf')] })), [800, 450, 1000]); assert.deepEqual(of(built({ tier, opponent: [combatant('wolf')] })), [550, 450, style]); }
});

test('FIELD and DUEL change with the strikes that land, about three times in a fight and never by the clock', () => {
  let fights = 0, shifts = 0;
  for (let k = 0; k < 24; k++) {
    const issue = built({ tier: [2, 4, 5, 7][k % 4], knockout: true, seed: (k + 1).toString(16).padStart(2, '0').repeat(32) }), d = F.rulesDocFromJson(issue.rules), brain = () => new F.KoCoreBrain(F.koCpuFromIssue(issue.cpu));
    const { core } = F.runFight(d.rules, issue.seed, { brain: brain(), profile: F.issuedProfile(F.brainProfile('ace')), skill: F.issuedSkill('Rare') }, { brain: brain(), profile: issue.cpu.profile, skill: issue.cpu.rank }, { recordEvents: true, chase: d.chase, attrs: d.attrs, tempo: d.tempo });
    fights++;
    for (const e of core.events) if (e.kind === F.EventKind.PhaseShift) {
      shifts++; assert.ok(e.value < 2, 'by the clock');
      assert.ok(core.events.some((c) => c.kind === F.EventKind.Contact && c.tick === e.tick && ['Hit', 'GuardBreak'].includes(F.OUTCOME_NAMES[c.outcome])), 'on the tick of a strike that lands');
    }
  }
  assert.ok(shifts / fights > 2 && shifts / fights < 7, String(shifts / fights));
});

test('expedition: the duel-rules-10 ask gets exactly the duel-rules-9 issue, whatever the switch says, and that fight settles', () => withFlagsAsync({ ...ON, HOLOCITY_FIGHT_CHASE: '1', HOLOCITY_FIGHT_ATTRS: '1', HOLOCITY_ZONE_REALTIME: '1', HOLOCITY_FIGHT_REPLAY: '1', [Z.ZONE_REALTIME_FLAG]: '1' }, async () => {
  const run = async (rules) => {
    const db = fakeDb({ now: ZT }), uid = 'zone'; db.put(`users/${uid}`, { ...zonePilot({ holobots: ['ACE', 'KUMA', 'SHADOW'].map((name) => ({ name, level: 30, boostedAttributes: { attack: 600, defense: 600, health: 600, speed: 300 } })) }) });
    let n = 0; const call = (c, t) => transactExpedition(db, uid, { schemaVersion: 'zone-run-6', requestId: `q${++n}`, ...c }, t, { config: CONFIG, newId: () => 'run_10', seed: () => 1 });
    await call({ operation: 'issue', repairKits: 2, carryExtractionCharge: true, duelInputs: 'duel-inputs-2' }, ZT);
    await call({ operation: 'move', runId: 'run_10', sectorId: 'gate1' }, ZT + 100);
    const at = db.read(`holoZoneRuns/${uid}/expeditions/run_10`).layout.sectors.find((x) => x.band === 1 && !x.safe && x.cache).id;
    await call({ operation: 'move', runId: 'run_10', sectorId: at }, ZT + 200);
    const e = await call({ operation: 'engage', runId: 'run_10', duelInputs: 'duel-inputs-2', fightRules: rules }, ZT + 300);
    const issue = db.read(`holoZoneRuns/${uid}/expeditions/run_10`).pendingFight.issue; assert.ok(e);
    return { db, uid, call, issue };
  };
  const w = await run('duel-rules-10'); assert.equal(id(w.issue), 'duel-rules-9'); assert.ok(!('ko' in w.issue.rules));
  assert.deepEqual(w.issue, (await run('duel-rules-9')).issue); assert.deepEqual(w.issue, (await withFlagsAsync(OFF, () => run('duel-rules-10'))).issue);
  const fightId = w.issue.rulesId.split(':')[1], log = rushLog(w.issue), v = verifyFightReplay(w.issue, log, { battleId: fightId });
  await w.call({ operation: 'fight_settle', runId: 'run_10', fightId, inputLog: log }, ZT + 300 + Math.ceil((v.receipt.endTick * 1000) / 30) + 20_000);
  const e = w.db.read(`holoZoneRuns/${w.uid}/expeditions/run_10`); assert.deepEqual([e.pendingFight, e.lastFight.fightId], [null, fightId]);
}));

test('daily PvP: another player\'s Holobot fights with neutral lesson columns and no teaching beat', () => withFlagsAsync(ON, async () => {
  const { db, uid } = account(), bind = async (_tx, r) => { r.battle.source = 'pvp_async'; };
  const i = await transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'issue', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' }, T0, () => 0.4, { fightReplay: true, issueLegacy: false, ...FIGHT, pvp: { bind } });
  assert.equal(id(i.duel), 'duel-rules-10'); assert.equal(i.duel.cpu.lesson, 0);
  for (const r of i.duel.rules.ko.rows) assert.deepEqual([r.takePm, r.tankLossPm, r.flashProof, r.hpPm], [1000, 1000, 0, 1000]);
}));

test('squads: EXP goes to those who stood in the ring; older rules versions count as before', () => withFlagsAsync(ON, async () => {
  const bots = ['ACE', 'KUMA', 'HARE'].map((name) => ({ name, level: 21, experience: 0, attributePoints: 0, boostedAttributes: { attack: 2000, defense: 2000, health: 2000, speed: 2000 } }));
  const squad = { holobots: bots, travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace', 'kuma', 'hare'] } };
  const run = async (rules, deploys) => {
    const w = await HOSTS.rival(rules, squad), log = recordFightLog(w.duel, { read: (t) => ({ ...F.idleInput(), moveX: 127, press: t % 8 === 1 ? F.Press.Light : F.Press.None, deploy: deploys[t] ?? 255 }) }).wire;
    const { receipt, fieldedHolobotIds } = verifyFightReplay(w.duel, log, { battleId: w.id }); assert.equal(receipt.winner, 'player');
    const r = await w.settle(log, w.from + 120_000), exp = Object.fromEntries(r.progression.map((x) => [x.holobotId, x.expGained]));
    assert.deepEqual(Object.keys(exp), fieldedHolobotIds); assert.deepEqual(receipt.playerFinal.filter((f) => f.fielded).map((f) => f.holobotId), fieldedHolobotIds);
    assert.deepEqual(w.user().holobots.filter((h) => h.experience > 0 || h.level > 21).map((h) => h.name.toLowerCase()), fieldedHolobotIds);
    return exp;
  };
  const alone = await run('duel-rules-10', {}), chosen = await run('duel-rules-10', { 0: 1 }), later = await run('duel-rules-10', { 1: 1 }), nine = await run('duel-rules-9', { 0: 1 });
  assert.deepEqual([alone, chosen, later, nine].map((x) => Object.keys(x)), [['ace'], ['kuma'], ['ace', 'kuma'], ['ace', 'kuma']]);
  assert.ok(chosen.kuma > 0); assert.equal(later.ace, later.kuma, 'each gets the same, as before');
}));

test('rival: a stored win carries the time between issue and settle in which no fight ran; it refuses nothing, a loss has none', () => withFlagsAsync(ON, async () => {
  const w = await HOSTS.rival('duel-rules-10'), log = rushLog(w.duel), { receipt } = verifyFightReplay(w.duel, log, { battleId: w.id });
  const r = await w.settle(log, w.from + 3_600_000), stored = w.db.read(`rivalBattles/${w.uid}/battles/${w.id}`);
  assert.equal(r.didWin, true); assert.equal(stored.fightIdleMs, 3_600_000 - Math.round((receipt.tickCount * 1000) / 30)); assert.ok(!('fightIdleMs' in r));
  const lost = await HOSTS.rival('duel-rules-10', { holobots: [{ name: 'ACE', level: 3, experience: 0, attributePoints: 0, boostedAttributes: {} }] });
  await lost.settle(idleLog(lost), lost.from + 60_000); assert.ok(!('fightIdleMs' in lost.db.read(`rivalBattles/${lost.uid}/battles/${lost.id}`)));
  const nine = await HOSTS.rival('duel-rules-9'); await nine.settle(rushLog(nine.duel), nine.from + 60_000); assert.ok(!('fightIdleMs' in nine.db.read(`rivalBattles/${nine.uid}/battles/${nine.id}`)));
}));
