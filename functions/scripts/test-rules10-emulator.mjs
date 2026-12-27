// duel-rules-10 against the real Firestore transactions: a rival win that took seconds settles as soon as it was played, once; the rest and
// the lessons are stored; the same win under duel-rules-9 still waits for its 20 s. The mark of FIGHT! and the leave of every host, also at the same time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { withFlagsAsync } from './lib/flag-env.mjs';
import { HOSTS, next, rushLog, SEED } from './lib/live-hosts.mjs';
import { F, recordFightLog, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Emulator required; never run against production');
const require = createRequire(import.meta.url);
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const db = getFirestore(initializeApp({ projectId: process.env.GCLOUD_PROJECT ?? 'demo-holobots-wild-tests' }, 'rules10'));

const T0 = Date.UTC(2026, 11, 26, 12);
async function open(fightRules) {
  const uid = `rules10_${fightRules}_${process.pid}`, call = (c, t) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', ...c }, t, () => 0.4,
    { fightReplay: true, fightChase: true, fightAttrs: true, issueLegacy: false, allowLegacySettlement: false, fightSeed: () => '3e'.repeat(32) });
  await db.doc(`users/${uid}`).set({ holobots: [{ name: 'ACE', level: 21, experience: 0, attributePoints: 0, boostedAttributes: { attack: 2000, defense: 2000, health: 2000, speed: 2000 } }],
    holosTokens: 0, travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] } });
  const issue = (t) => call({ operation: 'issue', duelInputs: 'duel-inputs-2', fightRules }, t), i = await issue(T0);
  const log = recordFightLog(i.duel, { read: (t) => ({ ...F.idleInput(), moveX: 127, press: t % 8 === 0 ? F.Press.Light : F.Press.None }) }).wire;
  const v = verifyFightReplay(i.duel, log, { battleId: i.battleId });
  assert.equal(v.receipt.winner, 'player'); assert.ok(v.receipt.endTick < 600, 'played in less than 20 s');
  return { issue, v, duel: i.duel, settle: (t) => call({ operation: 'settle', battleId: i.battleId, inputLog: log }, t), user: async () => (await db.doc(`users/${uid}`).get()).data() };
}

test('a win in seconds settles once, starts the rest and stores its lessons', () => withFlagsAsync({ HOLOCITY_RULES_10: '1' }, async () => {
  const w = await open('duel-rules-10'), at = T0 + Math.max(0, Math.ceil((w.v.receipt.endTick * 1000) / 30) - 3_000);
  assert.match(w.duel.rulesId, /^duel-rules-10:/);
  const [a, b] = await Promise.all([w.settle(at), w.settle(at)]), user = await w.user();
  assert.ok(a.didWin && b.didWin); assert.equal([a, b].filter((r) => r.alreadyProcessed).length, 1);
  assert.equal(user.rivalWins, 1); assert.equal(user.holosTokens, a.holosGranted); assert.equal(user.duelLessons ?? 0, w.v.lessonBits);
  await assert.rejects(w.issue(at + 299_999), (e) => e.code === 'rival_cooldown');
  assert.equal((await w.issue(at + 300_000)).duel.lessonBits, w.v.lessonBits);
}));

test('duel-rules-9 keeps its 20 s, whatever the switch says', () => withFlagsAsync({ HOLOCITY_RULES_10: '1' }, async () => {
  const w = await open('duel-rules-9');
  await assert.rejects(w.settle(T0 + 19_999), (e) => e.code === 'too_fast'); assert.equal((await w.user()).rivalWins ?? 0, 0);
  assert.equal((await w.settle(T0 + 20_000)).didWin, true);
}));

/** A fight opened on the double and moved to the emulator: every later call of the same host runs there. */
async function onEmulator(name, rules) {
  const w = await HOSTS[name](rules);
  for (const root of ['rivalBattles', 'arenaMatches', 'holoZoneRuns', 'wildDuels']) await db.recursiveDelete(db.doc(`${root}/${w.uid}`)); // of an earlier run
  for (const [path, row] of w.db.docs) await db.doc(path).set(row.data);
  Object.assign(w.db, { doc: (p) => db.doc(p), collection: (p) => db.collection(p), runTransaction: (f) => db.runTransaction(f) });
  // Two calls that wait for the same documents: the emulator may close one's transaction. The app sends it again, and so does the test.
  for (const call of ['mark', 'leave']) { const once = w[call]; w[call] = (...args) => once(...args).catch((e) => { if (!/Transaction is invalid or closed/.test(e.message)) throw e; return once(...args); }); }
  return { ...w, leaves: async () => (await db.doc(`rivalBattles/${w.uid}/ledger/freeLeaves`).get()).data()?.days };
}
for (const name of Object.keys(HOSTS)) {
  test(`${name}: mark then leave is a loss, leave in time is free and counted once`, () => withFlagsAsync({ HOLOCITY_RULES_10: '1' }, async () => {
    const a = await onEmulator(name, 'duel-rules-10'), marks = await Promise.all([a.mark(a.from + 4_000), a.mark(a.from + 4_001)]);
    assert.deepEqual(marks.map((m) => m.started), [true, true]);
    assert.equal(a.closedBy(await a.leave(a.from + 5_000, true)), 'forfeit'); assert.equal(await a.leaves(), undefined);
    const b = await onEmulator(name, 'duel-rules-10'), two = await Promise.all([b.leave(b.from + 5_000, true), b.leave(b.from + 5_000, true)]);
    assert.deepEqual(two.map(b.closedBy), ['left_before_fight', 'left_before_fight']); assert.deepEqual(await b.leaves(), { '2026-12-26': { [name]: 1 } });
    const c = await onEmulator(name, 'duel-rules-10'); await c.mark(c.from + 4_000); assert.equal(c.won(await c.settle(rushLog(c.duel), c.from + 60_000)), true);
  }));

  test(`${name}: mark and leave at the same time end one way or the other, never half`, () => withFlagsAsync({ HOLOCITY_RULES_10: '1' }, async () => {
    for (let n = 0; n < 6; n++) {
      const w = await onEmulator(name, 'duel-rules-10'), calls = [() => w.mark(w.from + 4_000), () => w.leave(w.from + 4_000, true)];
      const [x, y] = await Promise.all((n % 2 ? calls : [...calls].reverse()).map((f) => f())), [m, left] = n % 2 ? [x, y] : [y, x];
      if (w.closedBy(left) === 'left_before_fight') { assert.equal(m.started, false); assert.deepEqual(await w.leaves(), { '2026-12-26': { [name]: 1 } }); }
      else { assert.equal(m.started, true); assert.equal(await w.leaves(), undefined); }
    }
  }));
}

test('three late leaves a day, also when the last two come at once', () => withFlagsAsync({ HOLOCITY_RULES_10: '1' }, async () => {
  const w = await onEmulator('rival', 'duel-rules-10'), path = db.doc(`rivalBattles/${w.uid}/ledger/freeLeaves`);
  await path.set({ schemaVersion: 'free-leaves-1', days: { '2026-12-26': { arena: 2, late: 2 } } });
  // a second open fight of the same account: a copy of the first under another id
  const battles = db.collection(`rivalBattles/${w.uid}/battles`), copy = JSON.parse(JSON.stringify((await battles.doc(w.id).get()).data()).replaceAll(w.id, 'second')); await battles.doc('second').set(copy);
  const other = (t) => transactRivalBattle(db, w.uid, { schemaVersion: 'rival-battle-3', operation: 'forfeit', battleId: 'second', leftBeforeFight: true }, t);
  const twice = (f) => f().catch(f), r = await Promise.all([twice(() => w.leave(T0 + 60_000, true)), twice(() => other(T0 + 60_000))]);
  assert.deepEqual(r.map((x) => x.closedBy).sort(), ['forfeit', 'left_before_fight']); assert.equal((await path.get()).data().days['2026-12-26'].late, 3);
}));

for (const name of Object.keys(HOSTS)) test(`${name}: a fight left for free comes again`, () => withFlagsAsync({ HOLOCITY_RULES_10: '1' }, async () => {
  const w = await onEmulator(name, 'duel-rules-10'), path = db.doc(`rivalBattles/${w.uid}/ledger/freeLeaves`);
  await w.leave(w.from + 1_000, true); assert.equal((await path.get()).data().kept[name].seed, w.duel.seed);
  next.seed = 'b7'.repeat(32);
  try { assert.equal((await w.again(w.from + 5_000)).duel.seed, w.duel.seed); } finally { next.seed = SEED; }
  assert.equal((await path.get()).data().kept, undefined);
}));
