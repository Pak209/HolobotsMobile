// duel-run-lease-1 (owner ruling 1, 2026-12-02): the pure rules of the duel-healing run lease (functions/src/duels/duelRunLease.ts).
// L1 when a run lapses, L2 the HP a non-own close writes (paid bench heals on top of the closer's ledger, capped at max, never a
// throw) and its settlement against Schemas/duel-healing-1.schema.json, L3 the rival close's HP decision behind the
// well-formed gate, L4 what the pre-transaction sweep acts on, L5 the legacy health rows' heal deltas.
// Red on the unfixed tree: the module does not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { ajv2020 } from './lib/ajv2020.mjs';
const require = createRequire(import.meta.url);
const R = require('../lib/duels/duelRunLease.js');
const schema = JSON.parse(readFileSync(new URL('../../Schemas/duel-healing-1.schema.json', import.meta.url)));

const T = Date.UTC(2026, 11, 2, 12), MIN = 60_000;
/** A run exactly as duelHealingHost issue writes it (duelHealingHost.ts), bound to `rivalBattleId`. */
const run = (extra = {}) => ({ schemaVersion: 'duel-healing-1', runId: 'run_1', open: true, squad: ['ace', 'kuma'], fielded: ['ace'],
  vitals: { ace: { currentHealth: 100, maxHealth: 150 }, kuma: { currentHealth: 40, maxHealth: 150 } }, heals: [], switchLockedUntilMs: 0,
  issuedAtMs: T, rivalBattleId: 'rb_b', leaseExpiresAtMs: T + R.DUEL_RUN_LEASE_MS, ...extra });
const heal = (holobotId, before, after) => ({ requestId: 'h_' + holobotId + after, itemId: 'item.repair_kit', holobotId, before, after, usedAtMs: T + MIN });

test('the constants: 6 minutes from issue, the probe value', () => {
  assert.equal(R.DUEL_RUN_LEASE_MS, 360_000);
  assert.equal(R.DUEL_RUN_LEASE_SCHEMA, 'duel-run-lease-1');
  assert.deepEqual([...R.DUEL_RUN_CLOSED_BY], ['battle_closed', 'lapsed', 'superseded']);
});

test('L1 runLapsed: not at issue + 6 min, lapsed 1 ms later; a stored leaseExpiresAtMs wins; a minimal record never lapses', () => {
  const legacy = run({ leaseExpiresAtMs: undefined });   // a run issued before this release: issue + 6 min
  delete legacy.leaseExpiresAtMs;
  assert.equal(R.runLapsed(legacy, T + 6 * MIN), false);
  assert.equal(R.runLapsed(legacy, T + 6 * MIN + 1), true);
  assert.equal(R.leaseEndMs(legacy), T + 6 * MIN);
  assert.equal(R.runLapsed(run({ leaseExpiresAtMs: T + MIN }), T + MIN + 1), true, 'the stored lease end is used');
  assert.equal(R.runLapsed(run({ leaseExpiresAtMs: T + 10 * MIN }), T + 7 * MIN), false);
  // minimal / malformed records keep today's fail-closed refusal: never lapsed, so never closed
  for (const minimal of [{ schemaVersion: 'duel-healing-1', runId: 'held', open: true }, { rivalBattleId: 'rb_b', open: true }, undefined, null, 'x'])
    assert.equal(R.runLapsed(minimal, T + 600 * MIN), false, JSON.stringify(minimal));
  assert.equal(R.runLapsed(run({ open: false }), T + 600 * MIN), false, 'a closed run has nothing to lapse');
});

test('wellFormedRun is the well-formed gate: every field duelHealingHost issue writes, nothing less', () => {
  assert.equal(R.wellFormedRun(run()), true);
  assert.equal(R.wellFormedRun(run({ rivalBattleId: null })), true, 'unbound runs are well-formed');
  const broken = { schemaVersion: 'duel-healing-0', open: false, runId: 7, squad: [], vitals: [], heals: {}, issuedAtMs: 'T' };
  for (const [k, v] of Object.entries(broken)) assert.equal(R.wellFormedRun(run({ [k]: v })), false, `${k}=${JSON.stringify(v)}`);
  assert.equal(R.wellFormedRun(run({ squad: ['a', 'b', 'c', 'd'] })), false, 'squad 1-3');
  assert.equal(R.wellFormedRun(run({ issuedAtMs: Infinity })), false);
  const noHeals = run(); delete noHeals.heals; assert.equal(R.wellFormedRun(noHeals), false);
});

test('L2 healDeltas / closeRunWrites: ledger 80/150 + a 40->115 heal = 155, capped 150; unhealed bots untouched; a max mismatch is skipped', () => {
  const r = run({ heals: [heal('kuma', 40, 115)] });
  assert.deepEqual(R.healDeltas(r), { kuma: 75 });
  assert.deepEqual(R.healDeltas(run({ heals: [heal('kuma', 40, 115), heal('kuma', 0, 37.5), heal('wolf', 0, 50), { holobotId: 'ace', before: 'x', after: 9 }, null, heal('ace', 90, 80)] })),
    { kuma: 112.5 }, 'sums per squad bot; ignores strangers, malformed events and non-heals');
  const profile = { holobotVitals: { ace: { currentHealth: 30, maxHealth: 150, hpUpdatedAt: T }, kuma: { currentHealth: 80, maxHealth: 150, hpUpdatedAt: T }, wolf: { currentHealth: 5, maxHealth: 90, hpUpdatedAt: T } } };
  const out = R.closeRunWrites(r, profile, T, 'lapsed');
  assert.deepEqual(out.holobotVitals.kuma, { currentHealth: 150, maxHealth: 150 }, '80 + 75 = 155, capped at max (a full row carries no stamp)');
  assert.deepEqual(out.holobotVitals.ace, profile.holobotVitals.ace, 'an unhealed bot keeps its stored row (value and stamp)');
  assert.deepEqual(out.holobotVitals.wolf, profile.holobotVitals.wolf, 'a bot outside the run is never touched');
  assert.equal(out.record.open, false); assert.equal(out.record.closedBy, 'lapsed');
  assert.deepEqual(out.record.settlement.vitals, { ace: { currentHealth: 30, maxHealth: 150 }, kuma: { currentHealth: 150, maxHealth: 150 } });
  assert.deepEqual(out.record.settlement.heals, r.heals);
  assert.equal(out.record.settlement.alreadyProcessed, false); assert.equal(out.record.settlement.settledAtMs, T);
  // not capped: stamped now
  const partial = R.closeRunWrites(run({ heals: [heal('kuma', 40, 60)] }), profile, T + 5, 'superseded');
  assert.deepEqual(partial.holobotVitals.kuma, { currentHealth: 100, maxHealth: 150, hpUpdatedAt: T + 5 });
  // no heals: nothing to write (a wild duel's own HP write is never reversed)
  assert.equal(R.closeRunWrites(run(), profile, T, 'superseded').holobotVitals, undefined);
  // a max mismatch or a missing / malformed ledger row is skipped, never thrown
  for (const vitals of [{ kuma: { currentHealth: 80, maxHealth: 160 } }, {}, { kuma: { currentHealth: -1, maxHealth: 150 } }, { kuma: 'broken' }]) {
    const skipped = R.closeRunWrites(r, { holobotVitals: vitals }, T, 'lapsed');
    assert.equal(skipped.holobotVitals, undefined, JSON.stringify(vitals));
    assert.equal(skipped.record.closedBy, 'lapsed', 'the run still closes');
  }
  assert.equal(R.closeRunWrites(r, { holobotVitals: 'broken' }, T, 'lapsed').holobotVitals, undefined, 'an unreadable ledger is never written');
  assert.equal(R.closeRunWrites(r, {}, T, 'lapsed').holobotVitals, undefined, 'no ledger at all');
  // float noise: repairUse's 1e-6 rounding
  const noisy = R.closeRunWrites(run({ vitals: { ace: { currentHealth: 100, maxHealth: 192 }, kuma: { currentHealth: 30, maxHealth: 192 } }, heals: [heal('kuma', 30, 124.8)] }),
    { holobotVitals: { kuma: { currentHealth: 30.1, maxHealth: 192, hpUpdatedAt: T } } }, T, 'lapsed');
  assert.equal(noisy.holobotVitals.kuma.currentHealth, 124.9);
});

test('L2 with a base ledger (R1 in the rival settle): the whole base is committed with the deltas on top', () => {
  const r = run({ heals: [heal('kuma', 40, 115)] });
  const stored = { ace: { currentHealth: 100, maxHealth: 150, hpUpdatedAt: T - MIN }, kuma: { currentHealth: 40, maxHealth: 150, hpUpdatedAt: T - MIN } };
  const base = { ace: { currentHealth: 20, maxHealth: 150 }, kuma: { currentHealth: 40, maxHealth: 150 } };   // the settle's rows (ace fought)
  const out = R.closeRunWrites(r, { holobotVitals: stored }, T, 'battle_closed', base);
  assert.deepEqual(out.holobotVitals, { ace: { currentHealth: 20, maxHealth: 150, hpUpdatedAt: T }, kuma: { currentHealth: 115, maxHealth: 150, hpUpdatedAt: T } });
  assert.deepEqual(out.record.settlement.vitals, { ace: { currentHealth: 20, maxHealth: 150 }, kuma: { currentHealth: 115, maxHealth: 150 } });
  assert.equal(out.record.closedBy, 'battle_closed');
});

test('L2 every non-own settlement is a duel-healing-1 settleReply (Ajv on Schemas/duel-healing-1.schema.json)', () => {
  const { oneOf: _shapes, ...defs } = schema;
  const settle = ajv2020().compile({ ...defs, $ref: '#/$defs/settleReply' }), any = ajv2020().compile(schema);
  const profile = { holobotVitals: { ace: { currentHealth: 100, maxHealth: 150 }, kuma: { currentHealth: 40, maxHealth: 150, hpUpdatedAt: T } } };
  for (const closedBy of R.DUEL_RUN_CLOSED_BY) for (const r of [run(), run({ heals: [heal('kuma', 40, 115)] }), run({ vitals: { ace: 'broken', kuma: { currentHealth: 40, maxHealth: 150 } } })]) {
    const s = R.closeRunWrites(r, profile, T, closedBy).record.settlement;
    assert.ok(settle(s), JSON.stringify(settle.errors));
    assert.ok(any(s), 'and it matches exactly one shape of the schema: ' + JSON.stringify(any.errors));
    assert.equal(Object.hasOwn(s, 'closedBy'), false, 'closedBy sits on the record, never in the settlement (the replay keeps the wire shape)');
  }
  // the probe is part of issueRequest; any other value is not
  assert.ok(any({ schemaVersion: 'duel-healing-1', operation: 'issue', fielded: ['ace'], leaseSchema: 'duel-run-lease-1' }));
  assert.ok(!any({ schemaVersion: 'duel-healing-1', operation: 'issue', fielded: ['ace'], leaseSchema: 'x' }));
  assert.ok(!any({ schemaVersion: 'duel-healing-1', operation: 'deploy', runId: 'r', fielded: ['ace'], leaseSchema: 'duel-run-lease-1' }));
});

test('L3 rivalSettleHp: the truth table (well-formed gate)', () => {
  const minimal = { rivalBattleId: 'rb_b', open: true };   // test-duel-resolver-emulator.mjs:118's seed
  assert.equal(R.rivalSettleHp(minimal, 'rb_b'), 'skip', 'a minimal bound open record keeps today\'s rule');
  assert.equal(R.rivalSettleHp(run(), 'rb_b'), 'r1', 'bound, open and well-formed');
  assert.equal(R.rivalSettleHp(run({ open: false, settlement: {} }), 'rb_b'), 'skip', 'closed by its own settle (no closedBy)');
  assert.equal(R.runOwnsDuelHp(run({ open: false }), 'rb_b'), true);
  for (const closedBy of ['lapsed', 'superseded', 'battle_closed']) assert.equal(R.rivalSettleHp(run({ open: false, closedBy }), 'rb_b'), 'capped', closedBy);
  assert.equal(R.runOwnsDuelHp(run({ open: false, closedBy: 'lapsed' }), 'rb_b'), false);
  assert.equal(R.rivalSettleHp(run(), 'rb_other'), 'unbound', 'bound to another battle');
  assert.equal(R.rivalSettleHp(run({ rivalBattleId: null }), 'rb_b'), 'unbound', 'an unbound run');
  assert.equal(R.rivalSettleHp({ rivalBattleId: 'rb_another', open: false }, 'rb_b'), 'unbound', 'test-duel-resolver-emulator.mjs:123');
  assert.equal(R.rivalSettleHp(undefined, 'rb_b'), 'unbound', 'no run doc');
  // any other shape bound to this battle keeps today's rule (it owns the HP): no new write path for a record nobody writes
  assert.equal(R.rivalSettleHp({ rivalBattleId: 'rb_b', open: 'yes' }, 'rb_b'), 'skip');
  assert.equal(R.rivalSettleHp({ ...run(), open: false, closedBy: 'mystery' }, 'rb_b'), 'skip');
});

test('L3 capAtIssue: rows above the battle\'s issued HP come down to it; the rest pass unchanged', () => {
  const issued = { ace: { currentHealth: 90, maxHealth: 150 }, kuma: { currentHealth: 40, maxHealth: 150 } };
  assert.deepEqual(R.capAtIssue([{ holobotId: 'ace', currentHealth: 20 }, { holobotId: 'kuma', currentHealth: 115 }, { holobotId: 'wolf', currentHealth: 5 }], issued),
    [{ holobotId: 'ace', currentHealth: 20 }, { holobotId: 'kuma', currentHealth: 40 }, { holobotId: 'wolf', currentHealth: 5 }]);
  assert.deepEqual(R.capAtIssue([{ holobotId: 'ace', currentHealth: 20 }], undefined), [{ holobotId: 'ace', currentHealth: 20 }]);
});

test('L5 rowHealDeltas (legacy health rows): a client row already carries its bot\'s heal; only what capAtIssue cut is added back', () => {
  // ACE issued 100/150, hurt to 30, benched and healed to 97.5; KUMA issued 40/150, never fielded, healed to 115.
  const r = run({ heals: [heal('ace', 30, 97.5), heal('kuma', 40, 115)] }), issued = run().vitals;
  // Unity's rows (HolobotHealthObservation.Lowered): ACE 97.5 is below its issued 100, so it is sent; KUMA is above, so no row.
  const unity = [{ holobotId: 'ace', currentHealth: 97.5 }];
  assert.deepEqual(R.rowHealDeltas(r, unity, R.capAtIssue(unity, issued)), { kuma: 75 }, 'ACE\'s row carries its heal (no delta); KUMA keeps its whole heal');
  // a row at or above the issued HP (no Unity build sends one; E3 does): only the part the cap cut, never more than the delta
  const above = [{ holobotId: 'ace', currentHealth: 140 }, { holobotId: 'kuma', currentHealth: 115 }];
  assert.deepEqual(R.rowHealDeltas(r, above, R.capAtIssue(above, issued)), { ace: 40, kuma: 75 });
  const inflated = [{ holobotId: 'kuma', currentHealth: 150 }];
  assert.deepEqual(R.rowHealDeltas(r, inflated, R.capAtIssue(inflated, issued)), { ace: 67.5, kuma: 75 }, 'a row above issue + heal still adds only the heal');
  assert.deepEqual(R.rowHealDeltas(run(), unity, unity), {}, 'no heals, no deltas');
  // closeRunWrites on the settle's base with these deltas: the presented rows, KUMA + its heal (the R1 legacy result)
  const stored = { ace: { currentHealth: 100, maxHealth: 150, hpUpdatedAt: T - MIN }, kuma: { currentHealth: 40, maxHealth: 150, hpUpdatedAt: T - MIN } };
  const base = { ace: { currentHealth: 97.5, maxHealth: 150 }, kuma: { currentHealth: 40, maxHealth: 150 } };
  const fixed = R.closeRunWrites(r, { holobotVitals: stored }, T, 'battle_closed', base, R.rowHealDeltas(r, unity, R.capAtIssue(unity, issued)));
  assert.deepEqual(fixed.holobotVitals, { ace: { currentHealth: 97.5, maxHealth: 150, hpUpdatedAt: T }, kuma: { currentHealth: 115, maxHealth: 150, hpUpdatedAt: T } });
  assert.deepEqual(fixed.record.settlement.vitals, { ace: { currentHealth: 97.5, maxHealth: 150 }, kuma: { currentHealth: 115, maxHealth: 150 } });
  // the default stays every paid heal (receipt / replay rows never carry one): ACE 97.5 + 67.5 = 165, capped at 150
  assert.deepEqual(R.closeRunWrites(r, { holobotVitals: stored }, T, 'battle_closed', base).holobotVitals.ace, { currentHealth: 150, maxHealth: 150 });
});

test('L4 sweepReason: R2 lapse for any well-formed run; R3 only an unbound one and only when asked; never a minimal record', () => {
  assert.equal(R.sweepReason(run(), T + 7 * MIN, false), 'lapsed');
  assert.equal(R.sweepReason(run(), T + MIN, true), null, 'a bound run is never superseded');
  assert.equal(R.sweepReason(run({ rivalBattleId: null }), T + MIN, true), 'superseded');
  assert.equal(R.sweepReason(run({ rivalBattleId: null }), T + MIN, false), null, 'healing-item use: lapse only');
  const legacy = run(); delete legacy.rivalBattleId;
  assert.equal(R.sweepReason(legacy, T + MIN, true), null, 'no binding key at all (pre fix-1): lapse only');
  assert.equal(R.sweepReason({ schemaVersion: 'duel-healing-1', runId: 'held', open: true }, T + 600 * MIN, true), null);
  assert.equal(R.sweepReason(run({ open: false, closedBy: 'lapsed' }), T + 600 * MIN, true), null, 'already closed');
});
