// HoloZones open for every pilot (Pak 2026-11-28; STORY_HOLOZONES in story/storyFlags.ts) through the real holoZoneHost
// transaction (holozone/holoZoneStore.ts transactHoloZoneRun) on the in-memory Firestore double: a pilot whose stored
// storyFlags.holoZonesArcBuilt is false (or absent) issues and settles runs in neonforest, tide_hollow and sky_reach, and
// the stored flag is never written. Known-bad controls: with the switch closed the same pilot is zone_locked with nothing
// written; malformed flags stay unavailable either way; an unknown zone stays unknown_zone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const { transactHoloZoneRun, requireHoloZonesArcBuilt } = require('../lib/holozone/holoZoneStore.js');
const SF = require('../lib/story/storyFlags.js');
const Z = require('../lib/lib/holoZoneRuns.js');
const POP = require('../lib/lib/holoZonePopulation.js');

const T0 = Date.UTC(2026, 10, 28, 18, 0, 0);
const ISSUED = T0 - Z.HOLOZONE_MIN_XP_MS;
const ZONES = [['neonforest', 0], ['tide_hollow', 1], ['sky_reach', 2]];
const LOCKED = { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false };
const bots = () => [
  { name: 'ACE', level: 4, experience: 1700, nextLevelExp: 2500, rank: 'Starter', attributePoints: 1, boostedAttributes: {} },
  { name: 'KUMA', level: 1, experience: 350, nextLevelExp: 400, attributePoints: 0 },
];
const withHoloZones = async (open, fn) => { const was = SF.STORY_HOLOZONES.openForAll; SF.STORY_HOLOZONES.openForAll = open; try { return await fn(); } finally { SF.STORY_HOLOZONES.openForAll = was; } };
const dump = db => JSON.stringify([...db.docs.entries()].map(([k, v]) => [k, v.data]).sort(([a], [b]) => (a < b ? -1 : 1)));
let serial = 0, runSerial = 0;
/** A pilot with `storyFlags` (omitted when undefined), two bots in the travel squad, nothing else. */
function pilot(storyFlags) {
  const db = fakeDb({ now: T0 }), uid = `zones_open_${serial++}`;
  db.put(`users/${uid}`, { holobots: bots(), travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace', 'kuma'] }, ...(storyFlags === undefined ? {} : { storyFlags }) });
  const newRun = () => `${String(++runSerial).padStart(8, '0')}-2222-4222-8222-222222222222`;
  const call = (body, now = ISSUED) => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-2', ...body }, now, newRun);
  return { db, uid, call, user: () => db.read(`users/${uid}`) };
}

test('switch open (the default): a pilot without the arc issues every HoloZone at its tier with its population, settles it, and the stored storyFlags are never written', async () => {
  assert.equal(SF.STORY_HOLOZONES.openForAll, true);
  for (const storyFlags of [undefined, LOCKED]) {
    for (const [zoneId, tier] of ZONES) {
      const w = pilot(storyFlags);
      const issued = await w.call({ operation: 'issue', zoneId });
      assert.equal(issued.schemaVersion, 'holozone-run-2'); assert.equal(issued.zoneId, zoneId); assert.equal(issued.tier, tier);
      assert.deepEqual(issued.squad, ['ace', 'kuma']);
      assert.deepEqual(issued.population, POP.holoZonePopulation(zoneId, tier), `${zoneId}: the table row`);
      assert.notEqual(issued.population, null);
      const status = await w.call({ operation: 'status' });
      assert.equal(status.run.runId, issued.runId); assert.deepEqual(status.population, issued.population);
      const settled = await w.call({ operation: 'settle', runId: issued.runId, kills: 3, bossDefeated: false, fielded: ['ace'] }, T0);
      assert.equal(settled.alreadyProcessed, false); assert.equal(settled.settlement.zoneId, zoneId); assert.equal(settled.settlement.tier, tier);
      assert.ok(settled.settlement.tableExp > 0);
      // The switch is never persisted: the stored flag is exactly what it was (absent stays absent).
      assert.deepEqual(w.user().storyFlags, storyFlags, `${zoneId} ${JSON.stringify(storyFlags)}`);
    }
  }
});

test('known-bad control, switch closed: the same locked pilots are zone_locked for every HoloZone with nothing written; a pilot with the stored flag (the QA per-uid path) still issues', async () => {
  await withHoloZones(false, async () => {
    for (const storyFlags of [undefined, LOCKED]) {
      for (const [zoneId] of ZONES) {
        const w = pilot(storyFlags), before = dump(w.db);
        await assert.rejects(() => w.call({ operation: 'issue', zoneId }), e => e instanceof Z.HoloZoneError && e.code === 'zone_locked', zoneId);
        assert.equal(dump(w.db), before, `${zoneId}: nothing written`);
        assert.equal((await w.call({ operation: 'status' })).run, null, 'status still answers');
      }
    }
    for (const [zoneId, tier] of ZONES) {
      const w = pilot({ ...LOCKED, holoZonesArcBuilt: true });
      assert.equal((await w.call({ operation: 'issue', zoneId })).tier, tier, zoneId);
    }
  });
});

test('fail closed either way: malformed story flags are unavailable (never opened by the switch); an unknown zone is unknown_zone; the Guild Court is not story-gated', async () => {
  for (const open of [true, false]) {
    await withHoloZones(open, async () => {
      for (const storyFlags of [{ holoZonesArcBuilt: 'yes' }, { holoZonesArcBuilt: null }, { tournamentsWon: 3 }, []]) {
        const w = pilot(storyFlags), before = dump(w.db);
        await assert.rejects(() => w.call({ operation: 'issue', zoneId: 'sky_reach' }), e => e.code === 'unavailable', `${open} ${JSON.stringify(storyFlags)}`);
        assert.equal(dump(w.db), before);
        assert.throws(() => requireHoloZonesArcBuilt({ storyFlags }), e => e.code === 'unavailable');
      }
      const w = pilot(LOCKED);
      // The gate passes (open) or locks (closed) before the tier lookup; an unlisted zone is never issued.
      await assert.rejects(() => w.call({ operation: 'issue', zoneId: 'crystalcaves' }), e => e.code === (open ? 'unknown_zone' : 'zone_locked'));
      const court = await w.call({ operation: 'issue', zoneId: 'guild_court' });
      assert.equal(court.zoneId, 'guild_court'); assert.equal(court.population, null);
    });
  }
  // The pure gate: open for all passes a locked pilot; closed refuses it.
  assert.doesNotThrow(() => requireHoloZonesArcBuilt({ storyFlags: LOCKED }));
  assert.doesNotThrow(() => requireHoloZonesArcBuilt({}));
  await withHoloZones(false, async () => {
    assert.throws(() => requireHoloZonesArcBuilt({ storyFlags: LOCKED }), e => e.code === 'zone_locked');
    assert.doesNotThrow(() => requireHoloZonesArcBuilt({ storyFlags: { ...LOCKED, holoZonesArcBuilt: true } }));
  });
});

// phone-parity C19: the arena gathering and tournament replies report holoZonesArcBuilt as the zone gate (and the desktop
// snapshot) sees it, so Lite's city hub cannot flip back to the stored false after the gathering. The stored flags never change.
const G = require('../lib/story/arenaGathering.js');
const A = require('../lib/arena/arenaMatchStore.js');
const B = require('../lib/story/tournamentBracketStore.js');
const TR = require('../lib/story/tournamentResultStore.js');
const ARENA_T0 = Date.UTC(2026, 10, 8, 9);
const GATHERED = { ...LOCKED, arenaGatheringSeen: true };

test('phone-parity C19: the arena gathering reply reports holoZonesArcBuilt true for a locked pilot while the zones are open; the stored flags keep false; known-bad: switch closed reports false', async () => {
  for (const storyFlags of [undefined, LOCKED]) {
    const db = fakeDb({ now: T0 }), uid = `c19_gather_${serial++}`;
    db.put(`users/${uid}`, { holobots: bots(), ...(storyFlags === undefined ? {} : { storyFlags }) });
    const r = await G.transactArenaGathering(db, uid, { schemaVersion: 'arena-gathering-1' });
    // Control: the unfixed store replies with the stored holoZonesArcBuilt false here.
    assert.deepEqual(r.storyFlags, { ...GATHERED, holoZonesArcBuilt: true }, JSON.stringify(storyFlags));
    assert.deepEqual(Object.keys(r.storyFlags), ['arenaGatheringSeen', 'tournamentsWon', 'arenaArcBuilt', 'holoZonesArcBuilt']);
    assert.deepEqual(db.read(`users/${uid}`).storyFlags, GATHERED, 'the reported true is never persisted');
    const again = await G.transactArenaGathering(db, uid, { schemaVersion: 'arena-gathering-1' });
    assert.equal(again.storyFlags.holoZonesArcBuilt, true); assert.deepEqual(db.read(`users/${uid}`).storyFlags, GATHERED);
    await withHoloZones(false, async () => {
      const c = await G.transactArenaGathering(db, uid, { schemaVersion: 'arena-gathering-1' });
      assert.deepEqual(c.storyFlags, GATHERED);
    });
  }
});

test('phone-parity C19: tournament bracket and result replies (win, resume, resume with prizeSchema, direct result) report holoZonesArcBuilt true while the zones are open; the stored flags keep false; known-bad: switch closed reports false', async () => {
  const db = fakeDb({ now: ARENA_T0 }), uid = `c19_cup_${serial++}`;
  db.put(`users/${uid}`, { holobots: [{ name: 'ACE', level: 21, experience: 0, nextLevelExp: 999999, attributePoints: 0, boostedAttributes: { attack: 2000, defense: 2000, health: 2000, speed: 2000 } }], arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, storyFlags: LOCKED });
  await G.transactArenaGathering(db, uid, { schemaVersion: 'arena-gathering-1' });
  const issued = await A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: `req_c19_${serial++}`, tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', tournamentId: 'starter' }, ARENA_T0);
  const go = (operation, extra = {}) => B.transactTournamentBracket(db, uid, { schemaVersion: 'arena-bracket-1', operation, matchId: issued.matchId, ...extra }, ARENA_T0);
  let r = await go('start');
  while (!r.bracket.done && r.bracket.playerAlive) r = await go('advance', { expectedRound: r.bracket.round });
  assert.ok(r.bracket.done && r.bracket.playerAlive, 'the strong entrant wins the cup');
  const stored = () => db.read(`users/${uid}`).storyFlags;
  const won = { ...GATHERED, tournamentsWon: 1 };
  // Control: each of these replies carries the stored holoZonesArcBuilt false on the unfixed stores.
  assert.deepEqual(r.storyFlags, { ...won, holoZonesArcBuilt: true }, 'the winning advance (transactTournamentResult reply)');
  assert.deepEqual(stored(), won, 'the result transaction persists the stored flags');
  assert.deepEqual((await go('resume')).storyFlags, { ...won, holoZonesArcBuilt: true }, 'resume after the win (already_won path)');
  assert.deepEqual((await go('resume', { prizeSchema: 'cup-prize-1' })).storyFlags, { ...won, holoZonesArcBuilt: true }, 'resume with prizeSchema');
  assert.deepEqual(stored(), won);
  await withHoloZones(false, async () => assert.deepEqual((await go('resume')).storyFlags, won));
  // The direct tournamentResultHost store: replay the first-win transaction (prize already paid) from a reset count.
  db.put(`users/${uid}`, { ...db.read(`users/${uid}`), storyFlags: GATHERED });
  const direct = await TR.transactTournamentResult(db, uid, { schemaVersion: 'arena-tournament-1', tournamentId: 'starter', matchId: issued.matchId });
  assert.deepEqual(direct.storyFlags, { ...won, holoZonesArcBuilt: true });
  assert.deepEqual(stored(), won, 'tx.update persisted the stored flags, never the reported true');
  db.put(`users/${uid}`, { ...db.read(`users/${uid}`), storyFlags: GATHERED });
  await withHoloZones(false, async () => assert.deepEqual((await TR.transactTournamentResult(db, uid, { schemaVersion: 'arena-tournament-1', tournamentId: 'starter', matchId: issued.matchId })).storyFlags, won));
});
