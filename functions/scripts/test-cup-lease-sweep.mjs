// C4.2 cup lease sweep (Pak 2026-12-08 "Yes, add the sweep"): the pure rule of functions/src/arena/cupLeaseSweep.ts (which close,
// if any, the sweep makes for one open account lease), its two new numbers, the writes switch, the production bounds, the
// paging cursor and the saved cursor (on a small in-memory stand-in for the one query), and the scheduled export. The emulator
// file test-cup-lease-sweep-emulator.mjs runs the closes themselves. Red on the unfixed tree: the module does not exist.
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

// The writes switch is pinned on ONE line below; every other test reads S.CUP_LEASE_SWEEP_WRITES. The flip PR is the constant in
// cupLeaseSweep.ts plus that one line.
test('the new numbers (not Pak rulings): every 15 minutes, 10 min grace; the writes switch; the 30 min lease is unchanged', () => {
  assert.equal(S.CUP_LEASE_SWEEP_SCHEDULE, 'every 15 minutes');
  assert.equal(S.CUP_LEASE_SWEEP_GRACE_MS, 600_000);
  assert.equal(S.CUP_LEASE_SWEEP_WRITES, true, 'the one pin of the writes switch (true = closes on, C4.2; the first production deploy was report-only)');
  assert.equal(ARENA_MATCH_TTL_MS, 30 * 60_000);
});

test('the production bounds: 200 a page, 10 pages, a 240 s soft budget inside the host\'s 300 s timeout', () => {
  assert.deepEqual([S.CUP_LEASE_SWEEP_PAGE_SIZE, S.CUP_LEASE_SWEEP_MAX_PAGES, S.CUP_LEASE_SWEEP_BUDGET_MS, S.CUP_LEASE_SWEEP_TIMEOUT_SECONDS], [200, 10, 240_000, 300]);
  assert.ok(S.CUP_LEASE_SWEEP_BUDGET_MS + 60_000 <= S.CUP_LEASE_SWEEP_TIMEOUT_SECONDS * 1000, 'the budget leaves a minute for the last close and the log line');
  const { arenaCupLeaseSweep } = require('../lib/arena/cupLeaseSweepHost.js');
  assert.equal(arenaCupLeaseSweep.__endpoint.timeoutSeconds, S.CUP_LEASE_SWEEP_TIMEOUT_SECONDS, 'the host uses the pinned timeout');
});

/** An in-memory stand-in for the one query (open leases by id) and the one state doc a run touches. Every lease is unexpired at
 * `T`, so a run reads nothing else. It records each query, the ids each page returned, and each state write. */
function fakeDb(count, state) {
  const ids = Array.from({ length: count }, (_, k) => `u${String(k).padStart(5, '0')}`);
  const lease = parent();
  const log = { queries: [], scanned: [], writes: [] };
  const query = (o) => ({
    where: (...w) => { assert.deepEqual(w, ['open', '==', true]); return query(o); },
    orderBy: () => query(o),
    startAfter: (id) => query({ ...o, after: id }),
    endAt: (id) => query({ ...o, endAt: id }),
    limit: (k) => query({ ...o, limit: k }),
    get: async () => {
      log.queries.push(o);
      const docs = ids.filter(id => (o.after === undefined || id > o.after) && (o.endAt === undefined || id <= o.endAt)).slice(0, o.limit);
      log.scanned.push(...docs);
      return { docs: docs.map(id => ({ id, data: () => lease })) };
    },
  });
  const db = {
    collection: (name) => { assert.equal(name, 'arenaMatches'); return query({}); },
    doc: (path) => { assert.equal(path, S.CUP_LEASE_SWEEP_STATE_PATH); return { get: async () => ({ data: () => state }), set: async (d) => { log.writes.push(d); state = d; } }; },
  };
  return { db, ids, log, state: () => state };
}
async function quiet(fn) {
  const info = console.info, error = console.error;
  console.info = console.error = () => {};
  try { return await fn(); } finally { console.info = info; console.error = error; }
}
const num = (ids) => ids.map(id => Number(id.slice(1)));

test('a run with no options uses the production bounds: 10 pages of 200 distinct leases, then the cap saves its place', async () => {
  const f = fakeDb(2500);
  const r = await quiet(() => S.sweepExpiredCupLeases(f.db, T, { clock: () => 0 }));
  assert.deepEqual(f.log.queries.map(q => q.limit), Array(10).fill(200));
  assert.deepEqual(f.log.scanned, f.ids.slice(0, 2000), 'each page starts after the last id of the page before (no lease scanned twice)');
  assert.deepEqual([r.scanned, r.unexpired, r.pages, r.stoppedBy, r.resumed, r.wrapped, r.writes], [2000, 2000, 10, 'page_cap', false, false, S.CUP_LEASE_SWEEP_WRITES]);
  assert.deepEqual(f.state(), { schemaVersion: S.CUP_LEASE_SWEEP_STATE_SCHEMA, cursor: f.ids[1999], updatedAtMs: T });
});

test('a run with no options stops at the 240 s budget, checked before each lease, and saves its place', async () => {
  const f = fakeDb(5), times = [0, 240_000, 240_001];
  const r = await quiet(() => S.sweepExpiredCupLeases(f.db, T, { clock: () => times.shift() ?? 240_001 }));
  assert.deepEqual([r.scanned, r.stoppedBy], [1, 'budget']);
  assert.equal(f.state().cursor, f.ids[0]);
});

test('the saved cursor: each run starts after it, wraps to the first lease once, and one circle stops at the cursor', async () => {
  const f = fakeDb(8);
  const run = async (maxPages = 2) => {
    f.log.scanned.length = 0;
    const r = await quiet(() => S.sweepExpiredCupLeases(f.db, T, { pageSize: 3, maxPages, clock: () => 0 }));
    return [num(f.log.scanned), r.resumed, r.wrapped, r.stoppedBy, f.state()?.cursor ?? null];
  };
  // 8 open leases, 6 a run: a lease the cap stops before is reached by the next run, never left behind.
  assert.deepEqual(await run(), [[0, 1, 2, 3, 4, 5], false, false, 'page_cap', 'u00005']);
  assert.deepEqual(await run(), [[6, 7, 0, 1, 2], true, true, 'page_cap', 'u00002']);
  assert.deepEqual(await run(), [[3, 4, 5, 6, 7], true, true, 'page_cap', null], 'stopped right at the turn: the next run starts at the first lease');
  assert.deepEqual(await run(), [[0, 1, 2, 3, 4, 5], false, false, 'page_cap', 'u00005']);
  // Room for the whole circle: every open lease exactly once, ending at the cursor, which is then cleared.
  assert.deepEqual(await run(9), [[6, 7, 0, 1, 2, 3, 4, 5], true, true, 'end', null]);
});

test('a resumed run that covers every open lease once says end, even when its last wrap page is full and lands on the cap', async () => {
  // 5 open leases, saved cursor u00002, 3 a page, 2 pages: after the cursor u00003-u00004 (a short page, so it turns), then
  // u00000-u00002 (a full page that ends at the cursor, on the cap). Every lease is scanned once: the circle is done.
  const f = fakeDb(5, { schemaVersion: S.CUP_LEASE_SWEEP_STATE_SCHEMA, cursor: 'u00002', updatedAtMs: T - 1 });
  const opts = { pageSize: 3, maxPages: 2, clock: () => 0 };
  const r = await quiet(() => S.sweepExpiredCupLeases(f.db, T, opts));
  assert.deepEqual([num(f.log.scanned), r.scanned, r.pages, r.resumed, r.wrapped, r.stoppedBy], [[3, 4, 0, 1, 2], 5, 2, true, true, 'end'],
    'a full circle that ends on the cap must say end (not page_cap, which would keep the same cursor and rescan forever)');
  assert.deepEqual(f.log.writes, [{ schemaVersion: S.CUP_LEASE_SWEEP_STATE_SCHEMA, cursor: null, updatedAtMs: T }], 'the finished circle clears the cursor');
  // With pages to spare there is no probe query after the cursor lease: 2 queries, not 3.
  const g = fakeDb(5, { schemaVersion: S.CUP_LEASE_SWEEP_STATE_SCHEMA, cursor: 'u00002', updatedAtMs: T - 1 });
  const rg = await quiet(() => S.sweepExpiredCupLeases(g.db, T, { ...opts, maxPages: 9 }));
  assert.deepEqual([num(g.log.scanned), rg.pages, g.log.queries.length, rg.stoppedBy, g.state().cursor], [[3, 4, 0, 1, 2], 2, 2, 'end', null]);
  // The next run starts at the first lease, covers all 5 in one circle, and writes nothing.
  f.log.scanned.length = 0;
  const r2 = await quiet(() => S.sweepExpiredCupLeases(f.db, T, opts));
  assert.deepEqual([num(f.log.scanned), r2.resumed, r2.stoppedBy, f.log.writes.length], [[0, 1, 2, 3, 4], false, 'end', 1]);
});

test('the state doc: never written while one run covers every lease; a foreign or broken one counts as no cursor and is rewritten', async () => {
  const small = fakeDb(3);
  for (let k = 0; k < 3; k++) assert.equal((await quiet(() => S.sweepExpiredCupLeases(small.db, T))).stoppedBy, 'end');
  assert.deepEqual([small.log.writes.length, small.state()], [0, undefined], 'no write when the place does not change');
  const own = S.CUP_LEASE_SWEEP_STATE_SCHEMA;
  // A cursor that is not a plain document id (a slash above all) would make every run's first query throw (query_error for good).
  for (const bad of [{ schemaVersion: 'other', cursor: 'u00001' }, { schemaVersion: own, cursor: 42 }, { schemaVersion: own, cursor: '' },
    { schemaVersion: own }, [{ cursor: 'u00001' }], { schemaVersion: own, cursor: 'u00001/x' }, { schemaVersion: own, cursor: 'a/b' },
    { schemaVersion: own, cursor: '..' }, { schemaVersion: own, cursor: '__u00001__' }, { schemaVersion: own, cursor: 'u' + 'é'.repeat(750) }]) {
    const f = fakeDb(3, bad);
    const r = await quiet(() => S.sweepExpiredCupLeases(f.db, T));
    assert.deepEqual([num(f.log.scanned), r.resumed, r.stoppedBy, f.log.writes], [[0, 1, 2], false, 'end', [{ schemaVersion: own, cursor: null, updatedAtMs: T }]],
      `${JSON.stringify(bad).slice(0, 60)}: treated as no cursor, then rewritten as a good doc`);
    assert.equal((await quiet(() => S.sweepExpiredCupLeases(f.db, T))).resumed, false);
    assert.equal(f.log.writes.length, 1, 'once repaired, the next run writes nothing');
  }
  // A good doc with no cursor (what a finished circle writes) is not rewritten.
  const clean = fakeDb(3, { schemaVersion: own, cursor: null, updatedAtMs: T - 1 });
  assert.deepEqual([(await quiet(() => S.sweepExpiredCupLeases(clean.db, T))).stoppedBy, clean.log.writes.length], ['end', 0]);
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
