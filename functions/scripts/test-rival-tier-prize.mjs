// b78: a new Arena tier (every 10 counted rival wins) pays 1 Medium Buddy Unit, a new rank name 1 more, once per tier and pilot for good.
// Pure ladder rules plus the real rival store on the in-memory Firestore double.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const L = require('../lib/lib/rivalLadder.js');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');

const T = Date.UTC(2026, 11, 24, 12), TODAY = '2026-12-24', FIELD = 'rivalTierPrized';
const RANK = { 2: 'challenger', 4: 'elite', 7: 'legend' };
const PRIZE = tier => ({ tier, buddyUnitTierGranted: 'buddy_medium', buddyUnitsGranted: RANK[tier] ? 2 : 1, ...(RANK[tier] ? { newRank: RANK[tier] } : {}) });
const units = (light, medium = 0, heavy = 0) => ({ light, medium, heavy });
let serial = 0;

// ---- pure ----
const pilot = (over = {}) => ({ buddyUnits: units(0), rivalWins: 9, rivalRewardDay: TODAY, ...over });
function play(p, didWin = true, { source, withheld, version } = {}) {
  const id = `rb_${serial++}`;
  const i = L.issueRivalBattle(p, T - L.RIVAL_MIN_WIN_MS, id, () => 0.4);
  if (source) i.battle.source = source;
  const s = L.settleRivalBattle(p, i.battle, id, didWin, T, undefined, [], undefined, withheld);
  Object.assign(p, structuredClone(s.userUpdates));
  return { id, battle: { ...i.battle, ...s.battleUpdates }, reply: s.reply, updates: s.userUpdates, wire: v => L.rivalReplyForVersion(s.reply, v) };
}

test('the tenth win pays 1 Medium Unit; the ninth and the eleventh pay none', () => {
  const p = pilot({ rivalWins: 8 });
  assert.equal(play(p).reply.tierPrize, undefined); assert.deepEqual(p.buddyUnits, units(0));
  const r = play(p);
  assert.deepEqual([r.reply.tierBefore, r.reply.tierAfter], [0, 1]);
  assert.deepEqual(r.reply.tierPrize, PRIZE(1)); assert.deepEqual(p.buddyUnits, units(0, 1)); assert.deepEqual(r.reply.status.buddyUnits, units(0, 1));
  assert.equal(p[FIELD], 1);
  assert.equal(play(p).reply.tierPrize, undefined); assert.deepEqual(p.buddyUnits, units(0, 1));
});

test('every tier pays its own prize, a new rank name 1 more: 120 wins from nothing = 12 + 3 Medium Units', () => {
  const p = pilot({ rivalWins: 0 });
  const paid = [];
  for (let i = 0; i < 120; i++) { const r = play(p); if (r.reply.tierPrize) { assert.deepEqual(r.reply.tierPrize, PRIZE(r.reply.tierPrize.tier)); paid.push([p.rivalWins, r.reply.tierPrize.buddyUnitsGranted, r.reply.tierPrize.newRank]); } }
  assert.deepEqual(paid, [[10, 1, undefined], [20, 2, 'challenger'], [30, 1, undefined], [40, 2, 'elite'], [50, 1, undefined], [60, 1, undefined], [70, 2, 'legend'],
    [80, 1, undefined], [90, 1, undefined], [100, 1, undefined], [110, 1, undefined], [120, 1, undefined]]);
  assert.deepEqual(p.buddyUnits, units(0, 15));
});

test('the daily Light Unit and the tier prize are both paid by one win, and the daily fields keep their old meaning', () => {
  const p = pilot({ rivalRewardDay: '2026-12-23', buddyUnits: units(2, 1, 1) });
  const r = play(p);
  assert.deepEqual(p.buddyUnits, units(3, 2, 1));
  assert.deepEqual([r.reply.buddyUnitsGranted, r.reply.buddyUnitTierGranted], [1, 'buddy_light']); assert.deepEqual(r.reply.tierPrize, PRIZE(1));
});

test('a loss, a Holos-only battle and a win over the daily pay limit pay no prize; the next counted win still pays it', () => {
  const p = pilot();
  assert.equal(play(p, false).reply.tierPrize, undefined);
  assert.equal(play(p, true, { source: L.PVP_ASYNC_SOURCE }).reply.tierPrize, undefined);
  const capped = play(p, true, { withheld: 'daily_cap' });
  assert.equal(capped.reply.tierPrize, undefined); assert.equal(capped.reply.tierAfter, 0, 'a capped win counts no win, so no tier is reached on it');
  assert.equal(p.rivalWins, 9); assert.equal(p[FIELD], undefined); assert.deepEqual(p.buddyUnits, units(0));
  assert.deepEqual(play(p).reply.tierPrize, PRIZE(1));
});

test('a pilot who already holds tiers gets nothing for them, only for the next new one', () => {
  const p = pilot({ rivalWins: 35 });
  assert.equal(play(p).reply.tierPrize, undefined); assert.deepEqual(p.buddyUnits, units(0));
  assert.equal(p[FIELD], 3, 'the tiers held before the prize existed are noted as done');
  p.rivalWins = 39;
  assert.deepEqual(play(p).reply.tierPrize, PRIZE(4)); assert.deepEqual(p.buddyUnits, units(0, 2));
});

test('win count lowered and climbed again: a tier already paid or already held never pays a second time', () => {
  const p = pilot({ rivalWins: 19 });
  assert.deepEqual(play(p).reply.tierPrize, PRIZE(2));
  p.rivalWins = 9;
  for (let i = 0; i < 20; i++) assert.equal(play(p).reply.tierPrize, undefined, `win ${p.rivalWins}`);
  assert.equal(p.rivalWins, 29); assert.equal(p[FIELD], 2); assert.deepEqual(p.buddyUnits, units(0, 2));
  assert.deepEqual(play(p).reply.tierPrize, PRIZE(3));
});

test('an unreadable prize note pays nothing and never blocks the settle', () => {
  for (const bad of [null, 'x', -1, 1.5, {}]) {
    const p = pilot({ [FIELD]: bad });
    const r = play(p);
    assert.equal(r.reply.didWin, true); assert.equal(p.rivalWins, 10); assert.equal(r.reply.tierPrize, undefined);
    assert.deepEqual(p.buddyUnits, units(0)); assert.deepEqual(p[FIELD], bad);
  }
});

test('wire: tierPrize is an optional rival-battle-3 field; the two older reply versions keep their exact keys', () => {
  const plain = play(pilot({ rivalWins: 3 })), prize = play(pilot());
  assert.equal('tierPrize' in plain.wire('rival-battle-3'), false); assert.deepEqual(prize.wire('rival-battle-3').tierPrize, PRIZE(1));
  for (const v of ['rival-battle-1', 'rival-battle-2']) assert.deepEqual(Object.keys(prize.wire(v)).sort(), Object.keys(plain.wire(v)).sort(), v);
});

// ---- the real store ----
/** The double with optimistic transactions: a transaction whose reads changed before its commit runs again, as Firestore does. */
function contendedDb() {
  const db = fakeDb({ now: T });
  const run = db.runTransaction.bind(db);
  let retries = 0;
  const seen = path => JSON.stringify(db.docs.get(path)?.data);
  db.runTransaction = async fn => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const STALE = new Error('stale');
      try {
        return await run(async tx => {
          const reads = new Map();
          const get = tx.get.bind(tx);
          tx.get = async ref => { if (ref.kind === 'doc' && !reads.has(ref.path)) reads.set(ref.path, seen(ref.path)); return get(ref); };
          const out = await fn(tx);
          await new Promise(r => setImmediate(r));   // let every parallel transaction finish its reads
          for (const [path, value] of reads) if (seen(path) !== value) throw STALE;
          return out;
        });
      } catch (e) { if (e !== STALE) throw e; retries++; }
    }
    throw new Error('too much contention');
  };
  return Object.assign(db, { retries: () => retries });
}
function world(over = {}, db = fakeDb({ now: T })) {
  const uid = `prize_${serial++}`;
  db.put(`users/${uid}`, { holobots: [{ name: 'ACE', level: 20, experience: 40000, nextLevelExp: 44100, attributePoints: 0 }], holosTokens: 0,
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, ...pilot(over) });
  const call = (data, now) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', ...data }, now, () => 0.4, { fightReplay: false, issueLegacy: true, allowLegacySettlement: true, battleIq: true });
  const settle = (battleId, now = T + L.RIVAL_MIN_WIN_MS) => call({ operation: 'settle', battleId, didWin: true }, now);
  return { db, uid, call, settle, issue: (now = T) => call({ operation: 'issue' }, now), user: () => db.read(`users/${uid}`) };
}

test('store: the prize is written with the settle; a resent settle replays the same prize and pays nothing', async () => {
  const w = world();
  const { battleId } = await w.issue();
  const first = await w.settle(battleId);
  assert.deepEqual(first.tierPrize, PRIZE(1)); assert.deepEqual(w.user().buddyUnits, units(0, 1)); assert.equal(w.user()[FIELD], 1);
  assert.deepEqual(w.db.read(`rivalBattles/${w.uid}/battles/${battleId}`).settlement.tierPrize, PRIZE(1));
  const after = structuredClone(w.user());
  const again = await w.settle(battleId, T + L.RIVAL_MIN_WIN_MS + 5000);
  assert.equal(again.alreadyProcessed, true); assert.deepEqual(again.tierPrize, PRIZE(1)); assert.deepEqual(w.user(), after);
});

test('store: the same battle settled three times at once pays one prize', async () => {
  const w = world({}, contendedDb());
  const { battleId } = await w.issue();
  const replies = await Promise.all([1, 2, 3].map(() => w.settle(battleId)));
  assert.ok(w.db.retries() > 0, 'control: the transactions really collided');
  assert.equal(replies.filter(r => !r.alreadyProcessed).length, 1); assert.equal(w.user().rivalWins, 10); assert.deepEqual(w.user().buddyUnits, units(0, 1));
});

test('store: two open battles won at once across the tier line pay one prize', async () => {
  const w = world({ rivalWins: 9 }, contendedDb());
  const a = await w.issue(), b = await w.issue();
  const replies = await Promise.all([w.settle(a.battleId), w.settle(b.battleId)]);
  assert.ok(w.db.retries() > 0, 'control: the transactions really collided');
  assert.equal(w.user().rivalWins, 11); assert.equal(replies.filter(r => r.tierPrize).length, 1); assert.deepEqual(w.user().buddyUnits, units(0, 1));
});

test('store: the win over the daily pay limit leaves the prize for the next paid win', async () => {
  const w = world();
  w.db.put(`rivalBattles/${w.uid}/ledger/legacyPayouts`, { schemaVersion: 'legacy-payouts-1', day: TODAY, rivalWins: 60, rivalLosses: 0, zoneRuns: 0, zoneKits: 0 });
  const one = await w.settle((await w.issue()).battleId);
  assert.equal(one.payoutWithheld, 'daily_cap'); assert.equal(one.tierPrize, undefined); assert.equal(w.user().rivalWins, 9); assert.deepEqual(w.user().buddyUnits, units(0));
  const next = T + 86_400_000;
  const two = await w.settle((await w.issue(next)).battleId, next + L.RIVAL_MIN_WIN_MS);
  assert.deepEqual(two.tierPrize, PRIZE(1)); assert.equal(w.user().buddyUnits.medium, 1);
});

test('store: a settle that reaches a new tier logs one line without ids: paid true, or paid false when the note is unreadable; a replay logs none', async () => {
  for (const [over, paid] of [[{}, true], [{ [FIELD]: 'x' }, false]]) {
    const w = world(over), { battleId } = await w.issue(), lines = [], info = console.info;
    console.info = line => lines.push(String(line));
    try { await w.settle(battleId); await w.settle(battleId, T + L.RIVAL_MIN_WIN_MS + 5000); } finally { console.info = info; }
    assert.deepEqual(lines.filter(l => l.includes('rival_tier_prize')).map(l => JSON.parse(l)), [{ event: 'rival_tier_prize', tier: 1, paid }]);
  }
});

test('store: no tier line for a win inside a tier or over the daily pay limit; one line when the transaction ran more than once', async () => {
  const lines = [], info = console.info; console.info = line => lines.push(String(line));
  const said = () => lines.filter(l => l.includes('rival_tier_prize')).length;
  try {
    const inside = world({ rivalWins: 3 }); await inside.settle((await inside.issue()).battleId); assert.equal(said(), 0);
    const capped = world(); capped.db.put(`rivalBattles/${capped.uid}/ledger/legacyPayouts`, { schemaVersion: 'legacy-payouts-1', day: TODAY, rivalWins: 60, rivalLosses: 0, zoneRuns: 0, zoneKits: 0 });
    assert.equal((await capped.settle((await capped.issue()).battleId)).payoutWithheld, 'daily_cap'); assert.equal(said(), 0);
    const w = world({}, contendedDb()), { battleId } = await w.issue();
    await Promise.all([1, 2, 3].map(() => w.settle(battleId))); assert.ok(w.db.retries() > 0, 'control'); assert.equal(said(), 1);
  } finally { console.info = info; }
});
