// A second tap never pays twice: the real callables on the in-memory Firestore double.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);

const db = fakeDb(), plain = db.runTransaction.bind(db);
// What Firestore does and the double does not: transactions on one document run one after another, and a merge keeps the other fields.
let queue = Promise.resolve();
db.runTransaction = (fn) => (queue = queue.catch(() => {}).then(() => plain((tx) => fn({ ...tx,
  set: (ref, data, how) => tx.set(ref, how?.merge ? { ...db.read(ref.path), ...data } : data) }))));
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth: {}, db } };
const load = (path) => Object.values(require(`../lib/${path}.js`)).find((it) => typeof it?.run === 'function');
const me = () => db.read('users/me');
const pilot = (data) => { db.docs.clear(); db.put('users/me', data); };
const call = (fn, data) => fn.run({ auth: { uid: 'me', token: {} }, data });
const refused = (code) => (error) => error.details?.rejectionCode === code;

const useRankSkip = load('progression/useRankSkip'), upgradeSyncStat = load('progression/upgradeSyncStat');
const redeemLegendary = load('progression/redeemLegendaryBlueprint'), assignWildcards = load('growth/assignWildcardBlueprints');
const ace = (more = {}) => [{ name: 'ACE', level: 1, experience: 0, attributePoints: 0, ...more }];

// Undo: the requireShownValue line of one callable.
for (const [name, fn, profile, ask, left, after] of [
  ['Rank Skip', useRankSkip, { rankSkips: 2, holobots: ace() }, { holobotName: 'ACE' }, 'rankSkips', [1, 0]],
  ['Legendary Blueprint, also when it turns into wildcards', redeemLegendary, { legendaryBlueprints: 2, wildcardBlueprints: 0, holobots: ace({ level: 41 }) }, { holobotName: 'ACE' }, 'legendaryBlueprints', [1, 0]],
  ['wildcards', assignWildcards, { wildcardBlueprints: 10 }, { holobotName: 'ACE', amount: 5 }, 'wildcardBlueprints', [5, 0]],
]) test(`${name}: a repeat or a second phone spends nothing, a new wish does`, async () => {
  pilot(profile);
  const expectedLeft = profile[left];
  const taps = await Promise.allSettled([1, 2].map(() => call(fn, { ...ask, expectedLeft })));
  assert.deepEqual(taps.map((tap) => tap.status), ['fulfilled', 'rejected']);
  assert.ok(refused('stale')(taps[1].reason));
  assert.equal(me()[left], after[0]);
  await call(fn, { ...ask, expectedLeft: after[0] });
  assert.equal(me()[left], after[1]);
  // The answer to the last one was lost: "it changed", not "you have none".
  await assert.rejects(call(fn, { ...ask, expectedLeft: after[0] }), refused('stale'));
  // An older build sends no number, or null: as before.
  pilot(profile);
  await call(fn, ask);
  await call(fn, { ...ask, expectedLeft: null });
  assert.equal(me()[left], after[1]);
});

test('Sync Stat: two taps on one number buy one step, the next number buys the next', async () => {
  pilot({ syncPoints: 1000, holobots: ace() });
  const tap = (expectedValue) => call(upgradeSyncStat, { holobotName: 'ACE', stat: 'power', expectedValue });
  const { cost } = await tap(0);
  await assert.rejects(tap(0), refused('stale'));
  assert.deepEqual([me().holobots[0].syncStats.power, me().syncPoints], [1, 1000 - cost]);
  await tap(1);
  await tap(undefined);
  assert.equal(me().holobots[0].syncStats.power, 3);
});

const openGachaPack = load('economy/openGachaPack');
const RECENT = 'vendorPurchases/me/requests/recent';

// Undo: `if (tap.earlier) return tap.earlier;` in openGachaPack.
test('Gacha Pack: one id is one pack, also for two taps at once and for the last ticket', async () => {
  pilot({ gachaTickets: 2 });
  const open = (requestId, packId = 'basic') => call(openGachaPack, { packId, requestId });
  const [first, second] = await Promise.all([open('tap_1'), open('tap_1')]);
  assert.deepEqual([second.items, second.alreadyProcessed], [first.items, true]);
  assert.deepEqual([me().gachaTickets, me().packHistory.length], [1, 1]);
  const last = await open('tap_2');
  assert.deepEqual((await open('tap_2')).items, last.items);
  assert.deepEqual([me().gachaTickets, me().packHistory.length], [0, 2]);
  await assert.rejects(open('tap_2', 'elite'), refused('sequence_conflict'));
  await assert.rejects(open('not an id'), refused('invalid_request'));
  await assert.rejects(open('tap_3'), (error) => error.message === 'Not enough Gacha Tickets.');
});

// Undo: `.slice(0, TAP_RECEIPTS_KEPT)`.
test('receipts: older builds write none, and one document holds the newest 30', async () => {
  pilot({ gachaTickets: 50 });
  for (const data of [{ packId: 'basic' }, { packId: 'basic', requestId: null }]) await call(openGachaPack, data);
  assert.deepEqual([me().gachaTickets, db.docs.has(RECENT)], [48, false]);
  for (let i = 0; i < 40; i += 1) await call(openGachaPack, { packId: 'basic', requestId: `tap_${i}` });
  assert.deepEqual([me().gachaTickets, db.read(RECENT).receipts.length, db.read(RECENT).receipts[0].id], [8, 30, 'tap_39']);
  assert.equal([...db.docs.keys()].length, 2);
});

// Undo: `if (tap.earlier) return tap.earlier;` in one of the two. The item row holds already today (its quantity path).
for (const [name, fn, ask] of [
  ['part', load('economy/purchaseMarketplacePart'), { partId: 'part.combatMask' }],
  ['Booster Pack', load('economy/purchaseMarketplaceBooster'), { packId: 'common' }],
  ['item', load('economy/purchaseMarketplaceItem'), { itemName: 'Arena Pass', quantity: 1 }],
]) test(`${name}: one id is paid once and gets the same answer; a new id is a real second purchase`, async () => {
  pilot({ holosTokens: 1e6, arenaPassses: 0 });
  const first = await call(fn, { ...ask, requestId: 'buy_1' }), spent = 1e6 - me().holosTokens;
  assert.ok(spent > 0);
  const again = await call(fn, { ...ask, requestId: 'buy_1' });
  assert.deepEqual({ ...again, alreadyProcessed: 0 }, { ...first, alreadyProcessed: 0 });
  assert.deepEqual([again.alreadyProcessed, me().holosTokens], [true, 1e6 - spent]);
  await call(fn, { ...ask, requestId: 'buy_2' });
  assert.equal(me().holosTokens, 1e6 - 2 * spent);
});

// A shown number can come round again (one spent, one earned). The id cannot: a repeat gets the first answer, whatever has changed since.
for (const [name, fn, profile, ask, left] of [
  ['Rank Skip', useRankSkip, { rankSkips: 2, holobots: ace() }, { holobotName: 'ACE', expectedLeft: 2 }, 'rankSkips'],
  ['Legendary Blueprint', redeemLegendary, { legendaryBlueprints: 2, wildcardBlueprints: 0, holobots: ace({ level: 41 }) }, { holobotName: 'ACE', expectedLeft: 2 }, 'legendaryBlueprints'],
  ['wildcards', assignWildcards, { wildcardBlueprints: 10 }, { holobotName: 'ACE', amount: 5, expectedLeft: 10 }, 'wildcardBlueprints'],
  ['Sync Stat', upgradeSyncStat, { syncPoints: 1000, holobots: ace() }, { holobotName: 'ACE', stat: 'power', expectedValue: 0 }, 'syncPoints'],
]) test(`${name}: with an id a repeat gets its answer back, also when the number has come round again`, async () => {
  pilot(profile);
  const first = await call(fn, { ...ask, requestId: 'wish_1' }), spent = me()[left];
  assert.ok(spent < profile[left]);
  assert.deepEqual(await call(fn, { ...ask, requestId: 'wish_1' }), { ...first, alreadyProcessed: true }, 'not "stale": it worked');
  assert.equal(me()[left], spent);
  db.put('users/me', { ...me(), [left]: profile[left] });   // earned again
  await call(fn, { ...ask, requestId: 'wish_1' });
  assert.equal(me()[left], profile[left], 'nothing spent');
  await assert.rejects(call(fn, { ...ask, holobotName: 'KUMA', requestId: 'wish_1' }), refused('sequence_conflict'));
});
