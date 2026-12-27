// P33 option A: the daily paid-settle limit through the real store transactions (rivalBattleStore transactRivalBattle,
// holoZoneStore transactHoloZoneRun) on the in-memory Firestore double, so these run in `npm test`.
// The emulator files (test-rival-battle-emulator.mjs, test-holozone-emulator.mjs) cover the same rules on the emulator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
import { withFlagsAsync } from './lib/flag-env.mjs';
const require = createRequire(import.meta.url);
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js');
const L = require('../lib/lib/rivalLadder.js');
const Z = require('../lib/lib/holoZoneRuns.js');

const T = Date.UTC(2026, 11, 23, 12, 0, 0), DAY = 86400000;
const today = new Date(T).toISOString().slice(0, 10);
const counter = (over = {}) => ({ schemaVersion: 'legacy-payouts-1', day: today, rivalWins: 0, rivalLosses: 0, zoneRuns: 0, zoneKits: 0, ...over });
let serial = 0;

// ---- rival: the legacy rival settle ----
const RIVAL = { fightReplay: false, issueLegacy: true, allowLegacySettlement: true, battleIq: true, zellEnabled: true };
function rivalWorld(extra = {}) {
  const db = fakeDb({ now: T }), uid = `p33r${serial++}`;
  db.put(`users/${uid}`, {
    holobots: [{ name: 'ACE', level: 20, experience: 0, nextLevelExp: 400, attributePoints: 0 }],
    holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 }, rivalWins: 0,
    battleIq: { ACE: 10 }, syncMomentum: { ACE: 2 },
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, ...extra,
  });
  const call = (data, now) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', healthSchema: 'rival-health-1', ...data }, now, () => 0.4, RIVAL);
  const fight = async (didWin, at = T, extra = {}) => {
    const i = await call({ operation: 'issue', ...extra }, at);
    const s = await call({ operation: 'settle', battleId: i.battleId, didWin, fielded: ['ace'], ...(extra.storySchema ? { storySchema: extra.storySchema } : {}) }, at + L.RIVAL_MIN_WIN_MS);
    return { i, s };
  };
  const capPath = `rivalBattles/${uid}/ledger/legacyPayouts`;
  return { db, uid, call, fight, capPath, user: () => db.read(`users/${uid}`), cap: () => db.read(capPath), seed: over => db.put(capPath, counter(over)) };
}
const NEXT = L.RIVAL_MIN_WIN_MS + L.RIVAL_COOLDOWN_MS; // the next ladder issue after a settle (the pilot rests first)

test('P33 T1: a capped win leaves pilotRank and fight learning unchanged (an uncapped win moves both)', async () => {
  const w = rivalWorld();
  w.seed({ rivalWins: 59 });
  const before = w.user();
  const paid = await w.fight(true);
  assert.equal(paid.s.holosGranted, 100);
  const u1 = w.user();
  assert.notDeepEqual(u1.pilotRank, before.pilotRank, 'control: an uncapped win steps pilotRank');
  assert.notDeepEqual(u1.battleIq, before.battleIq, 'control: an uncapped win teaches battleIq');
  assert.notDeepEqual(u1.syncMomentum, before.syncMomentum, 'control: an uncapped win raises syncMomentum');
  const capped = await w.fight(true, T + NEXT);
  assert.equal(capped.s.payoutWithheld, 'daily_cap'); assert.equal(capped.s.holosGranted, 0);
  const u2 = w.user();
  assert.deepEqual(u2.pilotRank, u1.pilotRank, 'a capped win does not step pilotRank');
  assert.deepEqual(u2.battleIq, u1.battleIq, 'a capped win teaches no battleIq');
  assert.deepEqual(u2.syncMomentum, u1.syncMomentum, 'a capped win raises no syncMomentum');
});

test('P33 T5: a capped Zell win still makes Zell an ally (story only, nothing paid)', async () => {
  const w = rivalWorld();
  w.seed({ rivalWins: 60 });
  const { s } = await w.fight(true, T, { storySchema: 'zell-story-1', rivalId: 'zell' });
  assert.equal(s.payoutWithheld, 'daily_cap'); assert.equal(s.holosGranted, 0); assert.equal(s.buddyUnitsGranted, 0);
  assert.equal(s.story.turnedAlly, true, 'the Zell story still turns at the cap');
  assert.equal(w.db.read(`storyProgress/${w.uid}`).phase, 'ally');
  assert.equal(w.user().holosTokens, 0);
});

test('P33: a resent PAID rival settle does not bump the counter again', async () => {
  const w = rivalWorld();
  w.seed({ rivalWins: 58 });
  const { i, s } = await w.fight(true);
  assert.equal(s.holosGranted, 100); assert.equal(w.cap().rivalWins, 59);
  const rep = await w.call({ operation: 'settle', battleId: i.battleId, didWin: true, fielded: ['ace'] }, T + L.RIVAL_MIN_WIN_MS + 5);
  assert.equal(rep.alreadyProcessed, true); assert.equal(rep.holosGranted, 100);
  assert.equal(w.cap().rivalWins, 59, 'the replay spends no slot'); assert.equal(w.user().holosTokens, 100, 'and pays nothing twice');
});

test('P33 item 1 (rival): a malformed counter doc caps today only; the settle rewrites it well formed, so tomorrow pays', async () => {
  for (const bad of [{ bogus: true }, { schemaVersion: 'legacy-payouts-1', day: today, rivalWins: 'x' }]) {
    const w = rivalWorld();
    w.db.put(w.capPath, bad);
    const a = await w.fight(true);
    assert.equal(a.s.payoutWithheld, 'daily_cap', `${JSON.stringify(bad)}: read today as at the cap`);
    assert.deepEqual(w.cap(), counter({ rivalWins: 60, ...(bad.bogus ? { rivalLosses: 30, zoneRuns: 30, zoneKits: 10 } : {}) }), 'rewritten well formed for today');
    const b = await w.fight(true, T + DAY);
    assert.equal(b.s.holosGranted, 100, `${JSON.stringify(bad)}: known-bad before the bad-counter fix: still capped the next day`);
    assert.equal(w.cap().day, new Date(T + DAY).toISOString().slice(0, 10)); assert.equal(w.cap().rivalWins, 1);
  }
  // a well-formed doc at the cap is not rewritten by a capped settle
  const g = rivalWorld(); g.seed({ rivalWins: 60 });
  const ref = g.db.docs.get(g.capPath);
  await g.fight(true);
  assert.equal(g.db.docs.get(g.capPath), ref, 'no write for a well-formed capped doc');
});

// ---- zone: the plain HoloZone run settle ----
const ISSUED = T - Z.HOLOZONE_MIN_XP_MS;
function zoneWorld() {
  const db = fakeDb({ now: T }), uid = `p33z${serial++}`;
  db.put(`users/${uid}`, {
    holobots: [{ name: 'ACE', level: 4, experience: 1700, nextLevelExp: 2500, attributePoints: 1, boostedAttributes: {} }, { name: 'KUMA', level: 1, experience: 350, nextLevelExp: 400, attributePoints: 0 }],
    holosTokens: 0, itemStocks: {}, travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace', 'kuma'] },
  });
  let runSerial = 0;
  const newRun = () => `${String(++runSerial).padStart(8, '0')}-4444-4444-8444-${String(serial).padStart(12, '0')}`;
  const call = (body, now) => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-2', ...body }, now, newRun);
  const capPath = `holoZoneRuns/${uid}/ledger/legacyPayouts`;
  const run = async (kills, { bossDefeated = false, zoneId = 'neonforest', at = ISSUED, health } = {}) => {
    const i = await call({ operation: 'issue', zoneId, ...(health ? { healthSchema: 'rival-health-1' } : {}) }, at);
    const settle = { operation: 'settle', runId: i.runId, kills, bossDefeated, fielded: ['ace'], ...(health ? { healthSchema: 'rival-health-1', health: health(i) } : {}) };
    const s = await call(settle, at + Z.HOLOZONE_MIN_XP_MS);
    return { i, s, settle };
  };
  return { db, uid, call, run, capPath, user: () => db.read(`users/${uid}`), cap: () => db.read(capPath), seed: over => db.put(capPath, counter(over)) };
}

test('P33 V1: the zone daily limit in CI: run 30 pays and fills the counter, run 31 pays 0 with payoutWithheld', async () => {
  const w = zoneWorld();
  w.seed({ zoneRuns: 29 });
  const a = await w.run(3);
  assert.equal(a.s.holosGranted, 100); assert.equal('payoutWithheld' in a.s.settlement, false);
  assert.equal(w.cap().zoneRuns, 30, 'a paid plain run spends one slot');
  const u1 = w.user();
  const b = await w.run(3, { zoneId: 'tide_hollow', at: T + 1 });
  assert.equal(b.s.holosGranted, 0, 'known-bad before this change: run 31 still pays 100');
  assert.equal(b.s.settlement.payoutWithheld, 'daily_cap'); assert.equal(b.s.settlement.expWithheld, false);
  assert.equal(w.user().holosTokens, u1.holosTokens); assert.deepEqual(w.user().holobots, u1.holobots, 'no EXP');
  assert.equal(w.cap().zoneRuns, 30, 'a capped run spends no slot');
});

test('P33 T4: a 0-pay plain zone run (no kill) spends no slot', async () => {
  const w = zoneWorld();
  w.seed({ zoneRuns: 29 });
  const { s } = await w.run(0);
  assert.equal(s.holosGranted, 0); assert.equal('payoutWithheld' in s.settlement, false, 'not capped: it paid 0 by the no-kill rule');
  assert.equal(w.cap().zoneRuns, 29, 'an empty visit spends no slot');
});

test('P33 T8: HOLOCITY_LEGACY_PAY_CAP=0 turns the zone limit off (paid, not counted)', async () => {
  await withFlagsAsync({ HOLOCITY_LEGACY_PAY_CAP: '0' }, async () => {
    const w = zoneWorld();
    w.seed({ zoneRuns: 30, zoneKits: 10 });
    const { s } = await w.run(3);
    assert.equal(s.holosGranted, 100, 'paid over the limit with the switch off'); assert.equal('payoutWithheld' in s.settlement, false);
    assert.deepEqual(w.cap(), counter({ zoneRuns: 30, zoneKits: 10 }), 'not counted');
  });
  // the same run with the switch unset is capped (the control inside this test)
  const c = zoneWorld(); c.seed({ zoneRuns: 30 });
  assert.equal((await c.run(3)).s.settlement.payoutWithheld, 'daily_cap');
});

test('P33 T9: a capped zone settle still writes the reported HP', async () => {
  const w = zoneWorld();
  w.seed({ zoneRuns: 30 });
  let hp;
  const { s } = await w.run(3, { health: i => { hp = i.playerCombatants.find(c => c.holobotId === 'ace').currentHealth; return [{ holobotId: 'ace', currentHealth: hp - 9 }]; } });
  assert.equal(s.settlement.payoutWithheld, 'daily_cap'); assert.equal(s.holosGranted, 0);
  assert.equal(w.user().holobotVitals.ace.currentHealth, hp - 9, 'the HP report is written at the cap');
});

test('P33: a resent PAID zone settle does not bump the counter again', async () => {
  const w = zoneWorld();
  w.seed({ zoneRuns: 10, zoneKits: 2 });
  const { s, settle } = await w.run(25, { bossDefeated: true });
  assert.equal(s.holosGranted, 100);
  assert.deepEqual(w.cap(), counter({ zoneRuns: 11, zoneKits: 3 }));
  const rep = await w.call(settle, T + 5);
  assert.equal(rep.alreadyProcessed, true);
  assert.deepEqual(w.cap(), counter({ zoneRuns: 11, zoneKits: 3 }), 'the replay spends no slot');
});

test('P33 item 1 (zone): a malformed counter doc caps today only; the settle rewrites it well formed, so tomorrow pays', async () => {
  const w = zoneWorld();
  w.db.put(w.capPath, { zoneRuns: 3 }); // no schemaVersion, no day
  const a = await w.run(3);
  assert.equal(a.s.settlement.payoutWithheld, 'daily_cap');
  assert.deepEqual(w.cap(), counter({ rivalWins: 60, rivalLosses: 30, zoneRuns: 30, zoneKits: 10 }), 'rewritten well formed for today');
  const b = await w.run(3, { zoneId: 'tide_hollow', at: ISSUED + DAY });
  assert.equal(b.s.holosGranted, 100, 'known-bad before the bad-counter fix: still capped the next day');
  assert.equal(w.cap().zoneRuns, 1);
});

// ---- the after-commit log line: {"event":"legacy_pay_limit","kind",counted,capped} and nothing else ----
const LOG_KEYS = ['event', 'kind', 'counted', 'capped'];
async function payLimitLines(fn) {
  const real = console.info, lines = [];
  console.info = (...args) => { lines.push(args.map(String).join(' ')); };
  try { await fn(); } finally { console.info = real; }
  return lines.filter(l => l.includes('legacy_pay_limit'));
}
const assertSafe = (lines, uid, ids) => {
  for (const l of lines) {
    assert.deepEqual(Object.keys(JSON.parse(l)), LOG_KEYS, `only the four fields: ${l}`);
    assert.equal(l.includes(uid), false, 'no uid in the line');
    for (const id of ids) assert.equal(l.includes(id), false, 'no battle or run id in the line');
    assert.equal(/\d/.test(l), false, 'no amount or counter value in the line');
  }
};

test('P33 log: one line per first-time rival settle the limit ruled on (paid, capped); none for a resend', async () => {
  const w = rivalWorld();
  w.seed({ rivalWins: 59 });
  let a, b, rep;
  const paid = await payLimitLines(async () => { a = await w.fight(true); });
  assert.deepEqual(paid.map(l => JSON.parse(l)), [{ event: 'legacy_pay_limit', kind: 'rival_win', counted: true, capped: false }]);
  const resent = await payLimitLines(async () => { rep = await w.call({ operation: 'settle', battleId: a.i.battleId, didWin: true, fielded: ['ace'] }, T + L.RIVAL_MIN_WIN_MS + 5); });
  assert.equal(rep.alreadyProcessed, true); assert.deepEqual(resent, [], 'a resend that is not counted again logs nothing');
  const capped = await payLimitLines(async () => { b = await w.fight(true, T + NEXT); });
  assert.equal(b.s.payoutWithheld, 'daily_cap');
  assert.deepEqual(capped.map(l => JSON.parse(l)), [{ event: 'legacy_pay_limit', kind: 'rival_win', counted: false, capped: true }]);
  const loss = await payLimitLines(async () => { await w.fight(false, T + 2 * NEXT); });
  assert.deepEqual(loss.map(l => JSON.parse(l)), [{ event: 'legacy_pay_limit', kind: 'rival_loss', counted: true, capped: false }]);
  assertSafe([...paid, ...capped, ...loss], w.uid, [a.i.battleId, b.i.battleId]);
});

test('P33 log: one line per first-time plain zone settle (zone_run paid / capped, boss_kit at the kit limit); none for a resend', async () => {
  const w = zoneWorld();
  w.seed({ zoneRuns: 29, zoneKits: 10 });
  let a, b;
  const boss = await payLimitLines(async () => { a = await w.run(25, { bossDefeated: true }); });
  assert.deepEqual(boss.map(l => JSON.parse(l)), [{ event: 'legacy_pay_limit', kind: 'boss_kit', counted: true, capped: true }], 'run paid and counted, kit held back');
  assert.deepEqual((await payLimitLines(() => w.call(a.settle, T + 5))), [], 'resend: no line');
  const capped = await payLimitLines(async () => { b = await w.run(3, { zoneId: 'tide_hollow', at: T + 1 }); });
  assert.deepEqual(capped.map(l => JSON.parse(l)), [{ event: 'legacy_pay_limit', kind: 'zone_run', counted: false, capped: true }]);
  const p = zoneWorld(); p.seed({ zoneRuns: 3 });
  let c;
  const plain = await payLimitLines(async () => { c = await p.run(3); });
  assert.deepEqual(plain.map(l => JSON.parse(l)), [{ event: 'legacy_pay_limit', kind: 'zone_run', counted: true, capped: false }]);
  assertSafe([...boss, ...capped], w.uid, [a.i.runId, b.i.runId]); assertSafe(plain, p.uid, [c.i.runId]);
});

test('P33 log: a logging fault cannot fail a committed settle', async () => {
  const real = console.info;
  console.info = () => { throw new Error('log sink down'); };
  try {
    const w = rivalWorld(); w.seed({ rivalWins: 3 });
    const { s } = await w.fight(true);
    assert.equal(s.holosGranted, 100); assert.equal(w.cap().rivalWins, 4);
    const z = zoneWorld(); z.seed({ zoneRuns: 3 });
    const r = await z.run(3);
    assert.equal(r.s.holosGranted, 100); assert.equal(z.cap().zoneRuns, 4);
  } finally { console.info = real; }
});

test('boss kit: through the store, a boss run at the kit limit says why there is no Repair Kit; one below it says 1', async () => {
  const at = zoneWorld(); at.seed({ zoneRuns: 5, zoneKits: 10 });
  const capped = await at.run(25, { bossDefeated: true });
  assert.deepEqual([capped.s.holosGranted, capped.s.bossRepairKitsGranted, capped.s.bossRepairKitWithheld], [100, 0, 'daily_cap']);
  const below = zoneWorld(); below.seed({ zoneRuns: 5, zoneKits: 9 });
  const paid = await below.run(25, { bossDefeated: true });
  assert.equal(paid.s.bossRepairKitsGranted, 1); assert.equal('bossRepairKitWithheld' in paid.s, false);
  assert.equal('bossRepairKitsGranted' in (await zoneWorld().run(3)).s, false, 'no boss, no field');
});
