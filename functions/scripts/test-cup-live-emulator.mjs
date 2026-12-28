// cup-live-1 on a real Firestore: a whole cup, two answers at once, a free leave, and the account's deletion.
// Needs FIRESTORE_EMULATOR_HOST and a demo- GCLOUD_PROJECT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rushLog } from './lib/live-hosts.mjs';
import { pinFlags } from './lib/flag-env.mjs';
const require = createRequire(import.meta.url);
assert.ok(process.env.FIRESTORE_EMULATOR_HOST?.startsWith('127.0.0.1:') && process.env.GCLOUD_PROJECT?.startsWith('demo-'), 'emulator and demo project only');
const { db } = require('../lib/admin.js'), A = require('../lib/arena/arenaMatchStore.js'), S = require('../lib/story/cupLiveStore.js'), P = require('../lib/lib/progression.js');
const { deleteUserData } = require('../lib/account/deleteUserAccount.js');
pinFlags({ HOLOCITY_RIVAL_SCALING: undefined });

test('a live cup from the entry to the prize, each step sent twice at once', async () => {
  const uid = `cup_live_${Date.now()}`, T0 = Date.now(), OPT = { cupLive: true, fightReplay: true, fightChase: true, fightAttrs: true }, user = async () => (await db.doc(`users/${uid}`).get()).data();
  const boost = { attack: 2000, defense: 2000, health: 2000, speed: 2000 };
  await db.doc(`users/${uid}`).set({ holobots: [{ name: 'ACE', level: 21, experience: 0, nextLevelExp: P.calculateExperience(22), attributePoints: 0, boostedAttributes: boost }], arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0,
    buddyUnits: { light: 0, medium: 0, heavy: 0 }, storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false } });
  const { matchId } = await A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', operation: 'issue', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', tournamentId: 'starter', requestId: 'req_cup_live_1',
    duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' }, T0, OPT);
  const call = (c, ms) => S.transactCupLive(db, uid, { schemaVersion: 'cup-live-1', matchId, ...c }, T0 + ms, OPT), twice = (c, ms) => Promise.all([call(c, ms), call(c, ms)]);
  const first = (pair) => { assert.deepEqual(pair.map((r) => r.alreadyProcessed).sort(), [false, true]); return pair.find((r) => !r.alreadyProcessed); };
  let { cup } = first(await twice({ operation: 'start' }, 1_000)), ms = 10_000, n = 0;
  const bout = async () => first(await twice({ operation: 'bout', requestId: `req_bout_${++n}`, expectedRound: cup.round }, ms));
  const one = await bout(), left = first(await twice({ operation: 'leave', battleId: one.battleId, leftBeforeFight: true }, ms + 1_000)); assert.equal(left.free, true);
  while (cup.phase === 'ready') {
    const b = await bout(); if (n === 2) assert.equal(b.duel.seed, one.duel.seed);
    first(await twice({ operation: 'fight_started', battleId: b.battleId }, ms + 4_000));
    const r = first(await twice({ operation: 'settle', battleId: b.battleId, inputLog: rushLog(b.duel), prizeSchema: 'cup-prize-1' }, ms + 60_000));
    assert.equal(r.fightReceipt.winner, 'player'); cup = r.cup; ms += 120_000;
  }
  assert.equal(cup.phase, 'won');
  const u = await user(); assert.deepEqual([u.wins, u.storyFlags.tournamentsWon, u.holosTokens], [1, 1, 1000 - 50 + 100 + 750]);
  assert.equal((await db.doc(`arenaMatches/${uid}`).get()).data().open, false);
  assert.equal((await db.doc(`arenaBrackets/${uid}/brackets/${matchId}`).get()).exists, false, 'the record for older code goes with the cup');
  await deleteUserData(db, uid);
  for (const path of [`arenaBrackets/${uid}/brackets`, `arenaBrackets/${uid}/live`, `arenaBrackets/${uid}/live/${matchId}/bouts`, `rivalBattles/${uid}/ledger`]) assert.equal((await db.collection(path).get()).size, 0, path);
});
