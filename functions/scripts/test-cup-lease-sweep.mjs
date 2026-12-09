// C4.2 cup lease sweep (Pak 2026-12-08 "Yes, add the sweep"): the pure rule of functions/src/arena/cupLeaseSweep.ts (which close,
// if any, the sweep makes for one open account lease), its two new numbers, and the scheduled export. The emulator file
// test-cup-lease-sweep-emulator.mjs runs the closes themselves. Red on the unfixed tree: the module does not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../lib/arena/cupLeaseSweep.js');
const { ARENA_MATCH_TTL_MS } = require('../lib/arena/arenaMatchStore.js');

const T = Date.UTC(2026, 11, 9, 12), ID = 'am_' + 'c'.repeat(32), EXP = T + ARENA_MATCH_TTL_MS, G = S.CUP_LEASE_SWEEP_GRACE_MS;
const PAST = EXP + G + 1;
/** The lease and the match exactly as arenaMatchStore's issue writes them (the fields the rule reads). */
const parent = (extra = {}) => ({ schemaVersion: 'arena-healing-1', recordSchemaVersion: 'arena-match-1', matchId: ID, open: true, issuedAtMs: T, expiresAtMs: EXP, ...extra });
const cup = { schemaVersion: 'arena-tournament-1', tournamentId: 'starter', requiredLevel: 1 };
const issued = (extra = {}) => ({ matchId: ID, state: 'issued', issuedAtMs: T, expiresAtMs: EXP, startedAtMs: null, tournament: cup, ...extra });
const bound = (extra = {}) => issued({ state: 'active', startedAtMs: T + 1, bracket: { schemaVersion: 'arena-bracket-1', matchId: ID, boundAtMs: T + 1 }, ...extra });
const bracket = (extra = {}, cancelled = false) => ({ schemaVersion: 'arena-bracket-1', cancelled, bracket: { matchId: ID, playerAlive: true, done: false, round: 1, ...extra } });
const act = (p, m, b, now = PAST, grace) => S.cupLeaseAction(p, m, b, now, grace);

test('the new numbers (not Pak rulings): every 15 minutes, 10 min grace, writes on; the 30 min lease is unchanged', () => {
  assert.equal(S.CUP_LEASE_SWEEP_SCHEDULE, 'every 15 minutes');
  assert.equal(S.CUP_LEASE_SWEEP_GRACE_MS, 600_000);
  assert.equal(S.CUP_LEASE_SWEEP_WRITES, true, 'a report-only first deploy flips this one constant');
  assert.equal(ARENA_MATCH_TTL_MS, 30 * 60_000);
});

test('an expired cup never started is refunded; one with a live bound bracket is forfeited', () => {
  assert.equal(act(parent(), issued(), undefined), 'refund');
  assert.equal(act(parent(), bound(), bracket()), 'forfeit');
});

test('the grace boundary: nothing at exactly expiresAtMs + grace, the close 1 ms later; a custom grace moves it', () => {
  for (const [p, m, b, want] of [[parent(), issued(), undefined, 'refund'], [parent(), bound(), bracket(), 'forfeit']]) {
    assert.equal(act(p, m, b, EXP), null);
    assert.equal(act(p, m, b, EXP + G), null);
    assert.equal(act(p, m, b, EXP + G + 1), want);
    assert.equal(act(p, m, b, EXP, 0), null);
    assert.equal(act(p, m, b, EXP + 1, 0), want);
  }
  // Both copies of the expiry must be past the grace (issue writes them equal; a mismatch waits for the later one).
  assert.equal(act(parent(), issued({ expiresAtMs: EXP + 5 }), undefined, PAST), null);
  assert.equal(act(parent({ expiresAtMs: EXP + 5 }), issued(), undefined, PAST), null);
});

test('non-cup leases keep today\'s behaviour: never closed, in any state', () => {
  for (const m of [issued({ tournament: undefined }), issued({ tournament: undefined, state: 'active', startedAtMs: T + 1 }),
    issued({ tournament: undefined, state: 'active', startedAtMs: T + 1, duel: { mode: 'input-log' } })]) {
    assert.equal(act(parent(), m, undefined), null, m.state);
  }
});

test('cup states the sweep never touches: old active cup with no bracket, a lost / won / cancelled bracket, terminal matches', () => {
  assert.equal(act(parent(), issued({ state: 'active', startedAtMs: T + 1 }), undefined), null, 'old active cup, no bracket: no host HP to forfeit at');
  assert.equal(act(parent(), bound(), bracket({ playerAlive: false })), null, 'eliminated');
  assert.equal(act(parent(), bound(), bracket({ done: true })), null, 'done');
  assert.equal(act(parent(), bound(), bracket({}, true)), null, 'already cancelled');
  assert.equal(act(parent(), bound(), undefined), null, 'bound, bracket doc missing');
  assert.equal(act(parent(), bound(), { cancelled: false }), null, 'bracket doc malformed');
  assert.equal(act(parent(), issued({ bracket: bound().bracket }), bracket()), null, 'issued yet bound');
  for (const state of ['settled', 'cancelled', 'expired']) {
    assert.equal(act(parent(), issued({ state }), undefined), null, state);
    assert.equal(act(parent(), bound({ state }), bracket()), null, state);
  }
});

test('a closed, foreign or malformed lease is left alone', () => {
  for (const [label, p, m] of [
    ['closed lease', parent({ open: false }), issued()],
    ['legacy lease (no recordSchemaVersion)', parent({ recordSchemaVersion: undefined }), issued()],
    ['lease names another match', parent({ matchId: 'am_' + 'd'.repeat(32) }), issued()],
    ['lease without expiry', parent({ expiresAtMs: undefined }), issued()],
    ['fractional expiry', parent({ expiresAtMs: EXP + 0.5 }), issued()],
    ['match without expiry', parent(), issued({ expiresAtMs: undefined })],
    ['no match doc', parent(), undefined],
    ['no lease doc', undefined, issued()],
    ['array lease', [parent()], issued()],
  ]) assert.equal(act(p, m, undefined), null, label);
  assert.equal(act(parent(), issued(), undefined, PAST + 0.5), null, 'fractional clock');
});

test('the scheduled export: the project\'s first, every 15 minutes, one instance, no retries, 300 s, us-central1, needs Cloud Scheduler', () => {
  const { arenaCupLeaseSweep } = require('../lib/arena/cupLeaseSweepHost.js');
  const ep = arenaCupLeaseSweep.__endpoint;
  assert.equal(ep.platform, 'gcfv2');
  const t = ep.scheduleTrigger;
  assert.deepEqual([t.schedule, t.timeZone, t.retryConfig.retryCount], [S.CUP_LEASE_SWEEP_SCHEDULE, 'Etc/UTC', 0]);
  assert.deepEqual([ep.region, ep.timeoutSeconds, ep.maxInstances], [['us-central1'], 300, 1]);
  assert.ok(arenaCupLeaseSweep.__requiredAPIs.some(a => a.api === 'cloudscheduler.googleapis.com'));
  assert.equal(require('../lib/index.js').arenaCupLeaseSweep, arenaCupLeaseSweep, 'exported from index.ts');
});
