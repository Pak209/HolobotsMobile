// duel-run-lease-1 (owner ruling 1, 2026-12-02): the pure rules of the duel-healing run lease (functions/src/duels/duelRunLease.ts).
// L1 when a run lapses, L2 the HP a non-own close writes (paid bench heals on top of the closer's ledger, capped at max, never a
// throw) and its settlement against Schemas/duel-healing-1.schema.json, L3 the rival close's HP decision behind the
// well-formed gate, L4 what the pre-transaction sweep acts on, L5 the legacy health rows' heal deltas.
// L6 (heal-end fix 2026-12-04, from a reported duel): no close credits a healed bot above its last heal end (healEnds), the reported case
// (KUMA issued 87, KO'd to 0, patched to 130, ends at 130 -> ledger 130, not 200) on every close path, and the 'capped' legacy rows.
// Red on the unfixed tree: the module does not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { ajv2020 } from './lib/ajv2020.mjs';
const require = createRequire(import.meta.url);
const R = require('../lib/duels/duelRunLease.js');
const { settleVitals } = require('../lib/lib/rivalHealth.js');
const { commitVitals, effectiveVitals } = require('../lib/lib/autoHeal.js');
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

test('L2 healDeltas / closeRunWrites: ledger 80/150 + a 40->115 heal = 155, capped 150 (no heal-end cap) and 115 (at the heal end); unhealed bots untouched; a max mismatch is skipped', () => {
  const r = run({ heals: [heal('kuma', 40, 115)] });
  assert.deepEqual(R.healDeltas(r), { kuma: 75 });
  assert.deepEqual(R.healDeltas(run({ heals: [heal('kuma', 40, 115), heal('kuma', 0, 37.5), heal('wolf', 0, 50), { holobotId: 'ace', before: 'x', after: 9 }, null, heal('ace', 90, 80)] })),
    { kuma: 112.5 }, 'sums per squad bot; ignores strangers, malformed events and non-heals');
  const profile = { holobotVitals: { ace: { currentHealth: 30, maxHealth: 150, hpUpdatedAt: T }, kuma: { currentHealth: 80, maxHealth: 150, hpUpdatedAt: T }, wolf: { currentHealth: 5, maxHealth: 90, hpUpdatedAt: T } } };
  assert.deepEqual(R.closeRunWrites(r, profile, T, 'lapsed', undefined, undefined, false).holobotVitals.kuma, { currentHealth: 150, maxHealth: 150 },
    'without the heal-end cap (the mentor-loss form): 80 + 75 = 155, capped at max (a full row carries no stamp)');
  const out = R.closeRunWrites(r, profile, T, 'lapsed');
  assert.deepEqual(out.holobotVitals.kuma, { currentHealth: 115, maxHealth: 150, hpUpdatedAt: T }, 'heal-end fix: never above its heal end, 115');
  assert.deepEqual(out.holobotVitals.ace, profile.holobotVitals.ace, 'an unhealed bot keeps its stored row (value and stamp)');
  assert.deepEqual(out.holobotVitals.wolf, profile.holobotVitals.wolf, 'a bot outside the run is never touched');
  assert.equal(out.record.open, false); assert.equal(out.record.closedBy, 'lapsed');
  assert.deepEqual(out.record.settlement.vitals, { ace: { currentHealth: 30, maxHealth: 150 }, kuma: { currentHealth: 115, maxHealth: 150 } });
  assert.deepEqual(out.record.settlement.heals, r.heals);
  assert.equal(out.record.settlement.alreadyProcessed, false); assert.equal(out.record.settlement.settledAtMs, T);
  // not capped at max: stamped now (80 + 20 = 100 without the heal-end cap, its heal end 60 with it)
  const partial = R.closeRunWrites(run({ heals: [heal('kuma', 40, 60)] }), profile, T + 5, 'superseded', undefined, undefined, false);
  assert.deepEqual(partial.holobotVitals.kuma, { currentHealth: 100, maxHealth: 150, hpUpdatedAt: T + 5 });
  assert.deepEqual(R.closeRunWrites(run({ heals: [heal('kuma', 40, 60)] }), profile, T + 5, 'superseded').holobotVitals.kuma, { currentHealth: 60, maxHealth: 150, hpUpdatedAt: T + 5 });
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
  // float noise: repairUse's 1e-6 rounding (no heal-end cap, so the sum itself is what lands)
  const noisy = R.closeRunWrites(run({ vitals: { ace: { currentHealth: 100, maxHealth: 192 }, kuma: { currentHealth: 30, maxHealth: 192 } }, heals: [heal('kuma', 30, 124.8)] }),
    { holobotVitals: { kuma: { currentHealth: 30.1, maxHealth: 192, hpUpdatedAt: T } } }, T, 'lapsed', undefined, undefined, false);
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
  // the default stays every paid heal (receipt / replay rows never carry one): ACE 97.5 + 67.5 = 165, capped at 150 without the
  // heal-end cap; with it (heal-end fix) ACE stops at its heal end, 97.5
  assert.deepEqual(R.closeRunWrites(r, { holobotVitals: stored }, T, 'battle_closed', base, undefined, false).holobotVitals.ace, { currentHealth: 150, maxHealth: 150 });
  assert.deepEqual(R.closeRunWrites(r, { holobotVitals: stored }, T, 'battle_closed', base).holobotVitals.ace, { currentHealth: 97.5, maxHealth: 150, hpUpdatedAt: T });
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

// ---------------------------------------------------------------- L6 heal-end fix (2026-12-04): never above the heal end

/** The reported duel (from its battle and run documents): a legacy Kaz duel issued ACE 157, SHADOW 170 (hurt
 * to 107.11 on the ledger scale at the end), KUMA 87/200. KUMA was fielded first and KO'd, ACE ran in, the plate patched the benched
 * KUMA 0 -> 130 (duel_repair), and the duel ended: ACE 34.3, SHADOW 107.11, KUMA 130. The issue rows were stamped 1 minute before. */
const R2 = { issuedAtMs: T, end: T + 50_000 };
const r2Issued = { ace: { currentHealth: 157, maxHealth: 157 }, shadow: { currentHealth: 170, maxHealth: 170 }, kuma: { currentHealth: 87, maxHealth: 200 } };
const r2Run = (extra = {}) => ({ schemaVersion: 'duel-healing-1', runId: 'run_reported', open: true, squad: ['ace', 'shadow', 'kuma'], fielded: ['ace'],
  vitals: { ...r2Issued, kuma: { currentHealth: 130, maxHealth: 200 } }, heals: [{ requestId: 'plate', itemId: 'item.emergency_patch', holobotId: 'kuma', before: 0, after: 130, usedAtMs: T + 20_000 }],
  switchLockedUntilMs: T + 23_000, issuedAtMs: R2.issuedAtMs, rivalBattleId: 'rb_reported', leaseExpiresAtMs: R2.issuedAtMs + R.DUEL_RUN_LEASE_MS, ...extra });
const r2Profile = () => ({ holobotVitals: { ace: { ...r2Issued.ace }, shadow: { currentHealth: 170, maxHealth: 170 }, kuma: { currentHealth: 87, maxHealth: 200, hpUpdatedAt: T - MIN } } });
/** rivalBattleStore's legacy health-rows settle with R1 ('r1'), step for step: rows capped at issue and applied (settleVitals,
 * commitVitals), then closeRunWrites on that ledger with rowHealDeltas (mentorLoss false). */
function legacyR1(runRec, profile, health, nowMs) {
  const rows = R.capAtIssue(health, r2Issued);
  const deltas = R.rowHealDeltas(runRec, health, rows);
  const committed = commitVitals(profile.holobotVitals, settleVitals(profile, r2Issued, rows, nowMs), nowMs);
  return R.closeRunWrites(runRec, profile, nowMs, 'battle_closed', effectiveVitals(committed, nowMs), deltas);
}
const kumaHp = out => out.holobotVitals.kuma.currentHealth;

test('L6 healEnds: each healed squad bot\'s LAST paid heal end; strangers, malformed events and non-heals are ignored', () => {
  assert.deepEqual(R.healEnds(r2Run()), { kuma: 130 });
  assert.deepEqual(R.healEnds(run({ heals: [heal('kuma', 0, 75), heal('kuma', 60, 135), heal('wolf', 0, 50), { holobotId: 'ace', before: 'x', after: 9 }, null, heal('ace', 90, 80)] })),
    { kuma: 135 }, 'the later heal (observed at 60 after the first) is the end');
  assert.deepEqual(R.healEnds(run()), {});
});

test('L6 the reported duel, legacy R1 (rival settle first) with an old client\'s rows (no KUMA row: 130 is above its issued 87): KUMA 130, not 200', () => {
  const today = [{ holobotId: 'ace', currentHealth: 34.3 }, { holobotId: 'shadow', currentHealth: 107.11 }];   // HolobotHealthObservation.Lowered before the fix
  const out = legacyR1(r2Run(), r2Profile(), today, R2.end);
  assert.equal(kumaHp(out), 130, 'the presented 130 (before the fix: 87 + regen + 130, capped at 200)');
  assert.equal(out.holobotVitals.ace.currentHealth, 34.3); assert.equal(out.holobotVitals.shadow.currentHealth, 107.11);
  assert.deepEqual(out.record.settlement.vitals.kuma, { currentHealth: 130, maxHealth: 200 }, 'the late run settle replays 130');
  assert.equal(out.record.closedBy, 'battle_closed');
});

test('L6 legacy R1 with a fixed Unity build\'s rows (a row for every bot healed in the open run, above its issued HP too): exactly the presented rows', () => {
  const fixedRows = end => [{ holobotId: 'ace', currentHealth: 34.3 }, { holobotId: 'shadow', currentHealth: 107.11 }, { holobotId: 'kuma', currentHealth: end }];
  assert.equal(kumaHp(legacyR1(r2Run(), r2Profile(), fixedRows(130), R2.end)), 130, 'stayed on the bench at 130');
  assert.equal(kumaHp(legacyR1(r2Run(), r2Profile(), fixedRows(110), R2.end)), 110, 'patched, sent back in and hit to 110 (an old build sends no row there)');
  assert.equal(kumaHp(legacyR1(r2Run(), r2Profile(), fixedRows(60), R2.end)), 60, 'hit below its issued 87: the row, as before');
  assert.equal(kumaHp(legacyR1(r2Run(), r2Profile(), fixedRows(150), R2.end)), 130, 'a row above the heal end never credits more than it');
  // an old build in the sent-back-and-hit case (presented 110, no row) is stopped at its heal end: at most the damage after the heal
  // is over-credited, never the damage before it (before the fix: 200)
  assert.equal(kumaHp(legacyR1(r2Run(), r2Profile(), fixedRows(130).slice(0, 2), R2.end)), 130);
});

test('L6 the same KO + patch on every other close path: R1 forfeit / replay_mismatch / left_before_fight, R2 lapse, R3 supersede, live receipt rows', () => {
  for (const closedBy of R.DUEL_RUN_CLOSED_BY) {   // no base: the stored ledger (KUMA 87 at its issue) + the heal, stopped at 130
    const out = R.closeRunWrites(r2Run(), r2Profile(), R2.end, closedBy);
    assert.deepEqual(out.holobotVitals.kuma, { currentHealth: 130, maxHealth: 200, hpUpdatedAt: R2.end }, closedBy + ' (before the fix: 200)');
    assert.deepEqual(out.holobotVitals.ace, r2Profile().holobotVitals.ace, closedBy + ': an unhealed bot keeps its stored row');
  }
  // live input-log / resolver R1: the receipt's fight row for KUMA (fielded, KO'd: 0) is the base; + 130 = 130 either way
  const base = { ace: { currentHealth: 34.3, maxHealth: 157 }, shadow: { currentHealth: 107.11, maxHealth: 170 }, kuma: { currentHealth: 0, maxHealth: 200 } };
  assert.equal(kumaHp(R.closeRunWrites(r2Run(), r2Profile(), R2.end, 'battle_closed', base)), 130);
  // a never-fielded bench bot healed in a live duel: its ledger row (issue + the regen since) + heal, stopped at its heal end
  const bench = r2Run({ vitals: { ...r2Issued, kuma: { currentHealth: 187, maxHealth: 200 } }, heals: [{ requestId: 'b', itemId: 'item.repair_kit', holobotId: 'kuma', before: 87, after: 187, usedAtMs: T }] });
  assert.equal(kumaHp(R.closeRunWrites(bench, r2Profile(), T + 6 * MIN, 'battle_closed', { ...base, kuma: effectiveVitals(r2Profile().holobotVitals, T + 6 * MIN).kuma })), 187);
});

test('L6 the onboarding mentor loss keeps issue row + every heal (no heal-end cap, E13)', () => {
  const issuedRows = effectiveVitals(r2Profile().holobotVitals, R2.end);
  assert.equal(kumaHp(R.closeRunWrites(r2Run(), r2Profile(), R2.end, 'battle_closed', issuedRows, undefined, false)), 200, '87 + 130, capped at max');
});

test('L6 closedRunCeilings (\'capped\' legacy rows): a healed bot\'s row is capped at what the lease close wrote; every other bot at its issue', () => {
  const lapsed = R.closeRunWrites(r2Run(), r2Profile(), R2.issuedAtMs + R.DUEL_RUN_LEASE_MS + 1, 'lapsed');
  assert.equal(lapsed.holobotVitals.kuma.currentHealth, 130, 'R2 wrote the heal end');
  const ceil = R.closedRunCeilings(r2Issued, lapsed.record);
  assert.deepEqual(ceil, { ...r2Issued, kuma: { currentHealth: 130, maxHealth: 200 } });
  // then the rival settle lands with a fixed build's rows: KUMA's row 130 (or 110 after a hit) is applied as min(ledger, row)
  const profile = { holobotVitals: { ...r2Profile().holobotVitals, ...lapsed.holobotVitals } }, now = R2.issuedAtMs + R.DUEL_RUN_LEASE_MS + 5;
  for (const end of [130, 110]) {
    const rows = R.capAtIssue([{ holobotId: 'ace', currentHealth: 200 }, { holobotId: 'kuma', currentHealth: end }], ceil);
    assert.deepEqual(rows, [{ holobotId: 'ace', currentHealth: 157 }, { holobotId: 'kuma', currentHealth: end }], 'ACE (no heal) is still cut to its issue');
    assert.equal(settleVitals(profile, ceil, rows, now).kuma.currentHealth, end, 'before: cut to 87');
  }
  // the old cap (issued) would have cut the heal: the control this ceiling exists for
  assert.equal(settleVitals(profile, r2Issued, R.capAtIssue([{ holobotId: 'kuma', currentHealth: 130 }], r2Issued), now).kuma.currentHealth, 87);
  // nothing to lift: no settlement, no heal, a max mismatch, or a settlement row at or below the issue
  assert.deepEqual(R.closedRunCeilings(r2Issued, r2Run()), r2Issued, 'an open run (no settlement)');
  assert.deepEqual(R.closedRunCeilings(r2Issued, { ...lapsed.record, heals: [] }), r2Issued);
  assert.deepEqual(R.closedRunCeilings(r2Issued, { ...lapsed.record, settlement: { vitals: { kuma: { currentHealth: 130, maxHealth: 150 } } } }), r2Issued);
  assert.deepEqual(R.closedRunCeilings(r2Issued, { ...lapsed.record, settlement: { vitals: { kuma: { currentHealth: 80, maxHealth: 200 } } } }), r2Issued);
  assert.deepEqual(R.closedRunCeilings(undefined, lapsed.record), {});
});

// L7 (C4.3, lapse heal drop): the 'capped' receipt branches (input-log replay, resolver). The lease close wrote each paid heal, but a
// receipt row carries none, so min(ledger, row) put a healed bot that fought back on its fight row. cappedReceiptHeals gives each
// healed bot WITH a row what R1 gives it: row + delta, at most max and its heal end, never below the settled row.
test('L7 cappedReceiptHeals: a healed bot with a receipt row gets row + its paid heal (capped at max and its heal end); nothing else moves', () => {
  // SHADOW fought (row 51 after the fight), was benched and healed 66 -> 116 (delta 50); KUMA healed on the bench, no row; ACE no heal
  const lapsedRun = run({ squad: ['shadow', 'ace', 'kuma'], fielded: ['ace'], open: false, closedBy: 'lapsed',
    vitals: { shadow: { currentHealth: 66, maxHealth: 166 }, ace: { currentHealth: 60, maxHealth: 150 }, kuma: { currentHealth: 40, maxHealth: 150 } },
    heals: [heal('shadow', 66, 116), heal('kuma', 40, 90)] });
  const settled = { shadow: { currentHealth: 51, maxHealth: 166 }, ace: { currentHealth: 30, maxHealth: 150 }, kuma: { currentHealth: 90, maxHealth: 150 } };
  const rows = [{ holobotId: 'shadow', currentHealth: 51 }, { holobotId: 'ace', currentHealth: 30 }];
  const out = R.cappedReceiptHeals(lapsedRun, settled, rows);
  assert.deepEqual(out.shadow, { currentHealth: 101, maxHealth: 166 }, 'SHADOW: its fight row 51 + its paid 50 (R1 writes the same); before: 51');
  assert.deepEqual(out.ace, settled.ace, 'ACE: a row but no heal');
  assert.deepEqual(out.kuma, settled.kuma, 'KUMA: no row (its ledger already holds the close\'s heal)');
  assert.deepEqual(settled.shadow, { currentHealth: 51, maxHealth: 166 }, 'the input is not mutated');
  // the heal end stops it: a row that lost little, + the whole delta, would pass the HP the heal ended at
  assert.equal(R.cappedReceiptHeals(lapsedRun, { ...settled, shadow: { currentHealth: 90, maxHealth: 166 } }, rows).shadow.currentHealth, 116, '90 + 50 stops at the heal end 116');
  // max stops it
  const nearMax = run({ squad: ['shadow'], vitals: { shadow: { currentHealth: 100, maxHealth: 166 } }, heals: [heal('shadow', 100, 166)] });
  assert.equal(R.cappedReceiptHeals(nearMax, { shadow: { currentHealth: 150, maxHealth: 166 } }, [{ holobotId: 'shadow' }]).shadow.currentHealth, 166, 'capped at max');
  // never below the settled row: a row already above its heal end stays where settleVitals put it
  assert.equal(R.cappedReceiptHeals(lapsedRun, { ...settled, shadow: { currentHealth: 130, maxHealth: 166 } }, rows).shadow.currentHealth, 130, 'never lowered');
  // HP only rises, by at most the paid heal
  for (const hp of [0, 1, 51, 65.5, 116, 166]) {
    const v = R.cappedReceiptHeals(lapsedRun, { ...settled, shadow: { currentHealth: hp, maxHealth: 166 } }, rows).shadow.currentHealth;
    assert.ok(v >= hp && v <= hp + 50, `row ${hp}: ${v} stays within [row, row + delta]`);
  }
});

test('L7 cappedReceiptHeals guards: a max mismatch, a malformed run or row, and a bot outside the rows are left as settled', () => {
  const r = run({ squad: ['shadow'], vitals: { shadow: { currentHealth: 66, maxHealth: 166 } }, heals: [heal('shadow', 66, 116)] });
  const settled = { shadow: { currentHealth: 51, maxHealth: 166 } }, rows = [{ holobotId: 'shadow' }];
  assert.deepEqual(R.cappedReceiptHeals(r, { shadow: { currentHealth: 51, maxHealth: 200 } }, rows).shadow, { currentHealth: 51, maxHealth: 200 }, 'max mismatch with the run row');
  assert.deepEqual(R.cappedReceiptHeals(r, settled, []), settled, 'no receipt row');
  for (const bad of [undefined, null, 'run', [], { ...r, heals: 'x' }, { ...r, squad: undefined }, { ...r, vitals: [] }]) assert.deepEqual(R.cappedReceiptHeals(bad, settled, rows), settled, JSON.stringify(bad));
  assert.deepEqual(R.cappedReceiptHeals(r, { shadow: { currentHealth: -1, maxHealth: 166 } }, rows), { shadow: { currentHealth: -1, maxHealth: 166 } }, 'a malformed settled row is not touched');
  assert.deepEqual(R.cappedReceiptHeals(run({ squad: ['shadow'], vitals: { shadow: { currentHealth: 66, maxHealth: 166 } }, heals: [heal('shadow', 66, 60)] }), settled, rows), settled, 'a non-heal event');
  assert.deepEqual(R.cappedReceiptHeals(run({ squad: ['ace'], vitals: { shadow: { currentHealth: 66, maxHealth: 166 } }, heals: [heal('shadow', 66, 116)] }), settled, rows), settled, 'a heal on a bot outside the run squad');
});
