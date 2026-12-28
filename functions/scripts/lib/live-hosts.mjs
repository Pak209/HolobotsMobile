// One live fight in each host (rival, Arena, Guild Court, wild duel) on the in-memory Firestore double, for tests that ask the same of all.
import { createRequire } from 'node:module';
import { fakeDb } from './fake-firestore.mjs';
import { F, recordFightLog } from './fight-replay-helpers.mjs';
const require = createRequire(import.meta.url);
const A = require('../../lib/arena/arenaMatchStore.js');
const City = require('../../lib/city/cityEncounterHost.js');
const Host = require('../../lib/city/wildDuelHost.js');
const P = require('../../lib/lib/progression.js');
const { transactHoloZoneRun } = require('../../lib/holozone/holoZoneStore.js');
const { transactRivalBattle } = require('../../lib/rival/rivalBattleStore.js');

export const T0 = Date.UTC(2026, 11, 26, 12), SEED = '3e'.repeat(32);
/** What the hosts draw for the next issue; a test may change it. */
export const next = { seed: SEED, roll: 0.4 };
export const FIGHT = { fightChase: true, fightAttrs: true, fightSeed: () => next.seed };
export const code = (c, more = () => true) => (e) => e.code === c && more(e);
export const dump = (db) => JSON.stringify([...db.docs.entries()].map(([k, v]) => [k, v.data]).sort(([a], [b]) => (a < b ? -1 : 1)));
export const id = (issue) => issue.rulesId.split(':')[0];

let serial = 0;
export function account(extra = {}) {
  const db = fakeDb({ now: T0 }), uid = `rules10_${serial++}`;
  db.put(`users/${uid}`, { holobots: [{ name: 'ACE', level: 21, experience: 0, nextLevelExp: P.calculateExperience(22), attributePoints: 0, boostedAttributes: { attack: 2000, defense: 2000, health: 2000, speed: 2000 } }],
    arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0, buddyUnits: { light: 3, medium: 0, heavy: 0 }, storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false },
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, ...extra });
  return { db, uid, user: () => db.read(`users/${uid}`) };
}
/** One live fight in each host. `from`: when its clock starts; `paid`: what the win pays (compared between two rules versions). */
export const HOSTS = {
  async rival(fightRules, extra, at = T0) {
    const a = account(extra), { db, uid } = a;
    const call = (c, t) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', ...c }, t, () => next.roll, { fightReplay: true, issueLegacy: false, allowLegacySettlement: false, ...FIGHT });
    const issue = (t) => call({ operation: 'issue', duelInputs: 'duel-inputs-2', fightRules }, t), i = await issue(at);
    return { ...a, from: at, id: i.battleId, duel: i.duel, settle: (inputLog, t) => call({ operation: 'settle', battleId: i.battleId, inputLog }, t), again: issue, resting: 'rival_cooldown',
      leave: (t, left) => call({ operation: 'forfeit', battleId: i.battleId, ...(left ? { leftBeforeFight: true } : {}) }, t), closedBy: (r) => r.closedBy,
      mark: (t, battleId = i.battleId) => call({ operation: 'fight_started', battleId }, t), stored: () => db.read(`rivalBattles/${uid}/battles/${i.battleId}`),
      won: (r) => r.didWin, paid: (r) => [r.holosGranted, r.buddyUnitsGranted, r.progression[0].expGained, r.status.rivalWins] };
  },
  async arena(fightRules, extra) {
    const a = account(extra), { db, uid } = a;
    const call = (c, t) => A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', ...c }, t, { arenaFightReplay: true, ...FIGHT });
    const i = await call({ operation: 'issue', requestId: 'req_rules10_1', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', duelSchema: 'duel-receipt-1', duelInputs: 'duel-inputs-2', fightRules }, T0);
    await call({ operation: 'start', matchId: i.matchId }, T0 + 5_000);
    return { ...a, from: T0 + 5_000, id: i.matchId, duel: i.duel, settle: (inputLog, t) => call({ operation: 'settle', matchId: i.matchId, inputLog }, t),
      leave: (t, left) => call({ operation: 'cancel', matchId: i.matchId, ...(left ? { leftBeforeFight: true } : {}) }, t), closedBy: (r) => (r.match.settlementReceipt.leftBeforeFight ? 'left_before_fight' : r.match.settlementReceipt.outcome),
      mark: (t, matchId = i.matchId) => call({ operation: 'fight_started', matchId }, t), stored: () => db.read(`arenaMatches/${uid}/matches/${i.matchId}`),
      again: async (t, opponentName = 'HARE') => { const n = await call({ operation: 'issue', requestId: `req_rules10_${t}`, tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName, duelInputs: 'duel-inputs-2', fightRules }, t); await call({ operation: 'start', matchId: n.matchId }, t); return n; },
      won: (r) => r.match.settlementReceipt.outcome === 'win', paid: (r) => { const s = { ...r.match.settlementReceipt.settlement }; return [s.exp, s.holos, s.syncPoints]; } };
  },
  async court(fightRules, extra) {
    const a = account(extra), { db, uid } = a; let run = 0;
    const call = (c, t) => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-2', ...c }, t, () => `0000000${++run}-1111-4111-8111-111111111111`, { courtFightReplay: true, ...FIGHT });
    const issue = (t) => call({ operation: 'issue', zoneId: 'guild_court', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules }, t), i = await issue(T0);
    return { ...a, from: T0, id: i.runId, duel: i.duel, settle: (inputLog, t) => call({ operation: 'settle', runId: i.runId, inputLog }, t), again: issue, resting: 'zone_cooldown',
      leave: (t, left) => call({ operation: 'forfeit', runId: i.runId, ...(left ? { leftBeforeFight: true } : {}) }, t), closedBy: (r) => r.closedBy,
      mark: (t, runId = i.runId) => call({ operation: 'fight_started', runId }, t), stored: () => db.read(`holoZoneRuns/${uid}`).runs.find((x) => x.runId === i.runId),
      won: (r) => r.settlement.didWin, paid: (r) => [r.settlement.expWithheld, r.settlement.tableExp, r.settlement.expPerHolobot, r.holosGranted, r.blueprintFragmentsGranted] };
  },
  async wild(fightRules, extra) {
    const a = account(extra), { db, uid } = a, battleIds = [`wd_${'1'.padStart(32, '0')}`];
    await City.provisionCityEncounter(db, uid, { schemaVersion: 'city-encounter-1', operation: 'provisionSpot', spotId: 'kuma_transit' }, 'cd'.repeat(32), T0);
    const call = (c, t) => { db.clock.now = t; return Host.transactWildDuel(db, uid, { schemaVersion: 'wild-duel-1', ...c }, t, { enabled: true, battleId: () => battleIds.at(-1), ...FIGHT }); };
    const i = await call({ operation: 'issue', requestId: 'req_rules10_1', spotId: 'kuma_transit', tier: 'light', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules }, T0);
    return { ...a, battleIds, from: T0, id: i.battleId, duel: i.duel, settle: (inputLog, t) => call({ operation: 'settle', battleId: i.battleId, inputLog }, t),
      leave: (t, left) => call({ operation: 'forfeit', battleId: i.battleId, ...(left ? { leftBeforeFight: true } : {}) }, t), closedBy: (r) => r.closedBy,
      mark: (t, battleId = i.battleId) => call({ operation: 'fight_started', battleId }, t), stored: () => db.read(`wildDuels/${uid}/duels/${i.battleId}`), call,
      again: (t) => { battleIds.push(`wd_${String(battleIds.length + 1).padStart(32, '0')}`); return call({ operation: 'issue', requestId: `req_rules10_${t}`, spotId: 'kuma_transit', tier: 'light', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules }, t); },
      won: (r) => r.winner === 'player', paid: (r) => [r.progression[0].expGained, r.holosGranted] };
  },
};
/** The log of a player who walks in and jabs (with this Holobot a win in seconds), and of one who stands still. */
export const rushLog = (duel) => recordFightLog(duel, { read: (t) => ({ ...F.idleInput(), moveX: 127, press: t % 8 === 0 ? F.Press.Light : F.Press.None }) }).wire;
export const idleLog = (w) => recordFightLog(w.duel, { read: () => F.idleInput() }).wire;
export const played = (endTick) => Math.max(0, Math.ceil((endTick * 1000) / 30) - 3_000);
