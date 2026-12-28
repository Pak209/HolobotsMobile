// An app that asks for duel-rules-10 gets a duel-rules-10 fight or `live_unavailable`, never an older one: refused before anything is read into
// or written to the account, so today's request on the same press goes through as if nothing had been asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as H from './lib/live-hosts.mjs';
import { pinFlags, withFlagsAsync } from './lib/flag-env.mjs';
const require = createRequire(import.meta.url);
const A = require('../lib/arena/arenaMatchStore.js'), W = require('../lib/city/wildDuelHost.js'), City = require('../lib/city/cityEncounterHost.js'), { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js'), { transactPvpDaily } = require('../lib/pvp/pvpDailyStore.js'), { transactDuelHealing } = require('../lib/duels/duelHealingHost.js');
const FLAGS = { HOLOCITY_RULES_10: undefined, HOLOCITY_FIGHT_REPLAY: '1', HOLOCITY_FIGHT_CHASE: '1', HOLOCITY_FIGHT_ATTRS: '1', HOLOCITY_ARENA_FIGHT_REPLAY: '1', HOLOCITY_COURT_FIGHT_REPLAY: '1', HOLOCITY_WILD_DUEL: '1', HOLOCITY_RIVAL_SCALING: '1', HOLOCITY_CUP_LIVE: undefined, HOLOCITY_PVP_REPLAY: undefined, HOLOCITY_REWARDS_79: undefined, HOLOCITY_RIVAL_ISSUE_RESOLVER: undefined };
pinFlags(FLAGS);
const TEN = { duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' }, T0 = H.T0, on = (f, more = {}) => withFlagsAsync({ HOLOCITY_RULES_10: '1', ...more }, f);
const refused = (reason) => (e) => { assert.equal(e.code, 'live_unavailable', e.message); assert.equal(e.detail?.reason ?? e.reason, reason); return true; };
const SPOT = 'kuma_transit'; let n = 0;
/** Each host: `ask(fields, at)` issues, `today` = the request without the new rules, `rules(reply)` = what was issued. The switches are read as deployed. */
const HOSTS = {
  async rival(a) { return { ask: (f, at = T0) => transactRivalBattle(a.db, a.uid, { schemaVersion: 'rival-battle-3', operation: 'issue', ...f }, at, () => 0.4), today: { healthSchema: 'rival-health-1' } }; },
  async pvp(a) {
    const none = { where: () => none, orderBy: () => none, limit: () => none, select: () => none, get: async () => ({ docs: [] }) }; a.db.collection = () => none; const list = await transactPvpDaily(a.db, a.uid, { operation: 'list' }, T0), opponentId = list.opponents[0].opponentId;
    return { ask: (f, at = T0) => transactPvpDaily(a.db, a.uid, { operation: 'issue', opponentId, ...f }, at), today: {}, asks: true };
  },
  async arena(a) { return { ask: (f, at = T0, requestId = `req_ask_${++n}`) => A.transactArenaMatch(a.db, a.uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId, tierId: 'rookie', paymentMethod: 'pass', holobotId: 'ace', opponentName: 'HARE', ...f }, at), today: {} }; },
  async court(a) { return { ask: (f, at = T0) => transactHoloZoneRun(a.db, a.uid, { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId: 'guild_court', holobotId: 'ace', ...f }, at), today: { duelSchema: 'duel-receipt-1' } }; },
  async wild(a) {
    await City.provisionCityEncounter(a.db, a.uid, { schemaVersion: 'city-encounter-1', operation: 'provisionSpot', spotId: SPOT }, 'cd'.repeat(32), T0);
    return { ask: (f, at = T0, requestId = `req_ask_${++n}`) => W.transactWildDuel(a.db, a.uid, JSON.parse(JSON.stringify({ schemaVersion: 'wild-duel-1', operation: 'issue', requestId, spotId: SPOT, tier: 'light', holobotId: 'ace', toyId: 'city_link_signal', ...f })), at), today: { duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-9', toyId: undefined }, plain: { toyId: undefined } };
  },
};
const ruleOf = (r) => (r.duel ?? r.match?.duel)?.rulesId?.split(':')[0];
for (const [name, make] of Object.entries(HOSTS)) {
  const open = async () => { const a = H.account({ arenaPassses: 5 }), h = await make(a); return { ...a, ...h, ask: (f, ...r) => h.ask({ ...(h.plain ?? {}), ...f }, ...r) }; };
  test(`${name}: the switch off: refused, nothing written, with or without the older duel as a second choice`, async () => {
    const w = await open(), before = H.dump(w.db);
    for (const more of [{}, ...(name === 'pvp' || name === 'wild' ? [] : [{ duelSchema: 'duel-receipt-1' }])]) await assert.rejects(w.ask({ ...TEN, ...more }), refused('rules_10_off')); assert.equal(H.dump(w.db), before);
  });
  test(`${name}: today's request on the same press goes through; so does the ask once the switch is on`, async () => {
    const w = await open(), control = await open(); await assert.rejects(w.ask(TEN), refused('rules_10_off')); const r = await w.ask(w.today); await control.ask(control.today); assert.ok(r); assert.notEqual(ruleOf(r), 'duel-rules-10');
    const { uid: _u, ...rest } = w.user(); assert.deepEqual(rest, control.user());
    const x = await open(); await assert.rejects(x.ask(TEN), refused('rules_10_off')); await on(async () => assert.equal(ruleOf(await x.ask(TEN)), 'duel-rules-10'));
  });
  test(`${name}: the older asks are answered as ever, whatever the switch says`, async () => {
    for (const ask of ['duel-rules-9', 'duel-rules-8', 'duel-rules-6']) { const f = { duelInputs: 'duel-inputs-2', fightRules: ask }; assert.equal(ruleOf(await (await open()).ask(f)), ask); await on(async () => assert.equal(ruleOf(await (await open()).ask(f)), ask)); }
  });
  test(`${name}: the switch on, but the live duel itself is not: refused the same way`, () => on(async () => {
    const replay = { rival: 'HOLOCITY_FIGHT_REPLAY', pvp: 'HOLOCITY_FIGHT_REPLAY', arena: 'HOLOCITY_ARENA_FIGHT_REPLAY', court: 'HOLOCITY_COURT_FIGHT_REPLAY' }[name];
    for (const flag of [...(replay ? [replay] : []), 'HOLOCITY_FIGHT_CHASE', 'HOLOCITY_FIGHT_ATTRS']) await withFlagsAsync({ [flag]: undefined }, async () => { const w = await open(), before = H.dump(w.db); for (const more of [{}, ...(name === 'pvp' || name === 'wild' ? [] : [{ duelSchema: 'duel-receipt-1' }])]) await assert.rejects(w.ask({ ...TEN, ...more }), refused('replay_off'), flag); assert.equal(H.dump(w.db), before, flag); });
  }));
  test(`${name}: not even an old fight that ran out, or a healing run, is touched by a refused ask`, async () => {
    const w = await open(); if (name !== 'pvp') await w.ask({ duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-9' });
    w.db.put(`duelHealingRuns/${w.uid}`, { schemaVersion: 'duel-healing-1', runId: 'r', open: true, squad: ['ace'], fielded: ['ace'], vitals: {}, heals: [], issuedAtMs: T0, rivalBattleId: null, leaseExpiresAtMs: T0 + 1 });
    const before = H.dump(w.db); await assert.rejects(w.ask(TEN, T0 + 5 * 3_600_000), refused('rules_10_off')); assert.equal(H.dump(w.db), before);
  });
}
test('a wild toy stays with the wild Holobot, the Unit with the player', async () => {
  const a = H.account(), h = await HOSTS.wild(a), before = H.dump(a.db); await assert.rejects(h.ask(TEN), refused('rules_10_off')); assert.equal(H.dump(a.db), before);
});
for (const name of ['arena', 'wild']) test(`${name}: a paid request whose answer was lost is answered again, also when the switch went off in between`, async () => {
  const a = H.account(), h = await HOSTS[name](a), f = { ...TEN, ...(h.plain ?? {}) }, first = await on(() => h.ask(f, T0, 'req_lost_1')), before = H.dump(a.db), again = await h.ask(f, T0 + 1_000, 'req_lost_1');
  assert.equal(again.alreadyProcessed, true); assert.equal(ruleOf(again), 'duel-rules-10'); assert.equal(H.dump(a.db), before); await assert.rejects(h.ask(f, T0 + 2_000, 'req_lost_2'), refused('rules_10_off'));
});
test('rival: gathering pilots and a request without an input log are refused too; other operations do not see the ask', async () => {
  const a = H.account(), call = (c, t = T0) => transactRivalBattle(a.db, a.uid, { schemaVersion: 'rival-battle-3', ...c }, t, () => 0.4), before = H.dump(a.db);
  await assert.rejects(call({ operation: 'issue', fightRules: 'duel-rules-10' }), refused('rules_10_off')); assert.equal(H.dump(a.db), before); await on(() => assert.rejects(call({ operation: 'issue', fightRules: 'duel-rules-10' }), refused('replay_off')));
  const i = await on(() => call({ operation: 'issue', ...TEN })); assert.equal((await call({ operation: 'forfeit', battleId: i.battleId, leftBeforeFight: true }, T0 + 1_000)).closedBy, 'left_before_fight');
});
test('a fight that has been issued is settled when the switch goes off', async () => {
  for (const [name, host] of Object.entries(H.HOSTS)) { const w = await on(() => host('duel-rules-10'), { HOLOCITY_RIVAL_SCALING: undefined }); assert.equal(w.won(await w.settle(H.rushLog(w.duel), w.from + 100_000)), true, name); }
});
