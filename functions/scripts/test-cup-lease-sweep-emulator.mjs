// C4.2 cup lease sweep (Pak 2026-12-08 "Yes, add the sweep"), on the Firestore emulator: an expired cup lease (arenaMatches/{uid},
// open: true, past expiresAtMs + grace) is closed by the scheduled sweep with the player's own close, and the account can play again.
// Red on the unfixed tree for the stated reason: there functions/src/arena/cupLeaseSweep.ts is missing, the tick below runs
// nothing, the expired cup lease stays open and the next Arena issue is refused activity_conflict with the fee still spent.
// The sweep reads EVERY open lease in the database, so this file needs its own emulator project (npm run
// test:cup-lease-sweep:emulator): it refuses to start when another file's open lease is present, and deletes its own accounts after
// each test so every count below is exact.
import test, { after, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') || !process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('Loopback demo emulator only; production forbidden');
const { db } = require('../lib/admin.js');
const A = require('../lib/arena/arenaMatchStore.js');
const B = require('../lib/story/tournamentBracketStore.js');
const { advanceArenaBracket } = require('../lib/story/arenaBracket.js');
const P = require('../lib/lib/progression.js');
let S = null;
try { S = require('../lib/arena/cupLeaseSweep.js'); } catch (e) { if (e?.code !== 'MODULE_NOT_FOUND') throw e; }

const TTL = A.ARENA_MATCH_TTL_MS, GRACE = S?.CUP_LEASE_SWEEP_GRACE_MS ?? 600_000, MIN = 60_000;
const T0 = Date.UTC(2026, 11, 9, 9), NOW = T0 + TTL + GRACE + 1;
/** One scheduled run at `now` (the deployed defaults unless overridden). On the unfixed tree: nothing runs (null). */
const tick = (now = NOW, options = {}) => (S ? S.sweepExpiredCupLeases(db, now, options) : Promise.resolve(null));
const MISSING = 'no sweep ran (functions/src/arena/cupLeaseSweep.ts is missing on this tree)';

let serial = 0;
const created = [];
const threshold = (level) => P.calculateExperience(level + 1);
const ace = (level = 21, boostedAttributes = { attack: 2000, defense: 2000, health: 2000, speed: 2000 }) => ({ name: 'ACE', level, experience: 0, nextLevelExp: threshold(level), attributePoints: 0, boostedAttributes });
/** Account ids sort by `tag` first (the sweep pages by document id), then by creation order. */
async function setup(tag, holobots = [ace()]) {
  const uid = `c42_${tag}_${String(serial++).padStart(3, '0')}`;
  created.push(uid);
  await db.doc(`users/${uid}`).set({ holobots, arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 },
    storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false } });
  return uid;
}
const arena = (uid, body, now, options) => A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', ...body }, now, options);
const issue = (uid, extra = {}, now = T0, options) => arena(uid, { operation: 'issue', requestId: `c42_req_${serial++}`, tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', ...extra }, now, options);
const issueCup = (uid, now = T0) => issue(uid, { tournamentId: 'starter' }, now);
const bracket = (uid, operation, matchId, fields = {}, now = T0) => B.transactTournamentBracket(db, uid, { schemaVersion: 'arena-bracket-1', operation, matchId, ...fields }, now);
const paths = (uid, id) => [`users/${uid}`, `arenaMatches/${uid}`, `arenaMatches/${uid}/matches/${id}`, `arenaBrackets/${uid}/brackets/${id}`];
/** The four docs a close touches: user, lease (the account parent), match, bracket. */
async function docs(uid, id) {
  const [user, lease, match, bkt] = await db.getAll(...paths(uid, id).map(p => db.doc(p)));
  return { user: user.data(), lease: lease.data(), match: match.data(), bracket: bkt.data() };
}
/** The twin: the same account put back exactly as it was before the sweep. */
async function restore(uid, id, s) {
  const [u, l, m, b] = paths(uid, id);
  for (const [path, data] of [[u, s.user], [l, s.lease], [m, s.match], [b, s.bracket]]) await (data === undefined ? db.doc(path).delete() : db.doc(path).set(data));
}
/** The account can enter the Arena again (a practice issue). Its failure is the stated reason on the unfixed tree. */
async function nextIssueWorks(uid, label, now = NOW + 10) {
  let refusal;
  try { const i = await issue(uid, {}, now); assert.equal(i.match.state, 'issued'); return i; } catch (e) { if (e instanceof assert.AssertionError) throw e; refusal = e.code ?? String(e); }
  const funds = (await db.doc(`users/${uid}`).get()).data()?.holosTokens;
  assert.fail(`${label}: the expired cup lease still blocks the account: the next Arena issue was refused ${refusal} (holosTokens ${funds}: the cup fee stays spent)`);
}
const ZERO = { scanned: 0, unexpired: 0, expiredNonCup: 0, expiredCups: 0, toRefund: 0, toForfeit: 0, refunded: 0, forfeited: 0, alreadyClosed: 0,
  skipped: 0, refused: 0, malformed: 0, failed: 0, failedCodes: {}, pages: 1, stoppedBy: 'end' };
function expectCounts(r, want, label) {
  assert.ok(r, `${label}: ${MISSING}`);
  assert.deepEqual(r, { event: 'arena_cup_lease_sweep', writes: true, graceMs: GRACE, ...ZERO, ...want }, label);
}
const code = (c) => (e) => e.code === c;
/** A bound cup whose player is alive and damaged after 1 (or, when no seed gives that, 2) host rounds; the bracket seed is pinned
 * in this throwaway fixture (the bracket emulator test's method). */
async function boundDamagedCup(tag) {
  const uid = await setup(tag, [ace(2, { health: 10000, defense: 500 })]);
  const i = await issueCup(uid), id = i.matchId;
  await bracket(uid, 'start', id, {}, T0);
  const ref = db.doc(`arenaBrackets/${uid}/brackets/${id}`), stored = (await ref.get()).data().bracket;
  let pick;
  for (let seed = 0; seed < 200 && !pick; seed++) {
    let b = advanceArenaBracket({ ...stored, seed });
    for (let rounds = 1; rounds <= 2 && !pick; rounds++) {
      if (rounds === 2) { if (!b.playerAlive || b.done) break; b = advanceArenaBracket(b); }
      if (b.playerAlive && !b.done && b.health.player < i.match.entrant.currentHealth) pick = { seed, rounds };
    }
  }
  assert.ok(pick, 'a seed gives a damaged survivor');
  await ref.set({ schemaVersion: 'arena-bracket-1', bracket: { ...stored, seed: pick.seed }, cancelled: false });
  let r;
  for (let n = 0; n < pick.rounds; n++) r = await bracket(uid, 'advance', id, { expectedRound: n }, T0 + 1000 + n);
  assert.ok(r.bracket.playerAlive && !r.bracket.done && r.bracket.health.player < i.match.entrant.currentHealth, 'damaged, alive, bracket open');
  return { uid, id, issued: i, live: r };
}

before(async () => {
  const foreign = await db.collection('arenaMatches').where('open', '==', true).limit(1).get();
  if (!foreign.empty) throw new Error('another file\'s open Arena lease is in this database: run this file in its own emulator project (npm run test:cup-lease-sweep:emulator)');
});
afterEach(async () => {
  for (const uid of created.splice(0)) for (const path of [`arenaMatches/${uid}`, `arenaBrackets/${uid}`, `users/${uid}`]) await db.recursiveDelete(db.doc(path));
});
after(async () => { await db.terminate(); });

test('S1 an expired cup never started: the sweep refunds it exactly as the player\'s own cancel, and the account can enter again', async () => {
  const uid = await setup('s1');
  const i = await issueCup(uid), id = i.matchId, fee = i.match.entryReceipt.amount;
  assert.ok(i.match.tournament && fee > 0 && i.match.expiresAtMs === T0 + TTL);
  const pre = await docs(uid, id);
  assert.equal(pre.user.holosTokens, 1000 - fee);
  const r = await tick();
  const swept = await docs(uid, id);
  await nextIssueWorks(uid, 'S1');
  expectCounts(r, { scanned: 1, expiredCups: 1, toRefund: 1, refunded: 1 }, 'S1 counts');
  assert.deepEqual([swept.lease.open, swept.lease.closedAtMs, swept.match.state], [false, NOW, 'expired']);
  const rc = swept.match.settlementReceipt;
  assert.deepEqual([rc.outcome, rc.refunded, rc.refund.amount, rc.closedAtMs], ['cancelled_before_start', true, fee, NOW]);
  assert.equal(swept.user.holosTokens, 1000, 'the fee is back');
  assert.deepEqual(swept.user.holobotVitals, pre.user.holobotVitals, 'HP untouched');
  // The twin: the same account as it was, closed by the player's own cancel at the same moment, ends byte-for-byte the same.
  await restore(uid, id, pre);
  assert.equal((await arena(uid, { operation: 'cancel', matchId: id }, NOW)).alreadyProcessed, false);
  const own = await docs(uid, id);
  assert.deepEqual({ user: swept.user, lease: swept.lease, match: swept.match }, { user: own.user, lease: own.lease, match: own.match });
});

test('S2 an expired bound cup: the sweep forfeits it at the bracket\'s HP exactly as the player\'s FORFEIT MATCH', async () => {
  const { uid, id, issued } = await boundDamagedCup('s2');
  const pre = await docs(uid, id);
  const r = await tick();
  const swept = await docs(uid, id);
  await nextIssueWorks(uid, 'S2');
  expectCounts(r, { scanned: 1, expiredCups: 1, toForfeit: 1, forfeited: 1 }, 'S2 counts');
  assert.deepEqual([swept.lease.open, swept.match.state, swept.bracket.cancelled], [false, 'expired', true]);
  const rc = swept.match.settlementReceipt;
  assert.deepEqual([rc.outcome, rc.refunded, rc.closedAtMs], ['forfeit', false, NOW]);
  assert.ok(rc.finalVitals.ace.currentHealth < issued.match.entrant.currentHealth, 'written at the bracket\'s damaged HP, not the issue HP');
  assert.deepEqual([swept.user.holosTokens, swept.user.wins, swept.user.losses], [pre.user.holosTokens, pre.user.wins, pre.user.losses], 'fee kept, no win or loss');
  assert.equal(swept.user.holobotVitals.ace.currentHealth, rc.finalVitals.ace.currentHealth);
  await restore(uid, id, pre);
  assert.equal((await bracket(uid, 'cancel', id, {}, NOW)).cancelled, true);
  const own = await docs(uid, id);
  assert.deepEqual({ user: swept.user, lease: swept.lease, match: swept.match, bracket: swept.bracket }, own);
});

test('S3 the grace boundary: nothing at exactly expiresAtMs + grace; 1 ms later the cup closes', async () => {
  const uid = await setup('s3');
  const i = await issueCup(uid), id = i.matchId, exp = i.match.expiresAtMs;
  const pre = await docs(uid, id);
  const r0 = await tick(exp + GRACE);
  assert.deepEqual(await docs(uid, id), pre, 'nothing happens at exactly expiresAtMs + grace');
  if (S) expectCounts(r0, { scanned: 1, unexpired: 1 }, 'S3 at the boundary');
  const r1 = await tick(exp + GRACE + 1);
  assert.equal((await docs(uid, id)).lease.open, false, 'S3: the expired cup lease is still open 1 ms past the grace (nothing closed it)');
  expectCounts(r1, { scanned: 1, expiredCups: 1, toRefund: 1, refunded: 1 }, 'S3 1 ms later');
});

test('S4 idempotent: a second and a third run close nothing and pay nothing again', async () => {
  const uid = await setup('s4');
  const i = await issueCup(uid);
  const r1 = await tick();
  const once = await docs(uid, i.matchId);
  assert.equal(once.lease.open, false, 'S4: the first run left the expired cup lease open');
  const r2 = await tick(), r3 = await tick(NOW + 15 * MIN);
  assert.deepEqual(await docs(uid, i.matchId), once, 'the later runs change nothing');
  assert.equal(once.user.holosTokens, 1000);
  expectCounts(r1, { scanned: 1, expiredCups: 1, toRefund: 1, refunded: 1 }, 'S4 first run');
  expectCounts(r2, {}, 'S4 second run');
  expectCounts(r3, {}, 'S4 third run');
});

test('S5 races, both orders: one refund only; a late player cancel replays the sweep\'s refund receipt', async () => {
  // Player first, then the sweep: the sweep finds nothing open.
  const a = await setup('s5a'), ia = await issueCup(a);
  assert.equal((await arena(a, { operation: 'cancel', matchId: ia.matchId }, NOW)).match.settlementReceipt.refunded, true);
  const ra = await tick();
  assert.equal((await docs(a, ia.matchId)).user.holosTokens, 1000);
  expectCounts(ra, {}, 'S5 player first');
  // Sweep first, then the player: alreadyProcessed with the refund receipt, no second refund.
  const b = await setup('s5b'), ib = await issueCup(b);
  const rb = await tick();
  const late = await arena(b, { operation: 'cancel', matchId: ib.matchId }, NOW + 5);
  assert.equal(late.alreadyProcessed, true, 'S5: the player\'s late cancel was not a replay (the sweep closed nothing)');
  assert.deepEqual([late.match.state, late.match.settlementReceipt.refunded, late.match.settlementReceipt.closedAtMs], ['expired', true, NOW]);
  assert.equal((await docs(b, ib.matchId)).user.holosTokens, 1000);
  expectCounts(rb, { scanned: 1, expiredCups: 1, toRefund: 1, refunded: 1 }, 'S5 sweep first');
});

test('S5 interleaved: the player closes between the sweep\'s read and its close (refund and forfeit); the close re-checks and does nothing', async () => {
  const c = await setup('s5c'), ic = await issueCup(c);
  const d = await boundDamagedCup('s5d');
  const realArena = A.transactArenaMatch, realBracket = B.transactTournamentBracket;
  A.transactArenaMatch = async (...args) => { A.transactArenaMatch = realArena; await realArena(db, c, { schemaVersion: 'arena-match-1', operation: 'cancel', matchId: ic.matchId }, NOW); return realArena(...args); };
  B.transactTournamentBracket = async (...args) => { B.transactTournamentBracket = realBracket; await realBracket(db, d.uid, { schemaVersion: 'arena-bracket-1', operation: 'cancel', matchId: d.id }, NOW); return realBracket(...args); };
  let r;
  try { r = await tick(); } finally { A.transactArenaMatch = realArena; B.transactTournamentBracket = realBracket; }
  const sc = await docs(c, ic.matchId), sd = await docs(d.uid, d.id);
  assert.deepEqual([sc.lease.open, sc.match.state, sc.user.holosTokens], [false, 'expired', 1000], 'one refund');
  assert.deepEqual([sd.lease.open, sd.bracket.cancelled], [false, true]);
  expectCounts(r, { scanned: 2, expiredCups: 2, toRefund: 1, toForfeit: 1, alreadyClosed: 2 }, 'S5 interleaved');
});

test('guard S6: expired NON-cup leases keep today\'s behaviour: untouched by the sweep, counted only', async () => {
  const LIVE_ON = { arenaFightReplay: true, fightChase: true, fightAttrs: true, fightSeed: () => '3e'.repeat(32) };
  const never = await setup('s6a'), i1 = await issue(never);
  const left = await setup('s6b'), i2 = await issue(left);
  await arena(left, { operation: 'start', matchId: i2.matchId }, T0 + 1);
  const live = await setup('s6c'), i3 = await issue(live, { duelSchema: 'duel-receipt-1', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-6' }, T0, LIVE_ON);
  assert.equal(i3.duel.mode, 'input-log');
  await arena(live, { operation: 'start', matchId: i3.matchId }, T0 + 1, LIVE_ON);
  const ids = [[never, i1.matchId], [left, i2.matchId], [live, i3.matchId]];
  const pre = await Promise.all(ids.map(([u, id]) => docs(u, id)));
  const r = await tick();
  assert.deepEqual(await Promise.all(ids.map(([u, id]) => docs(u, id))), pre, 'no non-cup lease is touched');
  if (S) expectCounts(r, { scanned: 3, expiredNonCup: 3 }, 'S6 counts');
  // Today's behaviour, unchanged: legacy leases wait for the player's cancel; a started live match closes as a loss on the next issue.
  await assert.rejects(issue(never, {}, NOW + 10), code('activity_conflict'));
  await assert.rejects(issue(left, {}, NOW + 10), code('activity_conflict'));
  assert.equal((await issue(live, {}, NOW + 10)).match.state, 'issued');
  const closed = (await docs(live, i3.matchId)).match;
  assert.deepEqual([closed.state, closed.settlementReceipt.countedAsLoss], ['expired', true]);
});

test('guard: a live lease (unexpired, or expired but inside the grace) is untouched and still playable', async () => {
  const soon = T0 + TTL - MIN, at = T0 + TTL + 1;
  const a = await setup('g1a'), ia = await issueCup(a, soon);
  const b = await setup('g1b'), ib = await issueCup(b, soon);
  await bracket(b, 'start', ib.matchId, {}, soon);
  const c = await setup('g1c'), ic = await issueCup(c, T0);
  const ids = [[a, ia.matchId], [b, ib.matchId], [c, ic.matchId]];
  const pre = await Promise.all(ids.map(([u, id]) => docs(u, id)));
  const r = await tick(at);
  assert.deepEqual(await Promise.all(ids.map(([u, id]) => docs(u, id))), pre, 'no live lease is touched');
  if (S) expectCounts(r, { scanned: 3, unexpired: 3 }, 'live lease counts');
  assert.equal((await bracket(b, 'advance', ib.matchId, { expectedRound: 0 }, at)).cancelled, false, 'the bound cup still plays');
});

test('S7 bad data is skipped and counted; the rest of the same run still closes', async () => {
  const bad = { schemaVersion: 'arena-healing-1', open: true };
  const m1 = await setup('s7a'); await db.doc(`arenaMatches/${m1}`).set({ ...bad, matchId: 42 });
  const m2 = await setup('s7b'); await db.doc(`arenaMatches/${m2}`).set({ ...bad, matchId: 'm' });
  const m3 = await setup('s7c'); await db.doc(`arenaMatches/${m3}`).set({ ...bad, recordSchemaVersion: 'arena-match-1', matchId: 'am_' + 'e'.repeat(32), issuedAtMs: T0, expiresAtMs: T0 + TTL });
  const noUser = await setup('s7d'), iNoUser = await issueCup(noUser); await db.doc(`users/${noUser}`).delete();
  const done = await boundDamagedCup('s7e');
  const bref = db.doc(`arenaBrackets/${done.uid}/brackets/${done.id}`), bdoc = (await bref.get()).data();
  await bref.set({ ...bdoc, bracket: { ...bdoc.bracket, done: true } });
  const oldActive = await setup('s7f'), iOld = await issueCup(oldActive);
  await db.doc(`arenaMatches/${oldActive}/matches/${iOld.matchId}`).update({ state: 'active', startedAtMs: T0 + 1 });
  const throws = await setup('s7g'), iThrows = await issueCup(throws);
  const good = await setup('s7y'), iGood = await issueCup(good);
  const goodBound = await boundDamagedCup('s7z');
  const untouched = [[m1, 'x'], [m2, 'x'], [m3, 'am_' + 'e'.repeat(32)], [noUser, iNoUser.matchId], [done.uid, done.id], [oldActive, iOld.matchId], [throws, iThrows.matchId]];
  const pre = await Promise.all(untouched.map(([u, id]) => docs(u, id)));
  const real = A.transactArenaMatch;
  A.transactArenaMatch = async (...args) => { if (args[1] === throws) throw new TypeError('injected'); return real(...args); };
  let r;
  try { r = await tick(); } finally { A.transactArenaMatch = real; }
  assert.equal((await docs(good, iGood.matchId)).lease.open, false, 'S7: the good unbound cup after the bad ones is still open');
  assert.equal((await docs(goodBound.uid, goodBound.id)).bracket.cancelled, true, 'S7: the good bound cup after the bad ones is still open');
  assert.deepEqual(await Promise.all(untouched.map(([u, id]) => docs(u, id))), pre, 'every bad account is left as it was');
  expectCounts(r, { scanned: 9, malformed: 3, expiredCups: 6, skipped: 2, toRefund: 3, toForfeit: 1, refused: 1, failed: 1, failedCodes: { TypeError: 1 }, refunded: 1, forfeited: 1 }, 'S7 counts');
});

test('S8 paging: page size 2 closes all 5 expired cups in one run; the page cap and the time budget stop early and the next run finishes', async () => {
  const cups = async (tag, k) => { const out = []; for (let n = 0; n < k; n++) { const uid = await setup(tag); out.push([uid, (await issueCup(uid)).matchId]); } return out; };
  const open = async (list) => (await Promise.all(list.map(([u, id]) => docs(u, id)))).filter(s => s.lease.open).length;
  const five = await cups('s8a', 5);
  const r = await tick(NOW, { pageSize: 2 });
  assert.equal(await open(five), 0, 'S8: expired cups were left open across pages');
  expectCounts(r, { scanned: 5, expiredCups: 5, toRefund: 5, refunded: 5, pages: 3 }, 'S8 page size 2');
  const capped = await cups('s8b', 5);
  const rc = await tick(NOW, { pageSize: 2, maxPages: 2 });
  assert.equal(await open(capped), 1);
  expectCounts(rc, { scanned: 4, expiredCups: 4, toRefund: 4, refunded: 4, pages: 2, stoppedBy: 'page_cap' }, 'S8 page cap');
  expectCounts(await tick(NOW, { pageSize: 2, maxPages: 2 }), { scanned: 1, expiredCups: 1, toRefund: 1, refunded: 1 }, 'S8 next run');
  const slow = await cups('s8c', 3);
  let calls = 0;
  const rb = await tick(NOW, { budgetMs: 1000, clock: () => (calls++ < 2 ? 0 : 5000) });
  assert.equal(await open(slow), 2);
  expectCounts(rb, { scanned: 1, expiredCups: 1, toRefund: 1, refunded: 1, stoppedBy: 'budget' }, 'S8 budget');
  expectCounts(await tick(), { scanned: 2, expiredCups: 2, toRefund: 2, refunded: 2 }, 'S8 budget next run');
  assert.equal(await open([...five, ...capped, ...slow]), 0);
});

test('report-only (writes: false) counts the same closes and writes nothing', async () => {
  const u = await setup('roa'), iu = await issueCup(u);
  const b = await boundDamagedCup('rob');
  const ids = [[u, iu.matchId], [b.uid, b.id]];
  const pre = await Promise.all(ids.map(([x, id]) => docs(x, id)));
  const r = await tick(NOW, { writes: false });
  assert.deepEqual(await Promise.all(ids.map(([x, id]) => docs(x, id))), pre);
  assert.ok(r, MISSING);
  assert.deepEqual(r, { event: 'arena_cup_lease_sweep', writes: false, graceMs: GRACE, ...ZERO, scanned: 2, expiredCups: 2, toRefund: 1, toForfeit: 1 });
});

test('the run logs one line of counts only: no account id, no match id', async () => {
  const uid = await setup('log'), i = await issueCup(uid);
  const lines = [], real = console.info;
  console.info = (...args) => { lines.push(args.join(' ')); };
  try { await tick(); } finally { console.info = real; }
  assert.equal(lines.length, 1, `one log line (${MISSING} when 0)`);
  const line = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(line).sort(), Object.keys({ event: 0, writes: 0, graceMs: 0, ...ZERO }).sort());
  assert.equal(line.refunded, 1);
  assert.ok(!lines[0].includes(uid) && !lines[0].includes(i.matchId) && !lines[0].includes('c42_'), 'no ids in the log');
});
