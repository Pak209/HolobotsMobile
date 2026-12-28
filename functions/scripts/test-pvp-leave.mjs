// The daily PvP attempt and leaving: free until FIGHT! appears. A duel-rules-10 fight left for free gives its attempt back, once, and comes again
// as the same fight; one that counts keeps it. Fights under the older rules spend it at the issue, as ever.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as H from './lib/live-hosts.mjs';
import { pinFlags, withFlagsAsync } from './lib/flag-env.mjs';
const require = createRequire(import.meta.url);
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js'), { transactPvpDaily } = require('../lib/pvp/pvpDailyStore.js');
pinFlags({ HOLOCITY_RULES_10: '1', HOLOCITY_FIGHT_REPLAY: '1', HOLOCITY_FIGHT_CHASE: '1', HOLOCITY_FIGHT_ATTRS: '1', HOLOCITY_RIVAL_SCALING: undefined, HOLOCITY_REWARDS_79: undefined, HOLOCITY_PVP_REPLAY: undefined, HOLOCITY_BATTLE_IQ: undefined, HOLOCITY_RIVAL_ISSUE_RESOLVER: undefined });
const FIRST = JSON.parse(readFileSync(new URL('./fixtures/stored-fights/duel-rules-10-first.json', import.meta.url)));
const T0 = H.T0, S = 1_000, HOUR = 3_600_000, MIDNIGHT = Date.UTC(2026, 11, 27), log = console.warn; console.warn = () => {}; test.after(() => { console.warn = log; });
async function world(at = T0) {
  const a = H.account(), none = { where: () => none, orderBy: () => none, limit: () => none, select: () => none, get: async () => ({ docs: [] }) }; a.db.collection = () => none;
  const run = a.db.runTransaction.bind(a.db); let queue = Promise.resolve(); a.db.runTransaction = (f) => { const r = queue.then(() => run(f)); queue = r.catch(() => {}); return r; }; // one after the other, as Firestore commits them
  const list = (t) => transactPvpDaily(a.db, a.uid, { operation: 'list' }, t), board = await list(at), ids = board.opponents.map((o) => o.opponentId);
  const issue = (t, k = 0, fightRules = 'duel-rules-10') => transactPvpDaily(a.db, a.uid, { operation: 'issue', opponentId: ids[k], duelInputs: 'duel-inputs-2', ...(fightRules ? { fightRules } : {}) }, t);
  const rival = (c, t) => transactRivalBattle(a.db, a.uid, { schemaVersion: 'rival-battle-3', ...c }, t, () => 0.4);
  const leave = (i, t, free = true) => rival({ operation: 'forfeit', battleId: i.battleId, ...(free ? { leftBeforeFight: true } : {}) }, t), mark = (i, t) => rival({ operation: 'fight_started', battleId: i.battleId }, t);
  const row = async (t, k = 0) => { const o = (await list(t)).opponents.find((x) => x.opponentId === ids[k]); return o && [o.attemptsLeft, o.result]; }, doc = () => a.db.read(`pvpDaily/${a.uid}`), stored = (i) => a.db.read(`rivalBattles/${a.uid}/battles/${i.battleId}`);
  return { ...a, list, ids, issue, rival, leave, mark, row, doc, stored };
}
const seedOf = (i) => i.duel.seed, no = (c) => (e) => e.code === c;

test('left before FIGHT!: the attempt is back, the board offers the fight again, and it is the same fight', async () => {
  const w = await world(), a = await w.issue(T0); assert.deepEqual(await w.row(T0 + S), [0, 'in_progress']);
  const r = await w.leave(a, T0 + 3 * S); assert.equal(r.closedBy, 'left_before_fight'); assert.deepEqual(await w.row(T0 + 4 * S), [1, null]);
  const b = await w.issue(T0 + 5 * S); assert.notEqual(b.battleId, a.battleId); assert.equal(seedOf(b), seedOf(a)); assert.deepEqual(await w.row(T0 + 6 * S), [0, 'in_progress']);
  assert.deepEqual(b.duel.cpu, a.duel.cpu); assert.ok(!JSON.stringify(await w.list(T0 + 6 * S)).includes(seedOf(a)), 'the list does not name it');
});
test('exactly once: the same leave again, late, after the next issue, or from two phones at the same moment', async () => {
  const w = await world(), a = await w.issue(T0); await w.leave(a, T0 + S); const once = H.dump(w.db); assert.equal((await w.leave(a, T0 + 2 * S)).closedBy, 'left_before_fight'); assert.equal(H.dump(w.db), once);
  const b = await w.issue(T0 + 3 * S); await w.leave(a, T0 + 4 * S); assert.deepEqual(await w.row(T0 + 5 * S), [0, 'in_progress']);
  await Promise.all([w.leave(b, T0 + 6 * S), w.leave(b, T0 + 6 * S)]); assert.equal(w.doc().opponents[0].attemptsUsed, 0); assert.deepEqual(w.db.read(`rivalBattles/${w.uid}/ledger/freeLeaves`).days['2026-12-26'], { rival: 2 });
  await w.issue(T0 + 7 * S); await assert.rejects(w.issue(T0 + 8 * S), no('no_attempts_left'));
});
test('after FIGHT! the leave is a loss and the attempt is spent, whatever the leave says; so is a fight that was fought', async () => {
  for (const free of [true, false]) { const w = await world(), a = await w.issue(T0); await w.mark(a, T0 + 4 * S); assert.equal((await w.leave(a, T0 + 5 * S, free)).closedBy, 'forfeit'); assert.deepEqual(await w.row(T0 + 6 * S), [0, 'lost']); await assert.rejects(w.issue(T0 + 7 * S), no('no_attempts_left')); }
  const u = await world(), c = await u.issue(T0); await u.leave(c, T0 + S, false); assert.deepEqual(await u.row(T0 + 2 * S), [0, 'lost']);
  const w = await world(), a = await w.issue(T0); await w.leave(a, T0 + S); const b = await w.issue(T0 + 2 * S); const r = await w.rival({ operation: 'settle', battleId: b.battleId, inputLog: H.idleLog(b) }, T0 + 300 * S); assert.equal(r.didWin, false); assert.deepEqual(await w.row(T0 + 301 * S), [0, 'lost']);
});
test('an app that was closed in the countdown says so later: free three times a day, then it counts', async () => {
  const w = await world(); let t = T0, seed; for (let n = 0; n < 4; n++) { const a = await w.issue(t); seed ??= seedOf(a); assert.equal(seedOf(a), seed); const r = await w.leave(a, t + 60 * S); t += 120 * S; assert.equal(r.closedBy, n < 3 ? 'left_before_fight' : 'forfeit'); assert.deepEqual(await w.row(t - S), n < 3 ? [1, null] : [0, 'lost']); }
});
test('an app that never comes back to it: a fight that ran out without FIGHT! is such a late leave, and the board shows it', async () => {
  const w = await world(), a = await w.issue(T0); assert.deepEqual(await w.row(T0 + 3 * HOUR), [1, null]); assert.equal(w.stored(a).settlement.closedBy, 'left_before_fight'); assert.equal(w.db.read(`rivalBattles/${w.uid}/ledger/freeLeaves`).days['2026-12-26'].late, 1);
  assert.equal(seedOf(await w.issue(T0 + 3 * HOUR + S)), seedOf(a)); assert.equal((await w.leave(a, T0 + 4 * HOUR)).closedBy, 'left_before_fight'); assert.equal(w.doc().opponents[0].attemptsUsed, 1);
  const m = await world(), b = await m.issue(T0); await m.mark(b, T0 + 4 * S); assert.deepEqual(await m.row(T0 + 3 * HOUR), [0, 'lost']); assert.equal(m.stored(b).settlement.closedBy, 'expired');
  const x = await world(), c = await x.issue(T0); x.db.put(`rivalBattles/${x.uid}/ledger/freeLeaves`, { schemaVersion: 'free-leaves-1', days: { '2026-12-26': { rival: 3, late: 3 } } }); assert.deepEqual(await x.row(T0 + 3 * HOUR), [0, 'lost']); assert.equal(x.stored(c).settlement.closedBy, 'expired');
});
test('a fight this server cannot read any more gives the attempt back, without counting a leave', async () => {
  const w = await world(), a = await w.issue(T0), p = `rivalBattles/${w.uid}/battles/${a.battleId}`; w.db.put(p, { ...w.db.read(p), duel: { ...structuredClone(FIRST.rival), rulesId: `duel-rules-10:${a.battleId}` } });
  assert.deepEqual(await w.row(T0 + 60 * S), [1, null]); assert.equal(w.db.read(`rivalBattles/${w.uid}/ledger/freeLeaves`), undefined); assert.equal(seedOf(await w.issue(T0 + 61 * S)), FIRST.rival.seed);
});
test('midnight: the attempt belongs to the day it was taken from; the new day is not touched', async () => {
  const at = MIDNIGHT - 5 * S, w = await world(at), a = await w.issue(at); await w.list(MIDNIGHT + S); const fresh = structuredClone(w.doc()); assert.equal(fresh.day, '2026-12-27');
  assert.equal((await w.leave(a, MIDNIGHT + 2 * S)).closedBy, 'left_before_fight'); assert.deepEqual(w.doc(), fresh); assert.deepEqual((await w.list(MIDNIGHT + 3 * S)).opponents.map((o) => o.attemptsLeft), [1, 1, 1]);
  // the list was not asked for yet: the old one gets it, and is replaced as a whole
  const v = await world(at), b = await v.issue(at); await v.leave(b, MIDNIGHT + 2 * S); assert.deepEqual([v.doc().day, v.doc().opponents[0].attemptsUsed], ['2026-12-26', 0]); await assert.rejects(v.issue(MIDNIGHT + 3 * S), no('list_expired')); assert.deepEqual((await v.list(MIDNIGHT + 4 * S)).opponents.map((o) => o.attemptsLeft), [1, 1, 1]); assert.ok(!('kept' in v.doc().opponents[0]));
});
test('nobody chooses a draw: each opponent keeps his own, street duels keep theirs, and older rules get the kept one too', async () => {
  const w = await world(), a = await w.issue(T0); await w.leave(a, T0 + S); const street = await w.rival({ operation: 'issue', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' }, T0 + 2 * S); assert.notEqual(seedOf(street), seedOf(a)); await w.leave(street, T0 + 3 * S);
  const b = await w.issue(T0 + 4 * S, 1); assert.ok(![seedOf(a), seedOf(street)].includes(seedOf(b))); await w.leave(b, T0 + 5 * S);
  assert.equal(seedOf(await w.issue(T0 + 6 * S, 0, 'duel-rules-9')), seedOf(a)); const s = await world(), c = await s.issue(T0); await s.leave(c, T0 + S); assert.equal(seedOf(await s.issue(T0 + 2 * S, 0, null)), seedOf(c));
  await w.leave(await Promise.resolve({ battleId: w.doc().opponents[0].battleId }), T0 + 7 * S); const again = await w.rival({ operation: 'issue', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' }, T0 + 8 * S); assert.ok(again.duel.seed);
});
test('two issues at the same moment take one attempt; a leave and a result at the same moment close it once', async () => {
  const w = await world(), a = await w.issue(T0); await w.leave(a, T0 + S); const two = await Promise.allSettled([w.issue(T0 + 2 * S), w.issue(T0 + 2 * S)]); assert.deepEqual(two.map((x) => x.status).sort(), ['fulfilled', 'rejected']); assert.equal(w.doc().opponents[0].attemptsUsed, 1);
  const b = two.find((x) => x.status === 'fulfilled').value, inputLog = H.idleLog(b); await Promise.allSettled([w.leave(b, T0 + 9 * S), w.rival({ operation: 'settle', battleId: b.battleId, inputLog }, T0 + 9 * S)]);
  const s = w.stored(b).settlement; assert.deepEqual(await w.row(T0 + 10 * S), s.closedBy === 'left_before_fight' ? [1, null] : [0, 'lost']);
});
for (const on of ['1', undefined]) test(`the older rules spend the attempt at the issue, as ever (switch ${on ? 'on' : 'off'})`, () => withFlagsAsync({ HOLOCITY_RULES_10: on }, async () => {
  for (const rules of ['duel-rules-6', 'duel-rules-8', 'duel-rules-9', null]) { const w = await world(), a = await w.issue(T0, 0, rules); assert.equal((await w.leave(a, T0 + 5 * S)).closedBy, 'left_before_fight'); assert.deepEqual(await w.row(T0 + 6 * S), [0, 'in_progress'], String(rules)); await assert.rejects(w.issue(T0 + 7 * S, 0, rules), no('no_attempts_left')); }
  const x = await world(), a = await x.issue(T0, 0, 'duel-rules-9'), before = H.dump(x.db); await x.list(T0 + 3 * HOUR); assert.equal(H.dump(x.db), before, 'looking at the board closes nothing');
}));
test('a fight issued before the switch went off is left by its own rule', async () => {
  const w = await world(), a = await w.issue(T0); await withFlagsAsync({ HOLOCITY_RULES_10: undefined }, async () => { await w.leave(a, T0 + 3 * S); assert.deepEqual(await w.row(T0 + 4 * S), [1, null]); assert.ok(await w.issue(T0 + 5 * S, 0, 'duel-rules-9')); });
});
