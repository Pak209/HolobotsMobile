// rewards-79: every number of the set, on the real callables and stores over the in-memory Firestore double. With the switch off each of
// them is today's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
import { withFlagsAsync } from './lib/flag-env.mjs';
import { HOSTS, idleLog, rushLog, T0 } from './lib/live-hosts.mjs';
const require = createRequire(import.meta.url), DAY = 86_400_000;
const db = fakeDb(), plain = db.runTransaction.bind(db);
db.runTransaction = (fn) => plain((tx) => fn({ ...tx, set: (ref, data, how) => tx.set(ref, how?.merge ? { ...db.read(ref.path), ...data } : data) }));
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth: {}, db } };
const load = (path) => Object.values(require(`../lib/${path}.js`)).find((it) => typeof it?.run === 'function');
const call = (fn, data) => fn.run({ auth: { uid: 'me', token: {} }, data }), me = () => db.read('users/me');
/** An account whose document is `days` old. */
const pilot = (data, days = 30) => { db.docs.clear(); db.put('users/me', data, Date.now() - days * DAY); };
const refused = (code, more = () => true) => (e) => { assert.equal(e.details?.rejectionCode, code, e.message); return more(e); };
const on = (f) => withFlagsAsync({ HOLOCITY_REWARDS_79: '1' }, f), off = (f) => withFlagsAsync({ HOLOCITY_REWARDS_79: undefined }, f);
const R = require('../lib/lib/rewards79.js'), P = require('../lib/lib/progression.js');
const bot = (level, more = {}) => ({ name: 'ACE', level, experience: level === 1 ? 0 : P.calculateExperience(level), nextLevelExp: P.calculateExperience(level + 1), attributePoints: 0, boostedAttributes: {}, rank: P.getHolobotRank(level), ...more });

test('the switch: only exactly "1"; the numbers stand in one place', () => {
  for (const v of [undefined, '0', 'true']) assert.equal(R.rewards79Enabled({ HOLOCITY_REWARDS_79: v }), false); assert.equal(R.rewards79Enabled({ HOLOCITY_REWARDS_79: '1' }), true);
  assert.deepEqual(JSON.parse(JSON.stringify(R.REWARDS_79)), {
    arena: { firstWinBlueprints: 2, winBlueprints: 1 }, cupBlueprints: { starter: 10, champion: 10, rare: 20 }, rankPriceHolos: { Common: 0, Champion: 200, Rare: 800, Elite: 2000, Legendary: 4000 },
    questExp: { forest_patrol: 50, cave_exploration: 80, factory_raid: 120, desert_expedition: 180, abandoned_fortress: 250 }, packBoosters: { common: 0, rare: 0, epic: 1, legendary: 1 }, expTopTier: 3,
    fullPayWinsPerDay: 12, laterWinHolos: 25, rankSkip: { priceHolos: 4000, everyDays: 7, fromAccountDay: 8 }, wildcardPack: { amount: 8, weeklyHolos: 300, dailyHolos: 2500 }, wildSureWin: 2 });
});

// ---- the rank jump
const mint = load('progression/mintHolobot'), rankUp = load('progression/upgradeHolobotRank'), useSkip = load('progression/useRankSkip'), legendary = load('progression/redeemLegendaryBlueprint');
const JUMPS = [['Champion', 11, 10, 200], ['Rare', 21, 20, 800], ['Elite', 31, 40, 2000], ['Legendary', 41, 80, 4000]];
for (const [tierLabel, level, blueprints, price] of JUMPS) for (const [road, fn, holobots] of [['a rank jump', rankUp, [bot(5)]], ['a Holobot made at that rank', mint, []]]) test(`${road} to ${tierLabel}: ${price} Holos, and it starts with the EXP of level ${level}`, () => on(async () => {
  const ask = { holobotName: 'ACE', tierLabel, expectedHolos: price }, start = { blueprints: { ace: blueprints + 1 }, holosTokens: price + 7, holobots };
  pilot({ ...start, holosTokens: price - 1 }); const before = structuredClone(me());
  await assert.rejects(call(fn, ask), refused('not_enough_holos', (e) => e.message.includes(price.toLocaleString('en-US')) && e.details.price === price)); assert.deepEqual(me(), before);
  pilot(start); await assert.rejects(call(fn, { ...ask, expectedHolos: price - 1 }), refused('price_changed', (e) => e.details.price === price)); assert.deepEqual(me().holosTokens, price + 7);
  const r = await call(fn, ask); assert.deepEqual([r.startLevel, r.holosSpent, me().holosTokens, me().blueprints.ace], [level, price, 7, 1]);
  const h = me().holobots[0]; assert.deepEqual([h.level, h.experience, h.nextLevelExp], [level, P.calculateExperience(level), P.calculateExperience(level + 1)]);
}));

test('an app that does not name the price is told it and nothing is taken; a Common Holobot costs none', () => on(async () => {
  pilot({ blueprints: { ace: 20 }, holosTokens: 5000, holobots: [bot(5)] }); const before = structuredClone(me());
  await assert.rejects(call(rankUp, { holobotName: 'ACE', tierLabel: 'Rare' }), refused('app_update_needed', (e) => e.message === 'This rank now costs 800 Holos. Update the app to buy it.')); assert.deepEqual(me(), before);
  pilot({ blueprints: { ace: 5 }, holosTokens: 0, holobots: [] }); assert.deepEqual(await call(mint, { holobotName: 'ACE', tierLabel: 'Common' }), { startLevel: 1 }); assert.equal(me().holobots[0].experience, 0);
}));

test('a Rank Skip and a Legendary Blueprint cost no Holos, and keep the EXP too, also for a new Holobot', () => on(async () => {
  pilot({ rankSkips: 1, holosTokens: 0, holobots: [bot(12)] }); await call(useSkip, { holobotName: 'ACE' }); assert.deepEqual([me().holobots[0].level, me().holobots[0].experience], [21, 44_100]);
  for (const holobots of [[bot(12)], []]) { pilot({ legendaryBlueprints: 1, holosTokens: 0, holobots }); await call(legendary, { holobotName: 'ACE' }); assert.deepEqual([me().holobots[0].level, me().holobots[0].experience, me().holosTokens], [41, 168_100, 0]); }
}));

test('off: a jump costs nothing, whatever the app says, and starts at EXP 0', () => off(async () => {
  pilot({ blueprints: { ace: 20 }, holosTokens: 5, holobots: [bot(5)] }); assert.deepEqual(await call(rankUp, { holobotName: 'ACE', tierLabel: 'Rare' }), { startLevel: 21 }); assert.deepEqual([me().holobots[0].experience, me().holosTokens], [0, 5]);
}));

// ---- the gift
const Rep = require('../lib/lib/holobotRecordRepair.js'), Award = require('../lib/lib/battleProgression.js');
test('a Holobot that jumped before gets the EXP its level starts with, once, and nobody loses any', () => on(async () => {
  const jumped = bot(21, { experience: 500 }), fine = { ...bot(12), name: 'KUMA', experience: P.calculateExperience(12) + 40 }, young = { ...bot(1), name: 'HARE', experience: 150 };
  const read = Rep.catchUpHolobotLevels([jumped, fine, young]); assert.deepEqual(read.holobots.map((h) => h.experience), [44_100, fine.experience, 150]); assert.deepEqual(read.changes.map((c) => [c.path, c.before, c.after]), [['holobots.ace.experience', 500, 44_100]]);
  assert.equal(Rep.catchUpHolobotLevels(read.holobots).holobots, undefined, 'a second read changes nothing');
  assert.deepEqual([read.holobots[0].level, read.holobots[0].attributePoints], [21, 0], 'no level and no point comes with it');
  // also without an account read: the next award starts from there, on every road that gives EXP
  assert.equal(P.applyHolobotExperience(jumped, 95).experience, 44_195);
  const a = Award.awardBattleExperienceRaw({ holobots: [jumped] }, ['ace'], { kind: 'rival', tier: 0, didWin: true }, 0); assert.deepEqual([a.progression[0].expGained, a.holobots[0].experience, a.holobots[0].level], [95, 44_195, 21]);
  assert.equal(Rep.repairHolobotProgression(jumped).holobot.experience, 44_100);
}));
test('off: no gift', () => off(async () => { const h = bot(21, { experience: 500 }); assert.equal(Rep.catchUpHolobotLevels([h]).holobots, undefined); assert.equal(P.applyHolobotExperience(h, 95).experience, 595); }));

// ---- the Arena and the cups
const A = require('../lib/arena/arenaMatchStore.js');
const arena = { arenaFightReplay: true, fightChase: true, fightAttrs: true };
async function arenaWin(w, n, at, tierId = 'rookie', opponentName = 'HARE') {
  const go = (c, t) => A.transactArenaMatch(w.db, w.uid, { schemaVersion: 'arena-match-1', ...c }, t, arena);
  const i = await go({ operation: 'issue', requestId: `req_rewards_${n}`, tierId, paymentMethod: 'tokens', holobotId: 'ace', opponentName }, at);
  await go({ operation: 'start', matchId: i.matchId }, at + 1_000);
  const r = await go({ operation: 'settle', matchId: i.matchId, playerFinalHealth: 5, opponentFinalHealth: 0, combosCompleted: 0, perfectDefenses: 0 }, at + 120_000);
  w.db.put(`users/${w.uid}`, { ...w.user(), holobotVitals: {} }); // rested for the next one
  A.readArenaMatchRecord(w.db.read(`arenaMatches/${w.uid}/matches/${i.matchId}`), i.matchId); // the strict reader takes it
  return { quoted: i.match.rules.blueprints, paid: r.match.settlementReceipt.settlement.blueprints.amount, rules: r.match.rules.blueprints };
}
const rich = () => HOSTS.arena('duel-rules-9', { holosTokens: 100_000 }).then(async (w) => { await w.leave(w.from + 1_000, true); return w; });
test('Arena: 2 blueprints for the first win of a day, then 1, on every tier; the next day 2 again', () => on(async () => {
  const w = await rich();
  assert.deepEqual(await arenaWin(w, 1, T0 + 600_000), { quoted: 1, paid: 2, rules: 2 }); assert.equal(w.user().blueprints.hare, 2);
  assert.deepEqual(await arenaWin(w, 2, T0 + 900_000, 'legend', 'WOLF'), { quoted: 1, paid: 1, rules: 1 });
  assert.equal((await arenaWin(w, 3, T0 + DAY)).paid, 2);
}));
test('Arena: a match that was open when the numbers changed pays what it said; off: 5', async () => {
  const w = await off(rich); assert.equal((await off(() => arenaWin(w, 1, T0 + 600_000))).paid, 5);
  const go = (c, t) => A.transactArenaMatch(w.db, w.uid, { schemaVersion: 'arena-match-1', ...c }, t, arena), at = T0 + 900_000;
  const i = await off(() => go({ operation: 'issue', requestId: 'req_open_1', tierId: 'legend', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'WOLF' }, at)); await go({ operation: 'start', matchId: i.matchId }, at + 1_000);
  const r = await on(() => go({ operation: 'settle', matchId: i.matchId, playerFinalHealth: 5, opponentFinalHealth: 0, combosCompleted: 0, perfectDefenses: 0 }, at + 120_000)); assert.equal(r.match.settlementReceipt.settlement.blueprints.amount, 20);
});
test('cups: 10 / 10 / 20 blueprints, their Holos as before; a cup paid for before the change keeps its prize', () => {
  const C = require('../lib/lib/cupRewards.js');
  for (const [cup, now, before, holos] of [['starter', 10, 15, 750], ['champion', 10, 25, 1500], ['rare', 20, 30, 3000]]) for (const [rewards79, n] of [[true, now], [false, before]]) {
    const r = C.applyCupPrize({ holosTokens: 0, blueprints: {}, buddyUnits: { light: 0, medium: 0, heavy: 0 } }, cup, 'ace', 'am_x', 0, rewards79); assert.deepEqual([r.receipt.blueprints, r.receipt.holos, r.userUpdates.blueprints.ace], [n, holos, n]); }
});
test('a whole automatic cup pays the new prize when it was entered under the new numbers, the old one when it was entered before', async () => {
  const BR = require('../lib/story/tournamentBracketStore.js');
  for (const [entry, settle, prize] of [[on, on, 10], [off, on, 15], [on, off, 10]]) for (let tries = 0; ; tries++) {
    const w = await rich(), go = (c, t) => BR.transactTournamentBracket(w.db, w.uid, { schemaVersion: 'arena-bracket-1', ...c }, t, { createSeed: () => tries });
    const { matchId } = await entry(() => A.transactArenaMatch(w.db, w.uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: 'req_cup_1', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', tournamentId: 'starter' }, T0 + 600_000));
    let r = await go({ operation: 'start', matchId }, T0 + 601_000); while (r.bracket.playerAlive && !r.bracket.done) r = await settle(() => go({ operation: 'advance', matchId, expectedRound: r.bracket.round, prizeSchema: 'cup-prize-1' }, T0 + 602_000));
    if (!r.bracket.playerAlive) { assert.ok(tries < 40); continue; }
    assert.equal(r.cupPrize.blueprints, prize); break;
  }
});

// ---- EXP
test('a win is worth no more EXP above tier 3, on every road; off: it grows on', async () => {
  const B = require('../lib/lib/missionBoard.js'), exp = (tier) => Award.awardBattleExperienceRaw({ holobots: [bot(12)] }, ['ace'], { kind: 'rival', tier, didWin: true }, 0).tableExp;
  await on(async () => { assert.deepEqual([exp(2), exp(3), exp(4), exp(30)], [180, 223, 223, 223]); assert.equal(B.missionBoardExp(9), 223); });
  await off(async () => { assert.deepEqual([exp(3), exp(4)], [223, 266]); assert.equal(B.missionBoardExp(4), 266); });
});
const startQuest = load('progression/startQuestRun'), claimQuest = load('progression/claimQuestRun');
test('quests: 50 / 80 / 120 / 180 / 250 EXP; one that was started before pays what it showed, also when asked again', async () => {
  const strong = () => bot(60, { experience: P.calculateExperience(60) }), random = Math.random; Math.random = () => 0;
  try { for (const [questId, now, before] of [['forest_patrol', 50, 50], ['cave_exploration', 80, 120], ['factory_raid', 120, 250], ['desert_expedition', 180, 500], ['abandoned_fortress', 250, 1000]]) for (const [start, pays] of [[on, now], [off, before]]) {
    pilot({ dailyEnergy: 100, holobots: [strong()], rewardSystem: {} }); const { questRun } = await start(() => call(startQuest, { questId, holobotName: 'ACE', requestId: 'req_quest_1' }));
    assert.equal(me().rewardSystem.activeQuests[0].rewards.exp, pays, 'what the quest list shows');
    const u = structuredClone(me()), t = u.progressionTimers.quests[questRun.id]; t.startedAtMs -= DAY; t.endsAtMs -= DAY; db.put('users/me', u);
    const claim = () => (start === on ? off : on)(() => call(claimQuest, { questRunId: questRun.id })), r = await claim(); // the switch has moved in between
    assert.deepEqual([r.rewards.exp, me().holobots[0].experience - P.calculateExperience(60)], [pays, pays], questId); const again = await claim(); assert.deepEqual([again.alreadyProcessed, again.rewards.exp], [true, pays]);
  } } finally { Math.random = random; }
});
test('packs: an EXP Booster only from an epic or legendary drop, one of it; a common or rare one is an Energy Refill', async () => {
  const E = require('../lib/lib/economy.js'), drop = (rarity) => { const roll = { common: 0.1, rare: 0.5, epic: 0.8, legendary: 0.99 }[rarity], at = (E.GACHA_ITEM_LABELS.indexOf('EXP Booster') + 0.5) / E.GACHA_ITEM_LABELS.length, dice = [0.5, roll, at]; let n = 0; return E.buildPackRewards('basic', () => dice[n++ % 3])[0]; };
  const seen = () => ['common', 'rare', 'epic', 'legendary'].map((r) => { const d = drop(r); assert.equal(d.rarity, r); return [d.label, d.grant.key, d.grant.amount]; });
  await on(async () => assert.deepEqual(seen(), [['Energy Refill', 'energy_refills', 1], ['Energy Refill', 'energy_refills', 1], ['EXP Booster', 'exp_boosters', 1], ['EXP Booster', 'exp_boosters', 1]]));
  await off(async () => assert.deepEqual(seen().map((d) => d[2]), [1, 1, 2, 3]));
});

// ---- Holos for wins
const Rival = require('../lib/rival/rivalBattleStore.js'), Zone = require('../lib/holozone/holoZoneStore.js');
const COUNT = (w) => w.db.read(`rivalBattles/${w.uid}/ledger/dailyWins`);
test('the 13th win of a day pays 25 Holos, rivals, the Guild Court and HoloZones counted together; a loss and the next day do not count', () => on(async () => {
  const w = await HOSTS.rival('duel-rules-9'); let paid = (await w.settle(rushLog(w.duel), w.from + 100_000)).holosGranted; assert.equal(paid, 200, 'the first live win of the day is doubled'); assert.deepEqual(COUNT(w), { schemaVersion: 'daily-wins-1', day: '2026-12-26', wins: 1 });
  let t = w.from + 100_000, n = 0; const zone = (c, at) => Zone.transactHoloZoneRun(w.db, w.uid, { schemaVersion: 'holozone-run-2', ...c }, at, undefined, {});
  const run = async (kills) => { t += 3 * 60_000 + 1; n++; const i = await zone({ operation: 'issue', zoneId: 'neonforest' }, t); t += 90_000; return (await zone({ operation: 'settle', runId: i.runId, kills, bossDefeated: false, fielded: ['ace'] }, t)).holosGranted; };
  const got = []; for (let k = 0; k < 11; k++) got.push(await run(1)); assert.deepEqual(got, Array(11).fill(100)); assert.equal(COUNT(w).wins, 12);
  assert.equal(await run(1), 25); assert.equal(await run(0), 0, 'a visit without a win'); assert.equal(COUNT(w).wins, 13);
  const late = await w.again(t + 1_000), claim = (i, at) => Rival.transactRivalBattle(w.db, w.uid, { schemaVersion: 'rival-battle-3', operation: 'settle', battleId: i.battleId, inputLog: rushLog(i.duel) }, at, () => 0.4, { fightReplay: true, issueLegacy: false, allowLegacySettlement: false });
  const r = await claim(late, t + 200_000); assert.equal(r.holosGranted, 25); assert.equal((await claim(late, t + 201_000)).holosGranted, 25, 'the same answer again'); assert.equal(COUNT(w).wins, 14);
  const lost = await w.again(t + 600_000); assert.equal((await Rival.transactRivalBattle(w.db, w.uid, { schemaVersion: 'rival-battle-3', operation: 'settle', battleId: lost.battleId, inputLog: idleLog(lost) }, t + 900_000, () => 0.4, { fightReplay: true, issueLegacy: false, allowLegacySettlement: false })).holosGranted, 25); assert.equal(COUNT(w).wins, 14);
  t = T0 + DAY; assert.equal(await run(1), 100); assert.deepEqual(COUNT(w), { schemaVersion: 'daily-wins-1', day: '2026-12-27', wins: 1 });
}));
test('a broken counter pays the small amount for that day and is written anew; off: 100 always and no counter', async () => {
  const D = R; assert.deepEqual([D.winsToday(undefined, T0), D.winsToday({ schemaVersion: 'daily-wins-1', day: '2026-12-25', wins: 40 }, T0), D.winsToday({ schemaVersion: 'daily-wins-1', day: '2026-12-26', wins: 3 }, T0)], [0, 0, 3]);
  for (const bad of [null, 'x', { day: '2026-12-26' }, { schemaVersion: 'daily-wins-1', day: '2026-12-26', wins: -1 }]) assert.equal(D.winsToday(bad, T0), 12);
  await off(async () => { const w = await HOSTS.court('duel-rules-9'); w.db.put(`rivalBattles/${w.uid}/ledger/dailyWins`, { schemaVersion: 'daily-wins-1', day: '2026-12-26', wins: 40 }); assert.equal((await w.settle(rushLog(w.duel), w.from + 100_000)).holosGranted, 200); assert.equal(COUNT(w).wins, 40); });
});

// ---- the shop
const buy = load('economy/purchaseMarketplaceItem'), V = require('../lib/lib/vendors.js'), DAILY = 'Daily Wildcard Blueprints';
const roads = [['one tap', (itemName) => call(buy, { itemName })], ['with a quantity', (itemName) => call(buy, { itemName, quantity: 1, requestId: `req_${Math.random().toString(36).slice(2)}` })]];
const shop = (days = 30) => Object.fromEntries(V.buildCatalog(me(), 'marketplace', Date.now(), [], Date.now() - days * DAY).listings.map((l) => [l.displayName, l]));
for (const [road, tap] of roads) test(`Rank Skip, ${road}: 4,000 Holos, one in 7 days, the first on day 8; skips a player has stay usable`, () => on(async () => {
  pilot({ holosTokens: 10_000, rankSkips: 3, buddyUnits: { light: 0, medium: 0, heavy: 0 } }, 6.9); await assert.rejects(tap('Rank Skip'), refused('on_cooldown', (e) => e.message === 'The Rank Skip opens on day 8 of your account.' && e.details.availableAtMs > Date.now())); assert.equal(me().holosTokens, 10_000);
  assert.deepEqual([shop(6.9)['Rank Skip'].available, shop(6.9)['Rank Skip'].price], [false, 4000]);
  pilot({ holosTokens: 10_000, rankSkips: 3, buddyUnits: { light: 0, medium: 0, heavy: 0 }, holobots: [bot(12)] }, 7.1); assert.equal(shop(7.1)['Rank Skip'].available, true); assert.equal((await tap('Rank Skip')).price, 4000); assert.deepEqual([me().rankSkips, me().holosTokens], [4, 6000]);
  await assert.rejects(tap('Rank Skip'), refused('on_cooldown', (e) => e.message === 'One Rank Skip every 7 days.')); assert.equal(shop()['Rank Skip'].availableAtMs, me().lastRankSkipAt + 7 * DAY);
  await call(useSkip, { holobotName: 'ACE' }); assert.equal(me().rankSkips, 3);
  db.put('users/me', { ...me(), lastRankSkipAt: Date.now() - 7 * DAY - 1 }, Date.now() - 30 * DAY); await tap('Rank Skip'); assert.equal(me().rankSkips, 4);
}));
test('two Rank Skips at once are refused', () => on(async () => { pilot({ holosTokens: 10_000 }); await assert.rejects(call(buy, { itemName: 'Rank Skip', quantity: 2, requestId: 'req_two' }), refused('not_stackable')); }));
for (const [road, tap] of roads) test(`wildcard packs, ${road}: 8 for 300 once a week, and 8 for 2,500 on every other day`, () => on(async () => {
  const units = { light: 0, medium: 0, heavy: 0 }; pilot({ holosTokens: 10_000, buddyUnits: units }); assert.deepEqual([shop()['Wildcard Blueprints'].quantity, shop()['Wildcard Blueprints'].price, shop()[DAILY].quantity, shop()[DAILY].price, shop()[DAILY].available], [8, 300, 8, 2500, true]);
  await tap('Wildcard Blueprints'); assert.deepEqual([me().wildcardBlueprints, me().holosTokens], [8, 9700]); assert.equal(shop()[DAILY].available, false);
  await assert.rejects(tap(DAILY), refused('on_cooldown', (e) => e.message === 'One wildcard pack a day. Come back tomorrow.')); await assert.rejects(tap('Wildcard Blueprints'), refused('on_cooldown', (e) => !/tomorrow/.test(e.message) && e.details.availableAtMs === undefined), 'the weekly one is not sold again tomorrow'); assert.equal(shop()['Wildcard Blueprints'].availableAtMs, me().lastWildcardPackAt + 7 * DAY);
  db.put('users/me', { ...me(), lastWildcardPackAt: Date.now() - DAY }); await tap(DAILY); assert.deepEqual([me().wildcardBlueprints, me().holosTokens], [16, 7200]); await assert.rejects(tap(DAILY), refused('on_cooldown')); assert.ok(shop()[DAILY].availableAtMs > Date.now());
  assert.ok(Date.now() - me().lastWildcardPackAt >= DAY, 'the daily pack does not move the weekly one');
  // the other way round: the weekly one waits for the next day when the daily one came first
  db.put('users/me', { ...me(), lastWildcardPackAt: Date.now() - 8 * DAY }); assert.deepEqual([shop()['Wildcard Blueprints'].available, shop()['Wildcard Blueprints'].availableAtMs % DAY], [false, 0]); const had = structuredClone(me());
  await assert.rejects(tap('Wildcard Blueprints'), refused('on_cooldown', (e) => e.message === 'One wildcard pack a day. Come back tomorrow.')); assert.deepEqual(me(), had);
  db.put('users/me', { ...me(), lastDailyWildcardPackAt: Date.now() - DAY }); assert.equal(shop()['Wildcard Blueprints'].available, true); await tap('Wildcard Blueprints'); assert.equal(me().wildcardBlueprints, 24);
  db.put('users/me', { ...me(), holosTokens: 2499, lastWildcardPackAt: Date.now() - DAY, lastDailyWildcardPackAt: Date.now() - DAY }); await assert.rejects(tap(DAILY), refused('not_enough_holos'));
}));
test('off: Rank Skip 5,000 at any time and in any number, packs of 5, no daily pack', () => off(async () => {
  pilot({ holosTokens: 20_000, buddyUnits: { light: 0, medium: 0, heavy: 0 } }, 1); assert.equal((await call(buy, { itemName: 'Rank Skip', quantity: 2, requestId: 'req_two' })).price, 10_000); await call(buy, { itemName: 'Rank Skip' }); assert.equal(me().holosTokens, 5000);
  await call(buy, { itemName: 'Wildcard Blueprints' }); assert.equal(me().wildcardBlueprints, 5); await assert.rejects(call(buy, { itemName: DAILY }), refused('unknown_item')); assert.equal(shop()[DAILY], undefined); assert.ok(!('lastRankSkipAt' in me()));
}));

// ---- what an app reads
test('the shop and the account say which numbers hold; off: not a word', async () => {
  const S = require('../lib/desktop/desktopAccountReply.js'); pilot({ holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, holobots: [] });
  const both = () => [V.buildCatalog(me(), 'marketplace', T0), S.buildDesktopAccountReply({ ...me(), travelSquad: { schemaVersion: 'travel-squad-1', revision: 0, holobotIds: [] } }, 'me', { light: 0, medium: 0, heavy: 0 }, 'desktop-account-3', T0)];
  await on(async () => { for (const r of both()) assert.deepEqual(r.rewards, { schemaVersion: 'rewards-79', ...JSON.parse(JSON.stringify(R.REWARDS_79)) }); });
  await off(async () => { for (const r of both()) assert.ok(!('rewards' in r)); });
});
test('the account names the paid wins of today, for a word before the 25-Holos ones; a read that fails leaves the field out; off: no field, no read', async () => {
  const snapshot = load('desktop/desktopAccountSnapshot'), path = 'rivalBattles/me/ledger/dailyWins', doc = (day, wins) => db.put(path, { schemaVersion: 'daily-wins-1', day: new Date(Date.now() - day * DAY).toISOString().slice(0, 10), wins });
  pilot({ username: 'Pilot', holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, holobots: [bot(5)] }); const wins = async () => (await call(snapshot, {})).rewards?.paidWinsToday, real = db.doc;
  await on(async () => { assert.equal(await wins(), 0); doc(0, 11); assert.equal(await wins(), 11); doc(1, 11); assert.equal(await wins(), 0); });
  db.doc = (p) => (p === path ? { ...real(p), get: async () => { throw new Error('down'); } } : real(p));
  try { await on(async () => { const r = await call(snapshot, {}); assert.equal(r.rewards.schemaVersion, 'rewards-79'); assert.ok(!('paidWinsToday' in r.rewards)); }); await off(async () => assert.equal((await call(snapshot, {})).rewards, undefined)); } finally { db.doc = real; }
});
test('the bag is a third road to the shop: the same Rank Skip rules and price there, packs as everywhere, and the wildcards stand in it once', async () => {
  const items = load('vendors/desktopItemsHost'), units = { light: 0, medium: 0, heavy: 0 }, ask = (operation, itemId, n, more) => call(items, { schemaVersion: 'desktop-items-2', operation, ...(itemId ? { itemId, requestId: `req_bag_${n}` } : {}), ...more });
  const skip = async () => (await ask('read')).items.find((i) => i.listingId === 'item.rank_skip');
  await on(async () => {
    pilot({ holosTokens: 10_000, buddyUnits: units, wildcardBlueprints: 3 }, 3); assert.deepEqual([(await skip()).available, (await skip()).price], [false, 4000]); await assert.rejects(ask('buy', 'item.rank_skip', 1), refused('unavailable')); assert.equal(me().holosTokens, 10_000);
    assert.equal((await ask('read')).items.filter((i) => i.displayName.includes('Wildcard')).length, 1);
    pilot({ holosTokens: 10_000, buddyUnits: units }, 9); await ask('buy', 'item.rank_skip', 2); assert.deepEqual([me().rankSkips, me().holosTokens, (await skip()).available], [1, 6000, false]); await assert.rejects(ask('buy', 'item.rank_skip', 3), refused('unavailable'));
    await ask('buy', 'item.wildcard_blueprints', 4); assert.equal(me().wildcardBlueprints, 8);
  });
  await off(async () => { pilot({ holosTokens: 10_000, buddyUnits: units }, 1); await ask('buy', 'item.rank_skip', 1); await ask('buy', 'item.rank_skip', 2); assert.deepEqual([me().rankSkips, me().holosTokens], [2, 0]); });
});
