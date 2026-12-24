// P33 option A: the daily paid-settle counters on the legacy rival settle and the plain HoloZone run settle.
// Pure module tests (no Firestore).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const C = require('../lib/lib/legacyPayoutCap.js');

const T0 = Date.UTC(2026, 11, 23, 12, 0, 0);
const DAY = 86400000;
const ZERO = { rivalWins: 0, rivalLosses: 0, zoneRuns: 0, zoneKits: 0 };
const doc = (over = {}) => ({ schemaVersion: C.LEGACY_PAYOUTS_SCHEMA, day: '2026-12-23', ...ZERO, ...over });

test('the approved caps: 60 rival wins, 30 rival losses, 30 zone runs, 10 boss kits a UTC day', () => {
  assert.deepEqual({ ...C.LEGACY_PAYOUT_CAPS }, { rivalWins: 60, rivalLosses: 30, zoneRuns: 30, zoneKits: 10 });
  assert.equal(C.legacyPaidPath('rivalBattles', 'u1'), 'rivalBattles/u1/ledger/legacyPayouts');
  assert.equal(C.legacyPaidPath('holoZoneRuns', 'u1'), 'holoZoneRuns/u1/ledger/legacyPayouts');
});

test('missing doc = 0; another day = 0; today = the stored counts', () => {
  assert.deepEqual(C.readLegacyPaid(undefined, T0), ZERO);
  assert.deepEqual(C.readLegacyPaid(doc({ day: '2026-12-22', rivalWins: 60, zoneRuns: 30 }), T0), ZERO);
  assert.deepEqual(C.readLegacyPaid(doc({ rivalWins: 59, rivalLosses: 3, zoneRuns: 7, zoneKits: 1 }), T0), { rivalWins: 59, rivalLosses: 3, zoneRuns: 7, zoneKits: 1 });
  // the day turns at UTC midnight
  assert.deepEqual(C.readLegacyPaid(doc({ rivalWins: 60 }), Date.UTC(2026, 11, 23, 23, 59, 59, 999)).rivalWins, 60);
  assert.deepEqual(C.readLegacyPaid(doc({ rivalWins: 60 }), Date.UTC(2026, 11, 24)).rivalWins, 0);
  // a field left out is 0
  assert.deepEqual(C.readLegacyPaid({ schemaVersion: C.LEGACY_PAYOUTS_SCHEMA, day: '2026-12-23', zoneRuns: 4 }, T0), { ...ZERO, zoneRuns: 4 });
});

test('a malformed doc or field reads as AT the cap (pays 0, never refuses)', () => {
  for (const bad of [null, 7, 'x', [], {}, { day: '2026-12-23' }, { schemaVersion: 'legacy-payouts-2', day: '2026-12-23' }, { schemaVersion: C.LEGACY_PAYOUTS_SCHEMA, day: 20261223 }]) {
    assert.deepEqual(C.readLegacyPaid(bad, T0), { ...C.LEGACY_PAYOUT_CAPS }, JSON.stringify(bad));
  }
  for (const v of [-1, 1.5, '3', null, Number.MAX_SAFE_INTEGER + 2, NaN]) {
    const r = C.readLegacyPaid(doc({ rivalLosses: v }), T0);
    assert.equal(r.rivalLosses, C.LEGACY_PAYOUT_CAPS.rivalLosses, String(v)); assert.equal(r.rivalWins, 0, 'only the bad field is at its cap');
  }
});

test('atLegacyCap: below pays, at or over is capped; each counter on its own', () => {
  assert.equal(C.atLegacyCap({ ...ZERO, rivalWins: 59 }, 'rivalWins'), false);
  assert.equal(C.atLegacyCap({ ...ZERO, rivalWins: 60 }, 'rivalWins'), true);
  assert.equal(C.atLegacyCap({ ...ZERO, rivalWins: 61 }, 'rivalWins'), true);
  assert.equal(C.atLegacyCap({ ...ZERO, rivalWins: 60 }, 'rivalLosses'), false);
  assert.equal(C.atLegacyCap({ ...ZERO, zoneRuns: 29, zoneKits: 10 }, 'zoneRuns'), false);
  assert.equal(C.atLegacyCap({ ...ZERO, zoneRuns: 29, zoneKits: 10 }, 'zoneKits'), true);
});

test('legacyPaidBump leaves its input unchanged; legacyPaidDoc stamps the UTC day', () => {
  const before = { ...ZERO, zoneRuns: 2 }; const frozen = Object.freeze({ ...before });
  const after = C.legacyPaidBump(frozen, 'zoneRuns');
  assert.deepEqual(frozen, before); assert.deepEqual(after, { ...ZERO, zoneRuns: 3 });
  assert.deepEqual(C.legacyPaidDoc(after, T0), { schemaVersion: C.LEGACY_PAYOUTS_SCHEMA, day: '2026-12-23', ...ZERO, zoneRuns: 3 });
  assert.deepEqual(C.readLegacyPaid(C.legacyPaidDoc(after, T0), T0 + 1000), after, 'round trip');
  assert.deepEqual(C.readLegacyPaid(C.legacyPaidDoc(after, T0), T0 + DAY), ZERO, 'next day');
});

test('off switch: HOLOCITY_LEGACY_PAY_CAP=0 turns the caps off; anything else or unset = on', () => {
  assert.equal(C.LEGACY_PAY_CAP_FLAG, 'HOLOCITY_LEGACY_PAY_CAP');
  assert.equal(C.legacyPayCapEnabled({}), true);
  assert.equal(C.legacyPayCapEnabled({ HOLOCITY_LEGACY_PAY_CAP: '0' }), false);
  for (const v of ['1', '', 'false', 'off', ' 0', '00']) assert.equal(C.legacyPayCapEnabled({ HOLOCITY_LEGACY_PAY_CAP: v }), true, JSON.stringify(v));
});

test('a bad doc lasts one UTC day at most: a string day other than today reads as 0 before the schema check', () => {
  // known-bad before the bad-counter fix: these read as AT the cap every day, because the schema check ran before the day check
  for (const old of [{ day: '2026-12-22' }, { schemaVersion: 'legacy-payouts-2', day: '2026-12-22', rivalWins: 'x' }, { schemaVersion: 7, day: '1999-01-01' }]) {
    assert.deepEqual(C.readLegacyPaid(old, T0), ZERO, JSON.stringify(old));
    assert.deepEqual(C.readLegacyPaidState(old, T0), { paid: ZERO, malformed: false }, JSON.stringify(old));
  }
  // read today, the same docs are malformed: at the cap, and flagged for the rewrite
  assert.deepEqual(C.readLegacyPaidState({ schemaVersion: 'legacy-payouts-2', day: '2026-12-23' }, T0), { paid: { ...C.LEGACY_PAYOUT_CAPS }, malformed: true });
  for (const bad of [null, 7, [], {}, { schemaVersion: C.LEGACY_PAYOUTS_SCHEMA, day: 20261223 }]) {
    assert.deepEqual(C.readLegacyPaidState(bad, T0), { paid: { ...C.LEGACY_PAYOUT_CAPS }, malformed: true }, JSON.stringify(bad));
  }
  // one bad field today: that counter is at its cap, the doc is flagged; a good doc (or a missing one) is not
  assert.deepEqual(C.readLegacyPaidState(doc({ zoneKits: -1, zoneRuns: 4 }), T0), { paid: { ...ZERO, zoneRuns: 4, zoneKits: 10 }, malformed: true });
  assert.deepEqual(C.readLegacyPaidState(doc({ rivalWins: 12 }), T0), { paid: { ...ZERO, rivalWins: 12 }, malformed: false });
  assert.deepEqual(C.readLegacyPaidState(undefined, T0), { paid: ZERO, malformed: false });
  // the rewritten doc is well formed today and reads as 0 tomorrow
  const healed = C.legacyPaidDoc(C.readLegacyPaidState({}, T0).paid, T0);
  assert.deepEqual(C.readLegacyPaidState(healed, T0), { paid: { ...C.LEGACY_PAYOUT_CAPS }, malformed: false });
  assert.deepEqual(C.readLegacyPaidState(healed, T0 + DAY), { paid: ZERO, malformed: false });
});
