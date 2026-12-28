// cup-live-1 on a real Firestore: whole cups with every call sent twice at once, a free leave, and the account's deletion.
// Needs FIRESTORE_EMULATOR_HOST and a demo- GCLOUD_PROJECT. CUP_LIVE_RUNS = how many cups at the same time, each with its own account (1).
// A failure prints the whole story: every call with its times and how often its transaction ran, every answer, the stored seeds.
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

const short = (key, v) => (key === 'inputLog' ? `log of ${v.length}` : key === 'duel' ? `${v.rulesId} seed ${v.seed}` : ['entrants', 'receipt', 'progression'].includes(key) ? undefined : v);
/**
 * The database as one call sees it: `tries` counts how often its transaction ran, `lost` keeps what a failed commit said. A commit can be
 * stored although its answer never arrives; the client then runs the transaction again and it finds its own work done. `lose` does that on
 * purpose: the first commit is stored and its answer thrown away.
 */
const watched = (line, lose) => new Proxy(db, { get: (_t, k) => (k !== 'runTransaction' ? (typeof db[k] === 'function' ? db[k].bind(db) : db[k]) : (fn, options) => {
  const n = line.tries.push(0) - 1, seen = new Set();
  return db.runTransaction((tx) => {
    line.tries[n]++;
    if (!seen.has(tx)) { seen.add(tx); const commit = tx.commit.bind(tx); let first = lose;
      tx.commit = async () => { try { const r = await commit(); if (first) { first = false; throw Object.assign(new Error('14 UNAVAILABLE: answer thrown away'), { code: 14 }); } return r; } catch (e) { line.lost.push(e.message); throw e; } }; }
    return fn(tx);
  }, options);
}) });

async function wholeCup(uid, lose = false) {
  const T0 = Date.now(), story = [], OPT = { cupLive: true, fightReplay: true, fightChase: true, fightAttrs: true }, user = async () => (await db.doc(`users/${uid}`).get()).data();
  let matchId;
  try {
    const boost = { attack: 2000, defense: 2000, health: 2000, speed: 2000 };
    await db.doc(`users/${uid}`).set({ holobots: [{ name: 'ACE', level: 21, experience: 0, nextLevelExp: P.calculateExperience(22), attributePoints: 0, boostedAttributes: boost }], arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0,
      buddyUnits: { light: 0, medium: 0, heavy: 0 }, storyFlags: { arenaGatheringSeen: true, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false } });
    ({ matchId } = await A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', operation: 'issue', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', tournamentId: 'starter', requestId: 'req_cup_live_1',
      duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' }, T0, OPT));
    const call = async (c, ms, phone) => {
      const line = { phone, sent: c, clock: ms, from: Date.now() - T0, tries: [], lost: [] }; story.push(line);
      try { return (line.answer = await S.transactCupLive(watched(line, lose), uid, { schemaVersion: 'cup-live-1', matchId, ...c }, T0 + ms, OPT)); }
      catch (e) { line.refused = String(e?.stack ?? e); throw e; } finally { line.to = Date.now() - T0; }
    };
    const twice = async (c, ms) => { const both = await Promise.allSettled([call(c, ms, 'A'), call(c, ms, 'B')]); for (const r of both) if (r.status === 'rejected') throw r.reason; return both.map((r) => r.value); };
    // One of the two did it. Both may say "done before" only when a commit of theirs lost its
    // answer: then its second run answered. ABORTED is no such case: it says that nothing was stored.
    const first = (pair, what) => { const fresh = pair.filter((r) => !r.alreadyProcessed); if (fresh.length === 1) return fresh[0];
      assert.ok(fresh.length === 0 && story.slice(-2).some((l) => l.lost.some((x) => !x.startsWith('10 ABORTED'))), `${what}: ${fresh.length} of the two did it`); return pair[0]; };
    let { cup } = first(await twice({ operation: 'start' }, 1_000), 'start'), ms = 10_000, n = 0;
    const bout = async () => first(await twice({ operation: 'bout', requestId: `req_bout_${++n}`, expectedRound: cup.round }, ms), `bout ${n}`);
    const one = await bout(), left = first(await twice({ operation: 'leave', battleId: one.battleId, leftBeforeFight: true }, ms + 1_000), 'leave'); assert.equal(left.free, true);
    while (cup.phase === 'ready') {
      const b = await bout(); if (n === 2) assert.equal(b.duel.seed, one.duel.seed);
      first(await twice({ operation: 'fight_started', battleId: b.battleId }, ms + 4_000), `mark ${n}`);
      const r = first(await twice({ operation: 'settle', battleId: b.battleId, inputLog: rushLog(b.duel), prizeSchema: 'cup-prize-1' }, ms + 60_000), `settle ${n}`);
      assert.equal(r.fightReceipt.winner, 'player'); cup = r.cup; ms += 120_000;
    }
    assert.equal(cup.phase, 'won');
    const u = await user(); assert.deepEqual([u.wins, u.storyFlags.tournamentsWon, u.holosTokens], [1, 1, 1000 - 50 + 100 + 750]);
    assert.equal((await db.doc(`arenaMatches/${uid}`).get()).data().open, false);
    assert.equal((await db.doc(`arenaBrackets/${uid}/brackets/${matchId}`).get()).exists, false, 'the record for older code goes with the cup');
    await deleteUserData(db, uid);
    for (const path of [`arenaBrackets/${uid}/brackets`, `arenaBrackets/${uid}/live`, `arenaBrackets/${uid}/live/${matchId}/bouts`, `rivalBattles/${uid}/ledger`]) assert.equal((await db.collection(path).get()).size, 0, path);
    return story;
  } catch (e) {
    const live = matchId && (await db.doc(`arenaBrackets/${uid}/live/${matchId}`).get()).data(), u = await user();
    console.log(`FAILED ${uid} at ${new Date(T0).toISOString()}: ${e.message}`);
    for (const l of story) console.log(JSON.stringify(l, short));
    console.log(JSON.stringify({ seed: live?.seed, fightSeed: live?.fightSeed, order: live?.remaining, phase: live?.phase, tokens: u?.holosTokens, wins: u?.wins, cups: u?.storyFlags?.tournamentsWon }));
    throw e;
  }
}

const runs = Number(process.env.CUP_LIVE_RUNS ?? 1);
test('a live cup in which every commit loses its answer once: the same cup, counted once', { skip: runs > 1 }, () => wholeCup(`cup_live_lost_${Date.now()}`, true).then((story) => assert.ok(story.every((l) => l.lost.length > 0))));

test('a live cup from the entry to the prize, each step sent twice at once', async () => {
  const stamp = Date.now();
  const done = await Promise.allSettled(Array.from({ length: runs }, (_, i) => wholeCup(`cup_live_${stamp}_${i}`)));
  const lines = done.flatMap((r) => r.value ?? []), slowest = lines.reduce((a, l) => Math.max(a, l.to - l.from), 0);
  if (runs > 1) console.log(`cups ${runs}, calls ${lines.length}, attempts ${lines.reduce((a, l) => a + l.tries.reduce((x, y) => x + y, 0), 0)}, failed commits ${JSON.stringify([...lines.flatMap((l) => l.lost).reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())])}, slowest call ${slowest} ms`);
  const failed = done.filter((r) => r.status === 'rejected'); if (failed.length) throw failed[0].reason;
});
