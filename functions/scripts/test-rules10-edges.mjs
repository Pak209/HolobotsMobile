// The edges of duel-rules-10, one fight each (scripts/lib/rules10-edges.mjs): what must happen, by hand. Their digests are vectors
// (fixtures/duel-rules-10/w*.json), replayed with the others in test-rules10-vectors.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFightReplayIssue, combatant, F } from './lib/fight-replay-helpers.mjs';
import { EDGES, edgeVector } from './lib/rules10-edges.mjs';
import { replayVector, vectorRules } from './lib/rules10-vectors.mjs';

const { EventKind: K, Outcome: O } = F;
const play = (name, change = () => {}) => {
  const v = edgeVector(EDGES.find((e) => e.name.startsWith(name + '-'))); change(v);
  const { result, out } = replayVector(v), of = (kind, side) => result.events.filter((e) => e.kind === kind && (side === undefined || e.side === side));
  const hits = (side) => of(K.Contact, side).map((e) => [e.tick, F.OUTCOME_NAMES[e.outcome]]);
  return { v, out, result, of, hits, core: result.core };
};

test('w01: GUARD tapped in one\'s own recovery does not end it', () => {
  const f = play('w01'); assert.deepEqual(f.hits(0), [[6, 'Hit'], [20, 'Blocked']]); assert.equal(f.of(K.Rocked).length, 0);
  // control: the number decides
  const old = play('w01', (v) => { v.rulesDoc9.tempo.cancelGuard = 1; const [jab, ...rest] = v.inputs[0]; v.inputs[0] = [jab, ...rest, ...rest]; });
  assert.notDeepEqual(old.hits(0).slice(0, 2), f.hits(0));
});
test('w02: a late dodge out of reach slips; from a strike that never reached it does not', () => {
  const f = play('w02'); assert.deepEqual([f.hits(0), f.of(K.Slip).map((e) => [e.tick, e.side])], [[[15, 'Evaded']], [[15, 1]]]);
  const far = play('w02b'); assert.deepEqual([far.hits(0), far.of(K.Slip).length], [[[15, 'Evaded']], 0]);
});
test('w02: out of reach, a slip ends ROCKED and opens the counter window', () => {
  const v = edgeVector(EDGES.find((e) => e.name.startsWith('w02-'))), { rules, chase, attrs, tempo } = vectorRules(v), core = new F.FightCore(rules, v.seed, chase, attrs, tempo), idle = F.idleInput;
  core.step({ ...idle(), press: F.Press.Heavy }, idle());
  core.F[1].rockedUntil = 60; core.F[1].rockStart = 0; core.F[1].sta = 200;
  for (let t = 1; t <= 15; t++) core.step(idle(), { ...idle(), press: t === 10 ? F.Press.Step : F.Press.None });
  assert.equal(core.F[1].rockedUntil, 0); assert.equal(core.F[1].counterWindowUntil, 16 + rules.counterWindowTicks); assert.equal(core.F[1].sta, core.F[1].staMax);
});
test('w03: a guard that breaks while rocked: damage and stagger, no knockout', () => {
  const f = play('w03'); assert.deepEqual(f.hits(0), [[6, 'Hit'], [30, 'GuardBreak']]); assert.equal(f.of(K.Rocked)[0].tick, 6);
  assert.equal(f.of(K.KoBlow).length, 0); assert.ok(f.core.F[1].hp > 0 && f.core.F[1].hp < f.core.F[1].maxHp);
});
test('w04: drumming GUARD in a stun gives a block; the finger that came once and stayed gives the PARRY', () => {
  assert.deepEqual(play('w04').hits(0), [[6, 'Hit'], [21, 'Blocked']]);
  assert.deepEqual(play('w04', (v) => { v.inputs[1] = [[16, ...v.inputs[1][0].slice(1)], v.inputs[1].at(-1)]; }).hits(0), [[6, 'Hit'], [21, 'Perfect']]);
});
test('w05: a hurt entry keeps its share', () => {
  const f = play('w05'), v = f.v, { rules, chase, attrs, tempo } = vectorRules(v), [me, other] = new F.FightCore(rules, v.seed, chase, attrs, tempo).F;
  assert.equal(me.maxHp, Math.floor(other.maxHp * 1.35)); assert.ok(Math.abs(me.hp / me.maxHp - rules.fighters[0].hp / rules.fighters[0].maxHp) < 0.005); assert.notEqual(rules.fighters[0].maxHp % 3, 0);
  assert.deepEqual([f.hits(0), f.hits(1)], [[[6, 'Hit']], [[6, 'Hit']]]);
});
test('w06: both rocked in one tick: both HEAVY refused, both end together', () => {
  const f = play('w06'); assert.deepEqual(f.of(K.Rocked).map((e) => [e.tick, e.side]).sort(), [[6, 0], [6, 1]]);
  assert.deepEqual(f.of(K.Denied).map((e) => [e.tick, e.value]), [[9, F.Deny.Rocked], [9, F.Deny.Rocked]]);
  const ends = f.of(K.RockEnd); assert.equal(ends.length, 2); assert.equal(ends[0].tick, ends[1].tick);
});
test('w07: both out in one tick is a draw', () => { const { out } = play('w07'); assert.deepEqual([out.endTick, out.winner, out.koBy], [6, 2, 'damage']); });
test('w08: a swap on the contact tick meets the shield, one tick later it is refused', () => {
  const a = play('w08a'); assert.deepEqual([a.hits(0), a.of(K.Swap).map((e) => e.tick)], [[[6, 'Shielded']], [6]]);
  const b = play('w08b'); assert.deepEqual([b.of(K.Rocked)[0].tick, b.of(K.Swap).length, b.of(K.Denied).map((e) => [e.tick, e.value])], [6, 0, [[7, F.Deny.RockedSwap]]]);
});
test('w09: the guard down for 14 ticks blocks, for 15 it parries', () => { assert.deepEqual(play('w09a').hits(0), [[18, 'Blocked']]); assert.deepEqual(play('w09b').hits(0), [[18, 'Perfect']]); });
test('w10: an empty log ends by time', () => { const { out } = play('w10'); assert.deepEqual([out.endTick, out.winner, out.reason, out.events.rocked], [5399, 2, 'timeout', 0]); });
test('w11: HEAVY inside CLOSE at a rocked rival is the finish; at any other it stays the shove', () => {
  const f = play('w11'); assert.deepEqual([f.hits(0), f.of(K.Shove).length, f.out.koBy, f.out.endTick], [[[6, 'Hit'], [30, 'Hit']], 0, 'finish', 30]);
  assert.equal(play('w11', (v) => { v.ko.chinPm = 9000; }).of(K.Shove).length, 1);
});
test('w12: DASH without a direction at a staggered rival is the forward dash, in every pairing', () => {
  const f = play('w12'); assert.deepEqual([f.hits(0)[0], f.of(K.Rocked).length], [[6, 'Hit'], 0]);
  assert.ok(f.hits(0).slice(1).every(([, o]) => o !== 'Hit'), JSON.stringify(f.hits(0))); assert.equal(f.of(K.Homing).filter((e) => e.tick < 19).length, 0);
  assert.deepEqual(f.of(K.Dash).map((e) => e.tick)[0], 7, 'it dashes forward at once');
  for (const a of F.KIT_IDS) for (const b of F.KIT_IDS) {
    const g = play('w12', (v) => { const kit = (id, old) => { const { id: _i, side: _s, maxHp: _m, hp: _h, attack: _a, defense: _d, startXMm: _x, ...rest } = F.kitFighter(id); return { ...old, ...rest }; };
      v.rulesDoc9.fighters = v.rulesDoc9.fighters.map((f, i) => ({ ...kit(i ? b : a, f), startXMm: f.startXMm, startStaminaPm: 1000 })); });
    assert.equal(g.hits(0).filter(([t, o]) => t < 40 && o === 'Hit').length, 1, `${a} against ${b}: ${JSON.stringify(g.hits(0))}`);
  }
  // the homing dash itself stays: at a rival who is free it starts as before
  const free = play('w12', (v) => { v.inputs[0] = [[1, 0, 0, 0, F.Press.Dash, 0, 0, 0, 255, 255]]; v.rulesDoc9.fighters[1].startXMm = 3000; });
  assert.deepEqual(free.of(K.Homing).map((e) => e.tick), [0]);
});
test('w13: a LIGHT that counts as a hard hit: pushed and broken as by one, free after twelve ticks', () => {
  const f = play('w13'); assert.equal(f.of(K.HardHit, 1).length, 1); assert.deepEqual(f.of(K.GuardRaise, 1).map((e) => e.tick), [19]);
  // a HEAVY keeps its long stun
  const h = play('w13', (v) => { v.ko.chinPm = 9000; v.inputs[0][0][4] = F.Press.Heavy; v.inputs[1][0][0] = 16; }); assert.deepEqual(h.of(K.GuardRaise, 1).map((e) => e.tick), [15 + 1 + 24]);
});
test('no control of the thumbs goes dead at a staggered rival: every press starts, is kept for the next free tick or is refused out loud', () => {
  const v = edgeVector({ name: 'x', about: '', set: { gap: 1400 }, sides: [[], []] }), d = vectorRules(v), idle = F.idleInput;
  const presses = [['LIGHT', { press: F.Press.Light }], ['HEAVY', { press: F.Press.Heavy }], ['SPECIAL', { press: F.Press.Special, specialTier: 1 }], ['GUARD', { guard: true }],
    ...[[127, 0], [-127, 0], [0, 127], [0, -127]].flatMap(([stepX, stepZ]) => [['dodge', { press: F.Press.Step, stepX, stepZ }], ['dash', { press: F.Press.Dash, stepX, stepZ }]]), ['dash, no direction', { press: F.Press.Dash }]];
  for (const tired of [false, true]) for (const [name, press] of presses) {
    const c = new F.FightCore(d.rules, v.seed, d.chase, d.attrs, d.tempo);
    c.F[1].action = F.Action.Stun; c.F[1].actionUntil = 20; if (tired) { c.F[0].sta = 40; c.F[0].winded = true; }
    c.step({ ...idle(), ...press }, idle());
    const heard = c.events.filter((e) => e.side === 0 && [K.Telegraph, K.GuardRaise, K.Step, K.Dash, K.Homing, K.Shove, K.Buffered, K.Denied].includes(e.kind));
    assert.equal(heard.length, 1, `${name}${tired ? ', winded' : ''}: ${JSON.stringify(heard)}`);
    if (name === 'dash') assert.equal(heard[0].kind, K.Dash);
  }
});

// Signature moves (no vector has them): ACE with an ARMOR move, WOLF with DOUBLE
const sigCore = (moves) => { const v = edgeVector(EDGES[0]), d = vectorRules(v); d.tempo.ko.chinPm = 1; return new F.FightCore({ ...d.rules, fighters: d.rules.fighters.map((f) => ({ ...f, startSync: 60 })) }, v.seed, d.chase, d.attrs, { ...d.tempo, sig: { moves } }); };
const MOVE = { trait: F.SigTrait.Armor, telegraphTicks: 20, reachMm: 4000, lungeMm: 0, damagePm: 700, costPm: 200, recoveryTicks: 20, traitValue: 2, traitTicks: 0 };
test('ARMOR: a hit that rocks breaks the armoured wind-up: a rocked Holobot does not strike', () => {
  const c = sigCore([null, MOVE]), idle = F.idleInput;
  c.step({ ...idle(), press: F.Press.Light }, { ...idle(), press: F.Press.Special, specialTier: 1 });
  for (let t = 1; t <= 30; t++) c.step(idle(), idle());
  assert.equal(c.events.filter((e) => e.kind === K.Rocked && e.side === 1).length, 1); assert.equal(c.events.filter((e) => e.kind === K.Contact && e.side === 1).length, 0);
});
test('DOUBLE: the second hit is blocked by a guard still rising, like every strike', () => {
  const c = sigCore([{ ...MOVE, trait: F.SigTrait.Double, traitValue: 500, traitTicks: 6 }, null]), idle = F.idleInput;
  c.ko.chinPm = 10000;
  c.step({ ...idle(), press: F.Press.Special, specialTier: 1 }, { ...idle() });
  while (!c.events.some((e) => e.kind === K.Contact)) c.step(idle(), idle());
  // the hand of the test puts him out of the stun: only the guard's state on the second contact is of interest
  const second = c.F[0].sigSecondAt; assert.ok(second > c.tick);
  while (c.tick < second - 2) c.step(idle(), idle());
  c.F[1].action = F.Action.Idle; c.F[1].actionUntil = c.tick;
  c.step(idle(), { ...idle(), guard: true }); assert.equal(c.F[1].guard, F.Guard.Raising);
  c.step(idle(), { ...idle(), guard: true });
  assert.deepEqual(c.events.filter((e) => e.kind === K.Contact).map((e) => F.OUTCOME_NAMES[e.outcome]), ['Hit', 'Blocked']);
});

test('the teaching beat waits while the pilot is rocked: the lesson is no knockout', () => {
  const v = edgeVector({ name: 'x', about: '', set: { gap: 3000 }, sides: [[], []] }), { rules, chase, attrs, tempo } = vectorRules(v);
  const thrown = (rocked) => {
    const core = new F.FightCore(rules, v.seed, chase, attrs, tempo), brain = new F.KoCoreBrain({ ko: { finishBps: 0, guardBps: 0, slipBps: 0, pressBps: 0, breathTicks: 0, closeBps: 0, habitBps: 0 }, lesson: 1 }), view = new F.FightView(core, 1);
    brain.begin(1, F.issuedProfile(F.brainProfile('wolf')), F.issuedSkill('Rookie'));
    core.tick = 200;
    if (rocked) { core.F[0].rockedUntil = 260; core.F[0].rockStart = 200; }
    core.step(F.idleInput(), F.idleInput());   // the view the brain sees
    return brain.decide(view, core.rng[1]).press === F.Press.Heavy;
  };
  assert.deepEqual([thrown(false), thrown(true)], [true, false]);
});

test('the breath: at a rocked pilot the CPU starts no HEAVY and no SPECIAL before breathTicks; then it goes, and without a breath at once', () => {
  const v = edgeVector({ name: 'x', about: '', set: { gap: 1600 }, sides: [[], []] }), { rules, chase, attrs, tempo } = vectorRules(v);
  const first = (breathTicks, sync) => {
    const core = new F.FightCore(rules, v.seed, chase, attrs, tempo), brain = new F.KoCoreBrain({ ko: { finishBps: 10000, guardBps: 0, slipBps: 0, pressBps: 0, breathTicks, closeBps: 0, habitBps: 0 }, lesson: 0 }), view = new F.FightView(core, 1);
    brain.begin(1, F.issuedProfile(F.brainProfile('wolf')), F.issuedSkill('Champion'));
    core.F[1].sync = sync; core.F[0].rockStart = 0; core.F[0].rockedUntil = 67;
    for (let t = 1; t < 67; t++) { core.step(F.idleInput(), brain.decide(view, core.rng[1])); if (core.F[1].action === F.Action.Telegraph) return [core.F[1].atkStart, F.MOVE_NAMES?.[core.F[1].atkMove] ?? core.F[1].atkMove]; }
    return null;
  };
  for (const sync of [0, rules.specialFullSync]) {
    assert.equal(first(36, sync)[0], 36); assert.equal(first(30, sync)[0], 30); const at = first(0, sync); assert.ok(at[0] < 25, String(at)); assert.equal(at[1], first(36, sync)[1]);
  }
});

test('on its way in the CPU dashes; not when closeBps is 0 and not without breath', () => {
  const dashes = (closeBps, sta1) => {
    const v = edgeVector({ name: 'x', about: '', set: { gap: 6000, sta1 }, sides: [[], []] }), { rules, chase, attrs, tempo } = vectorRules(v);
    const core = new F.FightCore(rules, v.seed, chase, attrs, tempo), brain = new F.KoCoreBrain({ ko: { finishBps: 0, guardBps: 0, slipBps: 0, pressBps: 0, breathTicks: 0, closeBps, habitBps: 0 }, lesson: 0 }), view = new F.FightView(core, 1);
    brain.begin(1, F.issuedProfile(F.brainProfile('kuma')), F.issuedSkill('Champion')); let toward = 0;
    for (let t = 0; t < 12; t++) { const i = brain.decide(view, core.rng[1]); if (i.press === F.Press.Dash && i.stepX < 0) toward++; core.step(F.idleInput(), i); }
    return toward;
  };
  const n = [dashes(10000, 1000), dashes(0, 1000), dashes(10000, 250)]; assert.ok(n[0] > 0 && n[1] === 0 && n[2] === 0, JSON.stringify(n));
});

/** What the CPU sees of a rival who plays `moves` = [kind, ticks until the next one]; returns what it expects after each. */
const reads = (moves) => {
  const r = new F.HabitReader(), A = F.Action, out = []; let t = 100, x = 0;
  for (const [kind, wait] of moves) {
    for (let k = 0; k < wait; k++) {
      const strike = kind === 'L' || kind === 'H', busy = strike ? 6 : 10, on = k < busy;
      const view = { tick: t + k, xMm: x + (kind === 'D' ? 100 : kind === 'R' ? -100 : 0) * Math.min(k, busy), zMm: 0, action: !on ? A.Idle : strike ? A.Telegraph : A.Step, loco: F.Loco.Dash, move: kind === 'H' ? F.Move.Heavy : F.Move.Light,
        telegraphStartTick: strike && on ? t : -1, contactTick: strike && on ? t + (kind === 'H' ? 15 : 6) : -1, actionUntilTick: t + busy, paceStart: t };
      if (r.see(view, 3000, 0)) { const n = r.next(); out.push(n && [n.times, n.contact - t]); }
    }
    t += wait;
  }
  return out;
};
test('habits: the same string is expected with its own rhythm, the oftener the surer; a change halves it, time takes it away', () => {
  const DL = [['D', 11], ['L', 30]], n = (...x) => x.flat();
  assert.deepEqual(reads(n(DL, DL, DL, DL)).filter((_, i) => i % 2 === 0), [null, [1, 17], [2, 17], [3, 17]], 'dash, then the jab lands 17 ticks after its start');
  assert.deepEqual(reads(n(DL, DL, DL, [['D', 11], ['H', 40]], DL)).at(-2), [1, 17], 'one other strike out of the same dash: no longer sure');
  assert.equal(reads(n(DL, DL, [['D', 1000]], [['D', 11]])).at(-1), null, 'forgotten');
  assert.deepEqual(reads(n(DL, DL, DL)).at(-1), [2, 47], 'and one move further: after the jab he dashes in and jabs again');
  // in, jab, in, back: after two dashes in a row only the way back tells them apart
  const F4 = [['D', 11], ['L', 12], ['D', 11], ['R', 12]]; assert.deepEqual(reads(n(F4, F4, F4)).at(-5), [1, 17]);
});
test('habits: dash and jab without end wins against a CPU that reads nothing and loses against one that does', () => {
  const run = (habitBps, order) => {
    let won = 0;
    for (let k = 0; k < 20; k++) {
      const issue = buildFightReplayIssue({ battleId: 'x', seed: (k + 9).toString(16).padStart(2, '0').repeat(32), tier: 4, mentor: false, chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true, paceRules: true, knockout: true, player: [combatant('ace')], opponent: [combatant(['ken', 'wolf', 'ace', 'tora'][k % 4])] });
      const d = F.rulesDocFromJson(issue.rules); let core = null, i = 0, from = -1;
      const read = (t) => { const o = F.idleInput(); if (!core) return o; const a = core.F[0], b = core.F[1], ux = Math.sign(b.x - a.x) || 1, near = Math.abs(b.x - a.x) + Math.abs(b.z - a.z) < 2600;
        const move = order[i % order.length]; if (!near && move === 'D') { o.moveX = 127 * ux; return o; }
        if (move === 'D') { o.press = F.Press.Dash; o.stepX = 127 * ux; if (a.action === F.Action.Step) { i++; from = t; } }
        else if (move === 'L' || move === 'H') { o.press = move === 'L' ? F.Press.Light : F.Press.Heavy; if (a.action === F.Action.Telegraph && a.atkStart > from) { i++; from = t; } }
        return o; };
      const { winner } = F.runFight(d.rules, issue.seed, { inputs: { read } }, { brain: new F.KoCoreBrain({ ko: { ...issue.cpu.ko, habitBps }, lesson: 0 }), profile: issue.cpu.profile, skill: issue.cpu.rank }, { recordEvents: false, chase: d.chase, attrs: d.attrs, tempo: d.tempo, onTick: (_t, _i, c) => { core = c; } });
      if (winner === 0) won++;
    }
    return won;
  };
  const same = ['D', 'L'], blind = run(0, same), reading = run(10000, same);
  assert.ok(blind >= 14 && reading <= 8, `${reading} ${blind}`);
});

test('the breath in whole fights: no slow strike starts inside it, whatever part of the CPU wants it; the finish still comes', () => {
  let rocks = 0, finishes = 0, early = 0;
  const watch = (breathTicks) => {
    let bad = 0, rocked = 0, out = 0;
    for (let k = 0; k < 40; k++) {
      const issue = buildFightReplayIssue({ battleId: 'x', seed: k.toString(16).padStart(2, '0').repeat(32), tier: 5, mentor: false, chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true, paceRules: true, knockout: true, player: [combatant('ace')], opponent: [combatant('shadow')] });
      const d = F.rulesDocFromJson(issue.rules); let seen = -1;
      const res = F.runFight(d.rules, issue.seed, { inputs: { read: () => F.idleInput() } }, { brain: new F.KoCoreBrain({ ko: { ...issue.cpu.ko, breathTicks }, lesson: 0 }), profile: issue.cpu.profile, skill: issue.cpu.rank },
        { recordEvents: false, chase: d.chase, attrs: d.attrs, tempo: d.tempo, onTick: (t, _i, c) => {
          const me = c.F[0], cpu = c.F[1];
          if (me.rockStart >= 0 && me.rockStart !== seen) { seen = me.rockStart; rocked++; }
          if (cpu.action === F.Action.Telegraph && cpu.atkStart === t && [F.Move.Heavy, F.Move.Special].includes(cpu.atkMove) && me.rockedUntil > t && t < me.rockStart + 30) bad++;
        } });
      if (res.core.koBy === 2) out++;
    }
    return [bad, rocked, out];
  };
  const [bad, seen, out] = watch(30); early = watch(0)[0]; rocks = seen; finishes = out;
  assert.equal(bad, 0); assert.ok(rocks > 20 && finishes > 5 && early > 5, JSON.stringify({ rocks, finishes, early }));
});

// ---- getting up, the broken guard, the dive, the homing dash in reach
test('the edge fights play with the numbers of a real issue', () => {
  const issue = buildFightReplayIssue({ battleId: 'x', seed: '00'.repeat(32), tier: 7, mentor: false, chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true, paceRules: true, knockout: true, player: [combatant('ace')], opponent: [combatant('wolf')] });
  const v = edgeVector(EDGES[0]), doc = { ...v.rulesDoc9, rules: { ...v.rulesDoc9.rules, ...v.issue10 } };
  for (const k of ['rules', 'chase', 'attrs', 'tempo', 'guard', 'stamina', 'pace', 'phase', 'jump']) assert.deepEqual(doc[k], issue.rules[k], k);
  assert.deepEqual([doc.pace.dashCancelTick, doc.attrs.finisherTempoCutTicks, doc.rules.counterWindowTicks, doc.tempo.cancelGuard, doc.phase.meterTarget, doc.rules.telegraphTicks], [8, 0, 24, 0, 4, 15]);
});
/** Two ACEs `gap` apart: `before` sets the core, `me` / `he` give a side's input at a tick (up to `end`). */
const duel = (gap, end, before, me, he = () => ({})) => {
  const v = edgeVector({ name: 'x', about: '', set: { gap }, sides: [[], []] }), d = vectorRules(v), c = new F.FightCore(d.rules, v.seed, d.chase, d.attrs, d.tempo);
  before(c);
  while (!c.ended && c.tick < end) { const t = c.tick + 1; c.step({ ...F.idleInput(), ...me(t) }, { ...F.idleInput(), ...he(t) }); }
  return { c, hits: c.events.filter((e) => e.kind === K.Contact && e.side === 0).map((e) => [e.tick, F.OUTCOME_NAMES[e.outcome]]) };
};
const { Light, Heavy, Dash, Jump, Step } = F.Press, at = (o) => (t) => o[t] ?? {};
test('a guard that broke while rocked, then dash and HEAVY: he is free in time, a guard blocks it, a dodge slips it', () => {
  const run = (he) => duel(1400, 60, (c) => { c.ko.chinPm = 1; c.F[1].sta = 90; }, at({ 0: { press: Light }, 15: { press: Heavy }, 31: { press: Dash, stepX: 127 }, 39: { press: Heavy } }), (t) => ({ guard: t >= 22 && t < 32, ...he(t) }));
  const slip = run((t) => (t === 50 ? { press: Step } : {}));
  assert.deepEqual(slip.hits, [[6, 'Hit'], [30, 'GuardBreak'], [54, 'Evaded']]); assert.equal(slip.c.events.filter((e) => e.kind === K.Slip).length, 1);
  assert.equal(slip.c.events.filter((e) => e.kind === K.KoBlow).length, 0);
});
test('getting up: nothing lands before he is free; from his first free tick a held guard answers, also after a roll', () => {
  const rise = (press, guard, roll) => duel(1400, 40, (c) => { c.F[1].action = F.Action.Knockdown; c.F[1].actionUntil = 1; }, at({ [press]: { press: Light } }), () => ({ guard, moveZ: roll ? 127 : 0 })).hits[0];
  assert.deepEqual([rise(1, true), rise(2, true), rise(3, true), rise(3, false)], [[7, 'Whiffed'], [8, 'Whiffed'], [9, 'Blocked'], [9, 'Hit']]);
  assert.deepEqual([rise(6, true, true), rise(7, true, true)], [[12, 'Whiffed'], [13, 'Blocked']]);
});
test('a dive at a rocked rival comes down over 15 ticks, at any other over 8; a late guard parries it', () => {
  const dive = (rocked, guard) => duel(3000, 24, (c) => { if (rocked) { c.F[1].rockedUntil = 60; c.F[1].rockStart = 0; } }, at({ 1: { press: Jump }, 6: { press: Heavy } }), (t) => ({ guard: t >= guard }));
  assert.deepEqual([dive(false, 99).hits, dive(true, 99).hits, dive(true, 15).hits], [[[14, 'Hit']], [[21, 'Hit']], [[21, 'Perfect']]]);
  assert.equal(dive(true, 99).c.koBy, F.KoBy.Finish);
});
test('a homing dash from arm\'s length lands after six ticks, like a LIGHT; from afar nothing changes', () => {
  const homing = (gap, guard) => duel(gap, 12, () => {}, at({ 0: { press: Dash } }), (t) => ({ guard: t >= guard })).hits;
  assert.deepEqual([homing(1400, 99), homing(1400, 2), homing(3000, 99)], [[[6, 'Hit']], [[6, 'Blocked']], [[9, 'Hit']]]);
});
test('JUMP while rocked is refused out loud, like every strike', () => {
  const c = duel(1400, 1, (x) => { x.F[1].rockedUntil = 60; x.F[1].rockStart = 0; }, () => ({}), at({ 1: { press: Jump } })).c;
  assert.deepEqual(c.events.filter((e) => e.side === 1).map((e) => [e.kind, e.value]), [[K.Denied, F.Deny.Rocked]]); assert.equal(c.F[1].action, F.Action.Idle);
});
test('w14 to w19: the same edges as whole fights', () => {
  assert.deepEqual(play('w14').hits(0), [[6, 'Hit'], [30, 'GuardBreak'], [54, 'Evaded']]); assert.equal(play('w14').of(K.Slip, 1).length, 1);
  assert.deepEqual([play('w15').of(K.Launch).length, play('w15').hits(0)], [1, [[19, 'Hit'], [52, 'Whiffed']]]);
  assert.deepEqual([play('w16').hits(0), play('w16').out.koBy], [[[6, 'Hit'], [35, 'Hit']], 'finish']);
  assert.deepEqual(play('w17').hits(0), [[6, 'Blocked']]);
  assert.deepEqual([play('w18').of(K.Denied, 1).map((e) => [e.tick, e.value]), play('w18').of(K.Jump).length], [[[19, F.Deny.Rocked]], 0]);
  assert.deepEqual([play('w19').hits(0), play('w19').of(K.Rocked).map((e) => e.tick)], [[[15, 'Hit'], [39, 'Hit']], [39]]);
});

test('w20: no swap out of one\'s own punishable recovery, with a reason of its own; a swap after being hit, and the forced one, stay', () => {
  const f = play('w20'); assert.deepEqual(f.hits(1), [[15, 'Blocked']]);
  assert.deepEqual([f.of(K.Denied, 1).map((e) => [e.tick, e.value]), f.of(K.Swap, 1).map((e) => e.tick)], [[[17, F.Deny.OpenSwap]], [34]]);
  const squad = (before, me, he, end = 60) => { const v = edgeVector({ name: 'x', about: '', set: { gap: 1400, bench1: true }, sides: [[], []] }), d = vectorRules(v), c = new F.FightCore(d.rules, v.seed, d.chase, d.attrs, d.tempo);
    before(c); while (!c.ended && c.tick < end) { const t = c.tick + 1; c.step({ ...F.idleInput(), ...me(t) }, { ...F.idleInput(), ...he(t) }); } return c.events.filter((e) => e.side === 1 && [K.Swap, K.ForcedSwap, K.Denied].includes(e.kind)).map((e) => [e.tick, F.EVENT_NAMES[e.kind], e.value]); };
  // missed, evaded and parried strikes too; after a clean hit of one's own, and in a stun, the swap is free
  assert.deepEqual(squad((c) => { c.F[0].x = -5000; }, () => ({}), at({ 0: { press: Light }, 8: { deploy: 1 } }), 9), [[8, 'Denied', F.Deny.OpenSwap]], 'missed');
  assert.deepEqual(squad(() => {}, (t) => ({ guard: t >= 20 }), at({ 10: { press: Heavy }, 50: { deploy: 1 }, 56: { deploy: 1 } }), 57), [[50, 'Denied', F.Deny.OpenSwap], [56, 'Swap', 1]], 'parried at 25: open until 56');
  assert.deepEqual(squad(() => {}, () => ({}), at({ 0: { press: Light }, 8: { deploy: 1 } }), 9), [[8, 'Swap', 1]], 'after his own clean hit');
  assert.deepEqual(squad(() => {}, at({ 0: { press: Light } }), at({ 8: { deploy: 1 } }), 9), [[8, 'Swap', 1]], 'in a stun');
  // knocked out while open (his missed HEAVY is punished): the next one comes in on the same tick
  const out = squad((c) => { c.F[1].hp = 1; c.F[0].x = -4200; }, at({ 12: { press: Heavy } }), at({ 0: { press: Heavy }, 26: { deploy: 1 } }), 40);
  assert.deepEqual(out, [[26, 'Denied', F.Deny.OpenSwap], [27, 'ForcedSwap', 1]]);
});
test('a rocked one can block, parry or slip the finish, in every pairing', () => {
  const kits = (a, b) => (c) => { for (const [f, id] of [[c.F[0], a], [c.F[1], b]]) { const { id: _i, side: _s, maxHp: _m, hp: _h, attack: _a, defense: _d, startXMm: _x, startZMm: _z, ...kit } = F.kitFighter(id); Object.assign(f.def, kit); } };
  let rocked = 0; const met = { guard: new Set(), parry: new Set(), slip: new Set() };
  for (const a of F.KIT_IDS) for (const b of F.KIT_IDS) for (const answer of ['guard', 'parry', 'slip']) {
    let up = -1;
    const c = duel(3000, 110, (x) => { kits(a, b)(x); x.F[1].hp = x.F[1].maxHp; }, (t) => at({ 0: { press: Heavy }, 16: { press: Dash, stepX: 127 }, 24: { press: Heavy }, 40: { press: Dash, stepX: 127 }, 48: { press: Heavy } })(t),
      (t) => { const o = { guard: t >= 16 && t < 40 }; if (t < 46) return o; if (up < 0) up = t; return answer === 'guard' ? { guard: true } : answer === 'parry' ? { guard: t >= 58 } : t === 59 ? { press: Step, stepZ: 127 } : {}; });
    if (!c.c.events.some((e) => e.kind === K.Rocked && e.tick === 39)) continue;
    rocked++; const third = c.hits.filter(([t]) => t > 39 && t < 80); third.forEach(([, o]) => met[answer].add(o));
    assert.ok(third.every(([, o]) => o !== 'Hit'), `${a} against ${b}, ${answer}: ${JSON.stringify(c.hits)}`); assert.equal(c.c.events.filter((e) => e.kind === K.KoBlow).length, 0);
  }
  assert.ok(rocked > 200, `${rocked} fights`);
  assert.deepEqual([met.guard.has('Blocked'), met.parry.has('Perfect'), met.slip.has('Evaded')], [true, true, true]);
});
