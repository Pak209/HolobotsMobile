// A verified live win settles no sooner than its logged fight could have been played (30 ticks a second, 3 s of slack), and never
// sooner than the host's own 20 s floor. The same rule in the four live hosts, on the in-memory Firestore double: rival, Arena,
// Guild Court and wild duel. Too soon writes nothing and carries retryAfterMs; the same log settles after the wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
import { F, recordFightLog, smartPlayer, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
const require = createRequire(import.meta.url);
const A = require('../lib/arena/arenaMatchStore.js');
const City = require('../lib/city/cityEncounterHost.js');
const Host = require('../lib/city/wildDuelHost.js');
const P = require('../lib/lib/progression.js');
const { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');

const T0 = Date.UTC(2026, 11, 26, 12), FLOOR = 20_000, SEED = '3e'.repeat(32);
const LIVE = { duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-6' };
const FIGHT = { fightChase: true, fightAttrs: true, fightSeed: () => SEED };
const ace = () => ({ name: 'ACE', level: 21, experience: 0, nextLevelExp: P.calculateExperience(22), attributePoints: 0, boostedAttributes: { attack: 2000, defense: 2000, health: 2000, speed: 2000 } });
const dump = (db) => JSON.stringify([...db.docs.entries()].map(([k, v]) => [k, v.data]).sort(([a], [b]) => (a < b ? -1 : 1)));

let serial = 0;
function profile(extra = {}) {
  const db = fakeDb({ now: T0 }), uid = `win_clock_${serial++}`;
  db.put(`users/${uid}`, { holobots: [ace()], arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0, buddyUnits: { light: 3, medium: 0, heavy: 0 },
    storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false }, travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, ...extra });
  return { db, uid };
}
/** One live fight in each host: `from` = the time its wait counts from; `settle(log, at)`; `won(reply)`. */
const HOSTS = {
  async rival() {
    const { db, uid } = profile();
    const call = (c, at) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', ...c }, at, () => 0.4, { fightReplay: true, issueLegacy: false, allowLegacySettlement: false, ...FIGHT });
    const i = await call({ operation: 'issue', ...LIVE }, T0);
    return { db, from: T0, id: i.battleId, duel: i.duel, settle: (inputLog, at) => call({ operation: 'settle', battleId: i.battleId, inputLog }, at), won: (r) => r.didWin };
  },
  async arena() {
    const { db, uid } = profile();
    const call = (c, at) => A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', ...c }, at, { arenaFightReplay: true, ...FIGHT });
    const i = await call({ operation: 'issue', requestId: 'req_win_clock_1', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', duelSchema: 'duel-receipt-1', ...LIVE }, T0);
    await call({ operation: 'start', matchId: i.matchId }, T0 + 5_000);
    return { db, from: T0 + 5_000, id: i.matchId, duel: i.duel, settle: (inputLog, at) => call({ operation: 'settle', matchId: i.matchId, inputLog }, at), won: (r) => r.match.settlementReceipt.outcome === 'win' };
  },
  async court() {
    const { db, uid } = profile();
    const call = (c, at) => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-2', ...c }, at, () => '00000001-1111-4111-8111-111111111111', { courtFightReplay: true, ...FIGHT });
    const i = await call({ operation: 'issue', zoneId: 'guild_court', holobotId: 'ace', ...LIVE }, T0);
    return { db, from: T0, id: i.runId, duel: i.duel, settle: (inputLog, at) => call({ operation: 'settle', runId: i.runId, inputLog }, at), won: (r) => r.settlement.didWin };
  },
  async wild() {
    const { db, uid } = profile();
    await City.provisionCityEncounter(db, uid, { schemaVersion: 'city-encounter-1', operation: 'provisionSpot', spotId: 'kuma_transit' }, 'cd'.repeat(32), T0);
    const call = (c, at) => { db.clock.now = at; return Host.transactWildDuel(db, uid, { schemaVersion: 'wild-duel-1', ...c }, at, { enabled: true, battleId: () => `wd_${'1'.padStart(32, '0')}`, ...FIGHT }); };
    const i = await call({ operation: 'issue', requestId: 'req_win_clock_1', spotId: 'kuma_transit', tier: 'light', holobotId: 'ace', ...LIVE, fightRules: 'duel-rules-8' }, T0);
    return { db, from: T0, id: i.battleId, duel: i.duel, settle: (inputLog, at) => call({ operation: 'settle', battleId: i.battleId, inputLog }, at), won: (r) => r.winner === 'player' };
  },
};
/** A player who stands still for `idleTicks`, then fights: a win as long as the wait. */
function winAfter(duel, idleTicks) {
  const smart = smartPlayer(duel, 'ace', 'Legendary');
  return recordFightLog(duel, { read: (t) => (t < idleTicks ? F.toInput(F.idleRecord()) : smart.read(t - idleTicks)) }).wire;
}

for (const [name, open] of Object.entries(HOSTS)) {
  test(`${name}: a long win waits for the length of its own fight, writes nothing before, and settles after`, async () => {
    const w = await open(), log = winAfter(w.duel, 1500), { receipt } = verifyFightReplay(w.duel, log, { battleId: w.id });
    assert.equal(receipt.winner, 'player');
    const wait = Math.ceil((receipt.endTick * 1000) / 30) - 3_000;
    assert.ok(wait > 45_000, `a fight of about 50 s (${receipt.endTick} ticks)`);
    const before = dump(w.db);
    for (const since of [FLOOR - 1, FLOOR, wait - 1]) {
      await assert.rejects(w.settle(log, w.from + since), (e) => e.code === 'too_fast' && e.retryAfterMs === wait - since, `${since} ms after the start`);
      assert.equal(dump(w.db), before);
    }
    assert.equal(w.won(await w.settle(log, w.from + wait)), true);
  });

  test(`${name}: a short win keeps the 20 s floor`, async () => {
    const w = await open(), log = winAfter(w.duel, 0);
    await assert.rejects(w.settle(log, w.from + FLOOR - 1), (e) => e.code === 'too_fast' && e.retryAfterMs === 1);
    assert.equal(w.won(await w.settle(log, w.from + FLOOR)), true);
  });
}

test('the wait: the floor or the fight less 3 s, whichever is longer; never negative', () => {
  const { liveWinWaitMs } = require('../lib/lib/liveWinClock.js');
  assert.equal(liveWinWaitMs(300, 20_000, 20_000), 0, 'a 10 s fight: the floor decides');
  assert.equal(liveWinWaitMs(300, 19_000, 20_000), 1_000);
  assert.equal(liveWinWaitMs(3000, 20_000, 20_000), 77_000, 'a 100 s fight');
  assert.equal(liveWinWaitMs(3000, 97_000, 20_000), 0);
  assert.equal(liveWinWaitMs(3000, 500_000, 20_000), 0);
});
