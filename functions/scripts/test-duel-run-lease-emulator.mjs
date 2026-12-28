// duel-run-lease-1 (owner ruling 1, 2026-12-02), E1-E10: the duel-healing run lease
// against the Firestore emulator, through the host's own transactions in the order Unity / Lite send them. Each test says what
// today's host (51155cf) does instead. Every clock is explicit (the transact* `now`), so no test depends on the wall clock.
// E11-E12: R1 with legacy rows that already carry the heal, and R1 / 'capped' through the live
// input-log settle. E13: R1 after the onboarding mentor-loss restore (every paid heal goes back on top of the issued rows).
// E14 (heal-end fix 2026-12-04, from a reported duel): a bot KO'd in a legacy duel and patched on the bench above its issued HP lands on its
// presented HP (its heal end), with an old build's rows (no row for it) and a fixed build's rows (a row for every healed bot), and
// after a lapse ('capped'). E12's KUMA (healed, never fielded) now stops at its heal end too (no regen on top inside the run).
// E15: the run settle and the rival settle of one battle sent together, in both commit orders: both succeed, with no
// lock deadlock (before the fix the rival settle failed INVALID_ARGUMENT "Transaction is invalid or closed" about 9 s in; wall-clock
// bounds). The two commit-race tests are characterisation tests: they pass without the fix too.
// E16 (C4.3, lapse heal drop): a bot that FOUGHT, was benched and healed, then the run lapses before the receipt settle ('capped'):
// it keeps its paid heal (fight row + heal, R1's number), on the live input-log and the resolver branches. Red on 51155cf..dbe3be7.
// The lease module is not imported: on the unfixed tree each test runs and fails on its own assertion (red per test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { T as ZONE_T, CONFIG, profile as zoneProfile } from './zone-expedition-fixtures.mjs';
import { F, recordFightLog, smartPlayer } from './lib/fight-replay-helpers.mjs';
import { ajv2020 } from './lib/ajv2020.mjs';
const require = createRequire(import.meta.url);
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') || !process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw Error('Demo loopback emulator required');
const { db } = require('../lib/admin.js');
const { transactDuelHealing } = require('../lib/duels/duelHealingHost.js');
const { transactDesktopItems } = require('../lib/vendors/desktopItemsHost.js');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const { transactWorkshopHeal } = require('../lib/workshop/workshopHealHost.js');
const { transactExpedition } = require('../lib/holozone/expeditionStore.js');
const { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js');
const { transactArenaMatch } = require('../lib/arena/arenaMatchStore.js');
const { transactPvpDaily } = require('../lib/pvp/pvpDailyStore.js');
const { buildPlayerCombatants } = require('../lib/lib/rivalLadder.js');
const { effectiveHealth } = require('../lib/lib/autoHeal.js');
const { ledgerHealthAfterFight } = require('../lib/lib/partStats.js');

const LEASE_MS = 360_000, MIN = 60_000;   // DUEL_RUN_LEASE_MS (6 min from issue)
const ISSUE_REPLY_KEYS = ['fielded', 'heals', 'issuedAtMs', 'open', 'runId', 'schemaVersion', 'squad', 'switchLockedUntilMs', 'vitals'];
let serial = 0;
const BOTS = [{ name: 'SHADOW', level: 1 }, { name: 'ACE', level: 1 }, { name: 'KUMA', level: 1 }];
const setup = async (extra = {}) => {
  const uid = 'runlease_' + Date.now() + '_' + serial++;
  await db.doc(`users/${uid}`).set({ storyFlags: { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: true }, holobots: BOTS,
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['shadow', 'ace', 'kuma'] }, emergencyPatches: 2, itemStocks: { repair_kit: 3, full_restore: 1 }, ...extra });
  return uid;
};
const get = async uid => (await db.doc(`users/${uid}`).get()).data();
const runDoc = async uid => (await db.doc(`duelHealingRuns/${uid}`).get()).data();
const code = e => e?.code ?? e?.message;
const duel = (uid, data, now) => transactDuelHealing(db, uid, { schemaVersion: 'duel-healing-1', ...data }, now);
const item = (uid, itemId, holobotId, requestId, now) => transactDesktopItems(db, uid, { schemaVersion: 'desktop-items-2', operation: 'use', itemId, holobotId, requestId }, now);
const rival = (uid, data, now, options) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', ...data }, now, undefined, options);
const rearm = uid => db.doc(`rivalBattles/${uid}`).set({ rivalLastSettledAtMs: {} }, { merge: true });
const hp = (p, id) => p.holobotVitals[id].currentHealth;
/** A hurt ledger at `now` (the rival-healing tests' shape): a first rival issue seeds every squad row at max, a loss settle leaves 40 %. */
async function hurtSquad(now, extra) {
  const uid = await setup(extra);
  const first = await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now);
  await rival(uid, { operation: 'settle', battleId: first.battleId, didWin: false, healthSchema: 'rival-health-1', health: first.playerCombatants.map(p => ({ holobotId: p.holobotId, currentHealth: Math.floor(p.currentHealth * .4) })) }, now + 100);
  await rearm(uid);
  return { uid, firstBattle: first.battleId };
}
/** A run doc exactly as duelHealingHost issue writes it, from the ledger (a pre-deploy record has no leaseExpiresAtMs). */
async function seedRun(uid, { issuedAtMs, rivalBattleId = null, fielded = ['shadow'], heals = [] }) {
  const p = await get(uid), squad = ['shadow', 'ace', 'kuma'];
  const rec = { schemaVersion: 'duel-healing-1', runId: 'seeded_' + uid, open: true, squad, fielded, vitals: Object.fromEntries(squad.map(id => [id, { currentHealth: hp(p, id), maxHealth: p.holobotVitals[id].maxHealth }])),
    heals, switchLockedUntilMs: 0, issuedAtMs, rivalBattleId };
  await db.doc(`duelHealingRuns/${uid}`).set(rec);
  return rec;
}
const healEvent = (holobotId, before, after, usedAtMs) => ({ requestId: 'seeded_heal', itemId: 'item.repair_kit', holobotId, before, after, usedAtMs });
let settleShape;
function settleReplyValid(reply) {   // read lazily: the unfixed tree has no Schemas/duel-healing-1.schema.json on the host side
  if (!settleShape) { const { oneOf: _o, ...defs } = JSON.parse(readFileSync(new URL('../../Schemas/duel-healing-1.schema.json', import.meta.url))); settleShape = ajv2020().compile({ ...defs, $ref: '#/$defs/settleReply' }); }
  return settleShape(reply) || assert.fail(JSON.stringify(settleShape.errors));
}

// ---------------------------------------------------------------- E1 R2 lapse

test('E1 a lapsed bound run (its battle long settled, one paid heal) no longer blocks the rival issue: closed "lapsed", the heal written', async () => {
  const now = Date.now(), { uid, firstBattle } = await hurtSquad(now);
  const kuma = (await get(uid)).holobotVitals.kuma;
  await seedRun(uid, { issuedAtMs: now - 7 * MIN, rivalBattleId: firstBattle, heals: [healEvent('kuma', kuma.currentHealth, kuma.currentHealth + 40, now - 6 * MIN)] });
  const issue = await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 1000);   // today: too_many_open
  assert.ok(issue.battleId, 'the rival issue succeeds');
  const doc = await runDoc(uid);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'lapsed']);
  assert.equal(doc.settlement.alreadyProcessed, false);
  assert.equal(hp(await get(uid), 'kuma'), Math.min(kuma.maxHealth, kuma.currentHealth + 40), 'ledger + the paid heal (the issue serves it)');
  assert.equal(issue.playerCombatants.find(p => p.holobotId === 'kuma').currentHealth, Math.min(kuma.maxHealth, kuma.currentHealth + 40));
});

test('E1 control: the same run 1 minute old still holds the lease (too_many_open) and stays open', async () => {
  const now = Date.now(), { uid, firstBattle } = await hurtSquad(now);
  await seedRun(uid, { issuedAtMs: now - MIN, rivalBattleId: firstBattle });
  await assert.rejects(() => rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 1000), e => code(e) === 'too_many_open');
  assert.equal((await runDoc(uid)).open, true);
});

// ---------------------------------------------------------------- E2 R1 on forfeit / left_before_fight / replay_mismatch

const LIVE = { fightReplay: true, issueLegacy: false, allowLegacySettlement: false, fightSeed: () => '6a'.repeat(32) };
const LIVE_BOTS = ['SHADOW', 'ACE', 'KUMA'].map(name => ({ name, level: 30, experience: 0, nextLevelExp: 400, attributePoints: 0 }));
/** Hurt ledger, then a live (input-log) rival issue, the run opened inside it (bound) and a paid bench heal on KUMA. */
async function liveDuelWithBenchHeal(now) {
  const { uid } = await hurtSquad(now, { holobots: LIVE_BOTS, holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 } });
  const issue = await rival(uid, { operation: 'issue', duelInputs: 'duel-inputs-2' }, now + 1000, LIVE);
  assert.equal(issue.duel.mode, 'input-log');
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 2000);
  assert.equal((await runDoc(uid)).rivalBattleId, issue.battleId, 'bound to the live battle');
  const healed = await item(uid, 'item.repair_kit', 'kuma', 'bench', now + 3000);
  assert.equal(healed.result.kind, 'duel_repair');
  return { uid, issue, run, delta: healed.result.currentHealth - run.vitals.kuma.currentHealth, kumaAfter: healed.result.currentHealth, issuedAt: now + 1000 };
}
async function assertClosedWithIssueHpPlusHeal(uid, run, delta) {
  const doc = await runDoc(uid), p = await get(uid);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'battle_closed'], 'R1: the run closed with its battle');
  settleReplyValid(doc.settlement);
  assert.equal(hp(p, 'shadow'), run.vitals.shadow.currentHealth, 'the fielded bot keeps its issue row (HP as issued)');
  assert.equal(hp(p, 'kuma'), Math.min(run.vitals.kuma.maxHealth, run.vitals.kuma.currentHealth + delta), 'the bench bot: issue row + the paid heal');
  assert.equal(doc.settlement.vitals.kuma.currentHealth, hp(p, 'kuma'));
}

test('E2 R1 forfeit: the bound run closes "battle_closed" (issue rows + paid heal) and the next rival issue is not blocked', async () => {
  const now = Date.now(), { uid, issue, run, delta } = await liveDuelWithBenchHeal(now);
  const r = await rival(uid, { operation: 'forfeit', battleId: issue.battleId }, now + 10_000, LIVE);
  assert.equal(r.closedBy, 'forfeit');
  await assertClosedWithIssueHpPlusHeal(uid, run, delta);   // today: the run stays open, the ledger keeps the issue rows
  await rearm(uid);
  assert.ok((await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 11_000)).battleId, 'today: too_many_open');
  // the run's own late settle replays the R1 settlement
  const late = await duel(uid, { operation: 'settle', runId: run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: 0 })) }, now + 12_000);
  assert.equal(late.alreadyProcessed, true); settleReplyValid(late);
  assert.equal(hp(await get(uid), 'shadow'), run.vitals.shadow.currentHealth, 'the late settle writes nothing');
});

test('E2 R1 left_before_fight inside the window: the same closure', async () => {
  const now = Date.now(), { uid, issue, run, delta, issuedAt } = await liveDuelWithBenchHeal(now);
  const r = await rival(uid, { operation: 'forfeit', battleId: issue.battleId, leftBeforeFight: true }, issuedAt + 5_000, LIVE);
  assert.equal(r.closedBy, 'left_before_fight');
  await assertClosedWithIssueHpPlusHeal(uid, run, delta);
});

test('E2 R1 replay_mismatch: the battle closes as the forfeit loss and its run closes with it', async () => {
  const now = Date.now(), { uid, issue, run, delta } = await liveDuelWithBenchHeal(now);
  const log = F.parseInputLog(recordFightLog(issue.duel, smartPlayer(issue.duel, 'ace', 'Legendary')).wire);
  for (let t = 0; t < log.tickCount; t++) log.sides[0].ticks[t] = { ...log.sides[0].ticks[t], moveX: -127, moveZ: 0 };
  await assert.rejects(() => rival(uid, { operation: 'settle', battleId: issue.battleId, inputLog: F.inputLogToWire(log) }, now + 10_000, LIVE), e => code(e) === 'replay_mismatch');
  await assertClosedWithIssueHpPlusHeal(uid, run, delta);
});

// ---------------------------------------------------------------- E3 / E4 R1 in the rival settle

/** Legacy health path (Unity's town rival duel): rival issue, run bound, a paid bench heal on KUMA; rows as Unity presents them. */
async function townDuelWithBenchHeal(now) {
  const { uid } = await hurtSquad(now);
  const issue = await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 1000);
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 2000);
  const healed = await item(uid, 'item.repair_kit', 'kuma', 'bench', now + 3000);
  const shadowEnd = Math.floor(run.vitals.shadow.currentHealth / 2);
  const rows = [{ holobotId: 'shadow', currentHealth: shadowEnd }, { holobotId: 'ace', currentHealth: run.vitals.ace.currentHealth }, { holobotId: 'kuma', currentHealth: healed.result.currentHealth }];
  return { uid, issue, run, rows, shadowEnd, delta: healed.result.currentHealth - run.vitals.kuma.currentHealth };
}

test('E3 R1 rival settle first, the run settle never sent: fight rows (capped at issue) + the paid heal; the run closes', async () => {
  const now = Date.now(), { uid, issue, run, rows, shadowEnd, delta } = await townDuelWithBenchHeal(now);
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: rows }, now + 5000);
  const p = await get(uid), doc = await runDoc(uid);
  assert.equal(hp(p, 'shadow'), shadowEnd, 'today: the issue row (the HP was skipped because the battle is bound)');
  assert.equal(hp(p, 'kuma'), Math.min(run.vitals.kuma.maxHealth, run.vitals.kuma.currentHealth + delta));
  assert.equal(hp(p, 'ace'), run.vitals.ace.currentHealth);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'battle_closed']);
  assert.deepEqual(doc.settlement.vitals.shadow, { currentHealth: shadowEnd, maxHealth: run.vitals.shadow.maxHealth });
});

test('E3 control: run settle first, then the rival settle: exactly the presented rows (today\'s desktop path)', async () => {
  const now = Date.now(), { uid, issue, run, rows } = await townDuelWithBenchHeal(now);
  await duel(uid, { operation: 'settle', runId: run.runId, health: rows }, now + 4000);
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: rows }, now + 5000);
  const p = await get(uid);
  for (const row of rows) assert.equal(hp(p, row.holobotId), row.currentHealth, row.holobotId);
  assert.equal((await runDoc(uid)).closedBy, undefined, 'closed by its own settle');
});

test('E4 rival settle first, then the run settle: alreadyProcessed with a valid settleReply; HP = rows capped at issue + heal', async () => {
  const now = Date.now(), { uid, issue, run, rows, shadowEnd, delta } = await townDuelWithBenchHeal(now);
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: rows }, now + 5000);
  const late = await duel(uid, { operation: 'settle', runId: run.runId, health: rows }, now + 6000);
  assert.equal(late.alreadyProcessed, true, 'today: the run settle lands and writes the presented rows');
  settleReplyValid(late);
  const p = await get(uid);
  assert.equal(hp(p, 'shadow'), shadowEnd);
  assert.equal(hp(p, 'kuma'), Math.min(run.vitals.kuma.maxHealth, run.vitals.kuma.currentHealth + delta));
});

// ---------------------------------------------------------------- E11 R1 legacy rows that already carry the heal

/**
 * Legacy town duel from full HP: the run fields SHADOW, SHADOW is hurt (observe), switched out (deploy ACE) and healed on the bench,
 * so it ends BELOW its issued HP and Unity sends its row (HolobotHealthObservation.Lowered: only bots strictly below their issued HP,
 * floored to 2 decimals). ACE takes a hit; KUMA is untouched and sends no row. The same rows are what an abandon's lost settle sends.
 */
async function townDuelHurtBenchHeal(now) {
  const uid = await setup();
  const issue = await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now);   // a first issue seeds every row at max
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 1000);
  assert.equal((await runDoc(uid)).rivalBattleId, issue.battleId, 'bound to the town battle');
  const hurt = Math.floor(run.vitals.shadow.maxHealth * .2);
  await duel(uid, { operation: 'observe', runId: run.runId, health: [{ holobotId: 'shadow', currentHealth: hurt }] }, now + 2000);
  await duel(uid, { operation: 'deploy', runId: run.runId, fielded: ['ace'] }, now + 3000);
  const healed = await item(uid, 'item.repair_kit', 'shadow', 'bench_shadow', now + 7000);   // after the 3 s switch lock
  assert.equal(healed.result.kind, 'duel_repair');
  const presented = { shadow: healed.result.currentHealth, ace: Math.floor(run.vitals.ace.currentHealth * .7), kuma: run.vitals.kuma.currentHealth };
  assert.ok(presented.shadow < run.vitals.shadow.currentHealth, 'SHADOW ends below its issued HP, so Unity sends its row');
  const floor2 = v => Math.floor(v * 100) / 100;
  const rows = [{ holobotId: 'shadow', currentHealth: floor2(presented.shadow) }, { holobotId: 'ace', currentHealth: floor2(presented.ace) }];
  return { uid, issue, run, rows, presented, delta: healed.result.currentHealth - hurt };
}

test('E11 R1 legacy rows, rival settle first: a hurt, benched and healed bot keeps its presented row (its heal is not added twice)', async () => {
  const now = Date.now(), { uid, issue, run, rows, presented, delta } = await townDuelHurtBenchHeal(now);
  assert.ok(delta > 0);
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: rows }, now + 30_000);
  const p = await get(uid), doc = await runDoc(uid);
  // a host that adds the heal again: SHADOW = min(max, row + delta) (the heal counted twice); 51155cf: SHADOW and ACE left at their issue rows, run open
  assert.equal(hp(p, 'shadow'), rows[0].currentHealth, 'SHADOW: its presented row, the heal counted once');
  assert.equal(hp(p, 'ace'), rows[1].currentHealth, 'ACE: its presented row');
  assert.equal(hp(p, 'kuma'), presented.kuma, 'KUMA: untouched');
  assert.deepEqual([doc.open, doc.closedBy], [false, 'battle_closed']);
  settleReplyValid(doc.settlement);
  assert.deepEqual(doc.settlement.vitals.shadow, { currentHealth: rows[0].currentHealth, maxHealth: run.vitals.shadow.maxHealth });
  const late = await duel(uid, { operation: 'settle', runId: run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: presented[id] })) }, now + 31_000);
  assert.equal(late.alreadyProcessed, true, 'the run\'s late settle replays');
  assert.equal(hp(await get(uid), 'shadow'), rows[0].currentHealth);
});

test('E11 control: the same duel, run settle first: the presented rows (the other landing order agrees with R1)', async () => {
  const now = Date.now(), { uid, issue, rows, presented } = await townDuelHurtBenchHeal(now);
  await duel(uid, { operation: 'settle', runId: (await runDoc(uid)).runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: presented[id] })) }, now + 29_000);
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: rows }, now + 30_000);
  const p = await get(uid);
  for (const id of ['shadow', 'ace', 'kuma']) assert.equal(hp(p, id), presented[id], id);
  assert.equal((await runDoc(uid)).closedBy, undefined, 'closed by its own settle');
  for (const row of rows) assert.equal(row.currentHealth, presented[row.holobotId], 'this fixture\'s rows need no 2-decimal floor, so both orders write the same HP');
});

// ---------------------------------------------------------------- E12 R1 / capped through the live input-log settle

// a Rookie-rank player wins this fixed-seed fight but takes real damage (SHADOW 166 -> 51), so the replay row is far from the issue row
const liveLog = d => recordFightLog(d, smartPlayer(d, 'ace', 'Rookie')).wire;
/** What the live settle writes for each bot: a fielded bot gets its replay row on the ledger scale (capped at issue, never above the
 * effective ledger); KUMA (healed, never fielded) gets `kumaAfter`. */
function assertLiveSettleHp(p, battle, receipt, stored, at, kumaAfter) {
  for (const f of receipt.playerFinal.filter(x => x.fielded)) {
    const issued = battle.issuedVitals[f.holobotId], row = Math.min(issued.currentHealth, ledgerHealthAfterFight(f.currentHealth, f.maxHealth, issued));
    assert.equal(hp(p, f.holobotId), Math.min(effectiveHealth(stored[f.holobotId], at), row), f.holobotId + ': its replay row (51155cf: left at its issue row)');
  }
  assert.equal(hp(p, 'kuma'), kumaAfter, 'KUMA: its ledger + the paid bench heal, at most its heal end');
}

test('E12 R1 through the live input-log settle (the default rival path): replay rows for the fielded bots, the bench heal lands, the run closes', async () => {
  const now = Date.now(), { uid, issue, run, delta, kumaAfter, issuedAt } = await liveDuelWithBenchHeal(now);
  const at = issuedAt + 30_000;   // past RIVAL_MIN_WIN_MS (a sooner win is too_fast), well inside the run's 6-minute lease
  const stored = (await get(uid)).holobotVitals;
  const settled = await rival(uid, { operation: 'settle', battleId: issue.battleId, inputLog: liveLog(issue.duel) }, at, LIVE);
  assert.ok(settled.fightReceipt?.verified, 'a verified live settle');
  assert.equal(settled.fightReceipt.playerFinal.find(f => f.holobotId === 'kuma').fielded, false, 'KUMA sat on the bench the whole fight');
  const battle = (await db.doc(`rivalBattles/${uid}/battles/${issue.battleId}`).get()).data(), p = await get(uid), doc = await runDoc(uid);
  assertLiveSettleHp(p, battle, settled.fightReceipt, stored, at, Math.min(run.vitals.kuma.maxHealth, effectiveHealth(stored.kuma, at) + delta, kumaAfter));
  assert.deepEqual([doc.open, doc.closedBy], [false, 'battle_closed'], 'R1 closed the run in the settle (51155cf: still open)');
  settleReplyValid(doc.settlement);
  assert.equal(doc.settlement.vitals.kuma.currentHealth, hp(p, 'kuma'));
  const late = await duel(uid, { operation: 'settle', runId: run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: 0 })) }, at + 1000);
  assert.equal(late.alreadyProcessed, true); settleReplyValid(late);
});

test('E12 capped: the run lapses before the live settle lands; the settle\'s own sweep closes it "lapsed", then the replay rows land and the heal stays', async () => {
  const now = Date.now(), { uid, issue, run, delta, kumaAfter } = await liveDuelWithBenchHeal(now);
  const at = now + 2000 + LEASE_MS + 1000;   // the run (issued at now + 2000) is past its lease; the live battle (2 h TTL) is still open
  const stored = (await get(uid)).holobotVitals;
  const settled = await rival(uid, { operation: 'settle', battleId: issue.battleId, inputLog: liveLog(issue.duel) }, at, LIVE);
  assert.equal(settled.fightReceipt.playerFinal.find(f => f.holobotId === 'kuma').fielded, false);
  const battle = (await db.doc(`rivalBattles/${uid}/battles/${issue.battleId}`).get()).data(), p = await get(uid), doc = await runDoc(uid);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'lapsed'], 'R2 at the settle\'s pre-sweep, not R1 (51155cf: still open)');
  // heal-end fix: the lapse stops KUMA at its heal end (before: + the 6 minutes' regen since the issue)
  assertLiveSettleHp(p, battle, settled.fightReceipt, stored, at, Math.min(run.vitals.kuma.maxHealth, effectiveHealth(stored.kuma, at) + delta, kumaAfter));
  assert.equal(doc.settlement.vitals.kuma.currentHealth, hp(p, 'kuma'), 'the lapse wrote the heal, and the capped settle kept it');
  const late = await duel(uid, { operation: 'settle', runId: run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: 0 })) }, at + 1000);
  assert.equal(late.alreadyProcessed, true); settleReplyValid(late);
});

test('E17 live, the run settles first with HP of another scale: the ledger keeps its rows, then the replay rows and the bench heal land, as when the rival settles first', async () => {
  const now = Date.now(), { uid, issue, run, delta, kumaAfter, issuedAt } = await liveDuelWithBenchHeal(now), at = issuedAt + 30_000, stored = (await get(uid)).holobotVitals;
  const s = await duel(uid, { operation: 'settle', runId: run.runId, health: [59.136, 0, 0].map((currentHealth, i) => ({ holobotId: ['shadow', 'ace', 'kuma'][i], currentHealth })) }, at - 60);
  settleReplyValid(s); assert.equal(s.alreadyProcessed, false);
  let p = await get(uid); for (const id of ['shadow', 'ace']) assert.deepEqual(p.holobotVitals[id], stored[id], id);
  const settled = await rival(uid, { operation: 'settle', battleId: issue.battleId, inputLog: liveLog(issue.duel) }, at, LIVE); assert.ok(settled.fightReceipt?.verified);
  p = await get(uid); assertLiveSettleHp(p, (await db.doc(`rivalBattles/${uid}/battles/${issue.battleId}`).get()).data(), settled.fightReceipt, stored, at, hp(p, 'kuma'));
  assert.ok(Math.abs(hp(p, 'kuma') - Math.min(run.vitals.kuma.maxHealth, run.vitals.kuma.currentHealth + delta)) < 0.1 && kumaAfter > run.vitals.kuma.currentHealth, 'KUMA keeps the paid heal');
});

// ---------------------------------------------------------------- E13 R1 after the mentor-loss restore (the mentor-loss exception)

/**
 * The onboarding mentor duel (onboarding step 3; DECISIONS #72.3: its loss costs no HP) is a legacy town duel, and phones now open a
 * run inside it. The squad starts hurt (96 % of max, stamped at the issue, so no regen inside the test). SHADOW, fielded first, is
 * hurt (observe), benched (deploy ACE) and healed by a Repair Kit: it ends at 90 % of max (the 40 % KO-fallback floor plus the Kit's
 * half), still BELOW its issued HP, so Unity sends its row. The mentor loss puts every issued row back, so R1 must add SHADOW's whole
 * heal on top of it; the legacy row rule (rowHealDeltas: nothing for a row below its issued HP) would drop the paid heal.
 */
async function mentorDuelHurtBenchHeal(now) {
  const max = Object.fromEntries(buildPlayerCombatants({ holobots: BOTS }, ['shadow', 'ace', 'kuma']).map(c => [c.holobotId, c.maxHealth]));
  const uid = await setup({ onboarding: { step: 3, skipped: false, stepAt: now },
    holobotVitals: Object.fromEntries(Object.entries(max).map(([id, m]) => [id, { currentHealth: Math.floor(m * .96), maxHealth: m, hpUpdatedAt: now }])) });
  const issue = await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now);
  const battle = (await db.doc(`rivalBattles/${uid}/battles/${issue.battleId}`).get()).data(), issued = battle.issuedVitals;
  assert.equal(battle.onboardingMentor, true, 'the mentor-issued battle (onboarding step 3)');
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 1000);
  assert.equal((await runDoc(uid)).rivalBattleId, issue.battleId, 'bound to the mentor battle');
  for (const id of ['shadow', 'ace', 'kuma']) assert.deepEqual(run.vitals[id], issued[id], id + ': the run starts at the battle\'s issued row');
  assert.ok(issued.shadow.currentHealth < issued.shadow.maxHealth, 'SHADOW is hurt at the issue, so a heal on top of its issued row shows');
  const before = Math.floor(issued.shadow.maxHealth * .2);
  await duel(uid, { operation: 'observe', runId: run.runId, health: [{ holobotId: 'shadow', currentHealth: before }] }, now + 2000);
  await duel(uid, { operation: 'deploy', runId: run.runId, fielded: ['ace'] }, now + 3000);
  const healed = await item(uid, 'item.repair_kit', 'shadow', 'mentor_bench_shadow', now + 7000);   // after the 3 s switch lock
  assert.equal(healed.result.kind, 'duel_repair');
  const presented = { shadow: healed.result.currentHealth, ace: Math.floor(issued.ace.currentHealth * .7), kuma: issued.kuma.currentHealth };
  assert.ok(presented.shadow < issued.shadow.currentHealth, 'SHADOW ends below its issued HP, so Unity sends its row');
  const floor2 = v => Math.floor(v * 100) / 100;
  const rows = [{ holobotId: 'shadow', currentHealth: floor2(presented.shadow) }, { holobotId: 'ace', currentHealth: floor2(presented.ace) }];
  return { uid, issue, run, issued, rows, presented, delta: healed.result.currentHealth - before };
}

test('E13 R1 after the mentor-loss restore: rival settle first, didWin false, Unity\'s rows: the issued rows come back with the paid heal on top', async () => {
  const now = Date.now(), { uid, issue, run, issued, rows, presented, delta } = await mentorDuelHurtBenchHeal(now);
  assert.ok(delta > 0);
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: rows }, now + 30_000);
  const p = await get(uid), doc = await runDoc(uid), shadowAfter = Math.min(issued.shadow.maxHealth, issued.shadow.currentHealth + delta);
  assert.equal(p.onboarding.step, 4, 'the mentor beat is done (a mentor settle)');
  // A Kit row below the issued HP needs issued > 90 % of max, so issued + heal reaches the cap: the fixed host writes max; a host
  // that applies rowHealDeltas after the restore writes the issued row; 51155cf leaves the issued row and the run open.
  assert.equal(hp(p, 'shadow'), shadowAfter, 'SHADOW: its issued row + its paid heal (capped at max)');
  assert.ok(shadowAfter > issued.shadow.currentHealth, 'the heal shows on top of the issued row');
  assert.equal(hp(p, 'ace'), issued.ace.currentHealth, 'ACE: its issued row (a mentor loss costs no HP)');
  assert.equal(hp(p, 'kuma'), issued.kuma.currentHealth, 'KUMA: its issued row');
  assert.deepEqual([doc.open, doc.closedBy], [false, 'battle_closed']);
  settleReplyValid(doc.settlement);
  assert.equal(doc.settlement.vitals.shadow.currentHealth, shadowAfter);
  const late = await duel(uid, { operation: 'settle', runId: run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: presented[id] })) }, now + 31_000);
  assert.equal(late.alreadyProcessed, true, 'the run\'s late settle replays'); settleReplyValid(late);
  assert.equal(hp(await get(uid), 'shadow'), shadowAfter, 'and writes nothing');
});

// ---------------------------------------------------------------- E14 heal-end fix: KO'd, patched above its issue, legacy rows

/**
 * The reported duel on the real stores: a legacy town duel on a hurt squad (40 %); KUMA is fielded first and KO'd
 * (observe 0), ACE runs in (deploy), and the plate's Emergency Patch revives the benched KUMA to 65 % (the 40 % KO floor + 25 %),
 * above its issued 40 %, so an old build sends no KUMA row. ACE ends hurt; SHADOW never fights (no row).
 */
async function townDuelKoPatch(now) {
  const { uid } = await hurtSquad(now);
  const issue = await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 1000);
  const run = await duel(uid, { operation: 'issue', fielded: ['kuma'] }, now + 2000);
  assert.equal((await runDoc(uid)).rivalBattleId, issue.battleId, 'bound to the town battle');
  await duel(uid, { operation: 'observe', runId: run.runId, health: [{ holobotId: 'kuma', currentHealth: 0 }] }, now + 3000);
  await duel(uid, { operation: 'deploy', runId: run.runId, fielded: ['ace'] }, now + 4000);
  const patched = await item(uid, 'item.emergency_patch', 'kuma', 'plate_kuma', now + 8000);   // after the 3 s switch lock
  assert.equal(patched.result.kind, 'duel_repair');
  const kumaAfter = patched.result.currentHealth;
  assert.ok(kumaAfter > run.vitals.kuma.currentHealth, 'KUMA ends ABOVE its issued HP, so an old build sends no row for it');
  const floor2 = v => Math.floor(v * 100) / 100, aceEnd = floor2(run.vitals.ace.currentHealth * .5);
  const oldRows = [{ holobotId: 'ace', currentHealth: aceEnd }];
  const fixedRows = [...oldRows, { holobotId: 'kuma', currentHealth: floor2(kumaAfter) }];
  return { uid, issue, run, kumaAfter, aceEnd, oldRows, fixedRows };
}
async function assertR1KoPatch(uid, run, kumaEnd, aceEnd, now) {
  const p = await get(uid), doc = await runDoc(uid);
  assert.equal(hp(p, 'kuma'), kumaEnd, 'KUMA: its presented HP (before the fix: its issued row + the whole patch, capped at max)');
  assert.equal(hp(p, 'ace'), aceEnd, 'ACE: its row');
  assert.equal(hp(p, 'shadow'), run.vitals.shadow.currentHealth, 'SHADOW: untouched');
  assert.deepEqual([doc.open, doc.closedBy], [false, 'battle_closed']);
  settleReplyValid(doc.settlement);
  assert.equal(doc.settlement.vitals.kuma.currentHealth, kumaEnd);
  const late = await duel(uid, { operation: 'settle', runId: run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: 0 })) }, now);
  assert.equal(late.alreadyProcessed, true, 'the run\'s late settle replays'); settleReplyValid(late);
  assert.equal(hp(await get(uid), 'kuma'), kumaEnd, 'and writes nothing');
}

test('E14 the reported duel: rival settle first with an old build\'s rows (no KUMA row): KUMA lands on its patched HP, not issue + patch', async () => {
  const now = Date.now(), { uid, issue, run, kumaAfter, aceEnd, oldRows } = await townDuelKoPatch(now);
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: oldRows }, now + 30_000);
  await assertR1KoPatch(uid, run, kumaAfter, aceEnd, now + 31_000);
});

test('E14 a fixed build\'s rows (KUMA\'s row above its issued HP): the same HP; control: the run settle first writes the same rows', async () => {
  const now = Date.now(), { uid, issue, run, aceEnd, fixedRows } = await townDuelKoPatch(now);
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: fixedRows }, now + 30_000);
  await assertR1KoPatch(uid, run, fixedRows[1].currentHealth, aceEnd, now + 31_000);
  const c = await townDuelKoPatch(now), presented = { shadow: c.run.vitals.shadow.currentHealth, ace: c.aceEnd, kuma: c.fixedRows[1].currentHealth };
  await duel(c.uid, { operation: 'settle', runId: c.run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: presented[id] })) }, now + 29_000);
  await rival(c.uid, { operation: 'settle', battleId: c.issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: c.fixedRows }, now + 30_000);
  const p = await get(c.uid);
  for (const id of ['shadow', 'ace', 'kuma']) assert.equal(hp(p, id), presented[id], 'control ' + id);
});

test('E14 capped: the run lapses before the rival settle; a fixed build\'s KUMA row is not cut back to its issued HP', async () => {
  const now = Date.now(), { uid, issue, run, kumaAfter, aceEnd, fixedRows } = await townDuelKoPatch(now);
  const at = now + 2000 + LEASE_MS + 1000;   // the run (issued at now + 2000) is past its lease; the battle (2 h TTL) is still open
  await rival(uid, { operation: 'settle', battleId: issue.battleId, didWin: false, healthSchema: 'rival-health-1', health: fixedRows }, at);
  const p = await get(uid), doc = await runDoc(uid);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'lapsed'], 'R2 at the settle\'s pre-sweep');
  assert.equal(doc.settlement.vitals.kuma.currentHealth, kumaAfter, 'the lapse wrote KUMA\'s heal end (before the fix: issue + patch, capped at max)');
  assert.equal(hp(p, 'kuma'), fixedRows[1].currentHealth, 'KUMA: its row (before the fix: cut to its issued row, the patch lost)');
  assert.equal(hp(p, 'ace'), aceEnd);
  assert.ok(run.vitals.kuma.currentHealth < fixedRows[1].currentHealth);
});

// ---------------------------------------------------------------- E15 both settles of one battle at the same moment

/**
 * Unity sends the run settle (duelHealingHost) and the rival settle (rivalBattleHost) of a phone duel at the same moment. Both
 * transactions read users/{uid} and duelHealingRuns/{uid}, and both write users/{uid}. Before the fix the
 * rival settle read the run AFTER it already held users/{uid}; the run settle's commit held the run and waited for users/{uid}, so
 * the read waited on the commit and the commit on the read. The emulator breaks such a wait after its lock timeout (about 2 s,
 * measured here); when the read lost, the client re-sent it on its closed transaction and the call failed INVALID_ARGUMENT after
 * about 9 s, leaving the battle unsettled. `hookedDb` pins an interleaving: `read` runs before each transactional read (path,
 * attempt), `beforeCommit` / `done` around the end of the callback (the commit follows `done`). The emulator is the real one.
 */
const LOCK_FREE_MS = 1500, RACE_MS = 5000, HOLD_MS = 300;   // < the 2 s lock timeout; one lock timeout + a retry (before the fix: ~9 s)
const sleep = ms => new Promise(r => setTimeout(r, ms));
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function hookedDb(hooks) {
  const wrapTx = (tx, n) => new Proxy(tx, { get(t, k) {
    if (k === 'get') return async (ref, ...rest) => { await hooks.read?.(ref.path, n); return t.get(ref, ...rest); };
    if (k === 'getAll') return async (...refs) => { for (const r of refs) if (r?.path) await hooks.read?.(r.path, n); return t.getAll(...refs); };
    const v = t[k]; return typeof v === 'function' ? v.bind(t) : v;
  } });
  return new Proxy(db, { get(target, key) {
    if (key === 'runTransaction') return (fn, opts) => { let attempt = 0; return target.runTransaction(async tx => {
      const n = ++attempt, out = await fn(wrapTx(tx, n)); await hooks.beforeCommit?.(n); hooks.done?.(n); return out; }, opts); };
    const v = target[key]; return typeof v === 'function' ? v.bind(target) : v;
  } });
}
/** Hold the first attempt's first read of `collection` until the other side's commit is under way (+ HOLD_MS). */
const holdAtRead = (collection, gate) => { let fired = false; return async (path, n) => {
  if (n === 1 && !fired && path.split('/')[0] === collection) { fired = true; gate.reached.resolve(); await gate.commit.promise; await sleep(HOLD_MS); } }; };
const gate = () => ({ reached: defer(), commit: defer() });
const timed = async f => { const t0 = Date.now(); try { return { ok: true, r: await f(), ms: Date.now() - t0 }; } catch (e) { return { ok: false, err: code(e), detail: String(e?.message ?? e), ms: Date.now() - t0 }; } };
/** E14's KO + patch town duel; KUMA's presented HP is its heal end, a 2-decimal number, so both landing orders write the same rows. */
async function raceDuel(now) {
  const d = await townDuelKoPatch(now);
  assert.equal(Math.floor(d.kumaAfter * 100) / 100, d.kumaAfter);
  const presented = { shadow: d.run.vitals.shadow.currentHealth, ace: d.aceEnd, kuma: d.kumaAfter };
  const holos = (await get(d.uid)).holosTokens ?? 0;
  const runSettle = (dbx, at) => transactDuelHealing(dbx, d.uid, { schemaVersion: 'duel-healing-1', operation: 'settle', runId: d.run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: presented[id] })) }, at);
  const rivalSettle = (dbx, rows, at) => transactRivalBattle(dbx, d.uid, { schemaVersion: 'rival-battle-3', operation: 'settle', battleId: d.issue.battleId, didWin: true, healthSchema: 'rival-health-1', health: rows }, at);
  return { ...d, presented, holos, runSettle, rivalSettle };
}
/** Both calls succeeded inside `bound`; the battle is settled once (a win, its Holos paid once); the ledger is the presented rows
 * (heal-end cap); both replays answer alreadyProcessed and write nothing. */
async function assertRaceSettled(d, heal, riv, bound, rows, at) {
  assert.ok(riv.ok, `rival settle failed: ${riv.err} ${riv.detail ?? ''} after ${riv.ms} ms (before the fix: INVALID_ARGUMENT, Transaction is invalid or closed)`);
  assert.ok(heal.ok, `run settle failed: ${heal.err} ${heal.detail ?? ''} after ${heal.ms} ms`);
  assert.ok(riv.ms < bound && heal.ms < bound, `rival ${riv.ms} ms, run ${heal.ms} ms: over ${bound} ms`);
  const battle = (await db.doc(`rivalBattles/${d.uid}/battles/${d.issue.battleId}`).get()).data(), doc = await runDoc(d.uid), p = await get(d.uid);
  assert.equal(battle.settlement?.didWin, true, 'the won battle is settled');
  assert.equal(p.holosTokens ?? 0, d.holos + battle.settlement.holosGranted, 'the win paid once');
  assert.ok(battle.settlement.holosGranted > 0);
  for (const id of ['shadow', 'ace', 'kuma']) assert.equal(hp(p, id), d.presented[id], id + ': its presented HP');
  assert.equal(doc.open, false);
  assert.ok(doc.closedBy === undefined || doc.closedBy === 'battle_closed', `closed by ${doc.closedBy}`);
  assert.equal(heal.r.alreadyProcessed, doc.closedBy === 'battle_closed', 'the run settle replays exactly when R1 closed the run first');
  const again = await d.runSettle(db, at + 1000), rivalAgain = await d.rivalSettle(db, rows, at + 1000);
  assert.equal(again.alreadyProcessed, true); settleReplyValid(again);
  assert.deepEqual([rivalAgain.alreadyProcessed, rivalAgain.didWin], [true, true]);
  assert.deepEqual(await get(d.uid), p, 'the replays write nothing');
}

test('E15 run settle first: it commits while the rival settle reads the run; both land, no lock wait (before the fix: deadlock, INVALID_ARGUMENT)', async () => {
  const now = Date.now(), d = await raceDuel(now), at = now + 30_000, g = gate();
  const healDb = hookedDb({ done: () => g.commit.resolve() }), rivalDb = hookedDb({ read: holdAtRead('duelHealingRuns', g) });
  const [heal, riv] = await Promise.all([g.reached.promise.then(() => timed(() => d.runSettle(healDb, at))), timed(() => d.rivalSettle(rivalDb, d.fixedRows, at))]);
  await assertRaceSettled(d, heal, riv, LOCK_FREE_MS, d.fixedRows, at);
  assert.equal((await runDoc(d.uid)).closedBy, undefined, 'the run settle landed first: its own settle closed the run');
});

test('E15 rival settle first (R1, an old build\'s rows): it commits while the run settle reads the run; both land, no lock wait', async () => {
  const now = Date.now(), d = await raceDuel(now), at = now + 30_000, g = gate();
  const rivalDb = hookedDb({ done: () => g.commit.resolve() }), healDb = hookedDb({ read: holdAtRead('duelHealingRuns', g) });
  const [heal, riv] = await Promise.all([timed(() => d.runSettle(healDb, at)), g.reached.promise.then(() => timed(() => d.rivalSettle(rivalDb, d.oldRows, at)))]);
  await assertRaceSettled(d, heal, riv, LOCK_FREE_MS, d.oldRows, at);
  assert.equal((await runDoc(d.uid)).closedBy, 'battle_closed', 'the rival settle landed first: R1 closed the run');
});

test('E15 both settles sent at the same moment, as Unity sends them (3 duels): both land within one lock timeout + a retry', async () => {
  for (let i = 0; i < 3; i++) {
    const now = Date.now(), d = await raceDuel(now), at = now + 30_000;
    const [heal, riv] = await Promise.all([timed(() => d.runSettle(db, at)), timed(() => d.rivalSettle(db, d.fixedRows, at))]);
    await assertRaceSettled(d, heal, riv, RACE_MS, d.fixedRows, at);
  }
});

test('E15 characterisation: the rival settle loses a commit race (both already hold both docs): its fresh attempt settles the battle once, no HP twice', async () => {
  // Inherent contention: both transactions hold users/{uid} and the run when both commit, so the emulator aborts one (ABORTED) and
  // the client re-runs that callback in a fresh transaction. Here the rival commit waits first and is the one aborted. A
  // characterisation test: the code before the fix passes it too (it pins the ABORTED retry, not the read order).
  const now = Date.now(), d = await raceDuel(now), at = now + 30_000, g = gate();
  let rivalAttempts = 0;
  const rivalDb = hookedDb({ read: (_p, n) => { rivalAttempts = Math.max(rivalAttempts, n); }, done: n => { if (n === 1) g.commit.resolve(); } });
  const healDb = hookedDb({ beforeCommit: async n => { if (n === 1) { g.reached.resolve(); await g.commit.promise; await sleep(HOLD_MS); } } });
  const [heal, riv] = await Promise.all([timed(() => d.runSettle(healDb, at)), g.reached.promise.then(() => timed(() => d.rivalSettle(rivalDb, d.fixedRows, at)))]);
  await assertRaceSettled(d, heal, riv, RACE_MS, d.fixedRows, at);
  assert.ok(rivalAttempts >= 2, 'the rival settle ran again in a fresh transaction');
  assert.equal((await runDoc(d.uid)).closedBy, undefined, 'the run settle won: the rival retry saw its own-settled run (no R1, no HP write)');
});

test('E15 characterisation: the run settle loses a commit race (the rival settle commits first, an old build\'s rows): the run settle replays, no HP twice', async () => {
  // The common real order: the rival settle has read users/{uid} and the run (C4.1: with every other doc it reads, in its one first
  // read) and is held before its commit until the run settle's callback is done, so both hold both docs when they commit. The run
  // commit waits first and is the one aborted; its fresh attempt reads the run that R1 closed and replays that settlement. A
  // characterisation test: the code before the fix passes it too (there the rival's late run read waits on the run commit instead,
  // the same one lock timeout, and the run commit again loses and replays), so it pins the outcome of this order, not the read order.
  // (Before C4.1 the hold sat at the rival's separate battle read; that read is now part of its first read, so the hold moved to the
  // rival's commit, the mirror of the characterisation test above.)
  const now = Date.now(), d = await raceDuel(now), at = now + 30_000, g = gate();
  let healAttempts = 0;
  const healDb = hookedDb({ read: (_p, n) => { healAttempts = Math.max(healAttempts, n); }, done: n => { if (n === 1) g.commit.resolve(); } });
  const rivalDb = hookedDb({ beforeCommit: async n => { if (n === 1) { g.reached.resolve(); await g.commit.promise; await sleep(HOLD_MS); } } });
  const [heal, riv] = await Promise.all([g.reached.promise.then(() => timed(() => d.runSettle(healDb, at))), timed(() => d.rivalSettle(rivalDb, d.oldRows, at))]);
  await assertRaceSettled(d, heal, riv, RACE_MS, d.oldRows, at);
  assert.equal((await runDoc(d.uid)).closedBy, 'battle_closed', 'the rival settle landed first: R1 closed the run');
  assert.equal(heal.r.alreadyProcessed, true, 'the run settle replays the R1 settlement');
  assert.ok(healAttempts >= 2, 'the run settle ran again in a fresh transaction');
});

test('E15 live forfeit and run settle together, run settle first: both land, no lock wait (the forfeit read the run after users too)', async () => {
  const now = Date.now(), { uid, issue, run, kumaAfter } = await liveDuelWithBenchHeal(now), g = gate();
  const presented = { shadow: Math.floor(run.vitals.shadow.currentHealth / 2), ace: run.vitals.ace.currentHealth, kuma: kumaAfter };
  const healDb = hookedDb({ done: () => g.commit.resolve() }), rivalDb = hookedDb({ read: holdAtRead('duelHealingRuns', g) });
  const [heal, riv] = await Promise.all([
    g.reached.promise.then(() => timed(() => transactDuelHealing(healDb, uid, { schemaVersion: 'duel-healing-1', operation: 'settle', runId: run.runId, health: ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: presented[id] })) }, now + 10_000))),
    timed(() => transactRivalBattle(rivalDb, uid, { schemaVersion: 'rival-battle-3', operation: 'forfeit', battleId: issue.battleId }, now + 10_000, undefined, LIVE))]);
  assert.ok(riv.ok && heal.ok, `forfeit ${riv.err ?? 'ok'} (${riv.ms} ms), run settle ${heal.err ?? 'ok'} (${heal.ms} ms)`);
  assert.ok(riv.ms < LOCK_FREE_MS && heal.ms < LOCK_FREE_MS, `forfeit ${riv.ms} ms, run ${heal.ms} ms`);
  assert.equal(riv.r.closedBy, 'forfeit');
  const p = await get(uid), doc = await runDoc(uid);
  for (const id of ['shadow', 'ace']) assert.equal(hp(p, id), run.vitals[id].currentHealth, id + ': HP as issued, as when the forfeit lands first (E2)');
  assert.ok(Math.abs(hp(p, 'kuma') - kumaAfter) < 0.1, 'the paid heal'); assert.deepEqual([doc.open, doc.closedBy], [false, 'battle_closed']);
});

// ---------------------------------------------------------------- E5 / E6 R3 supersede

test('E5 R3: a stale UNBOUND run (one paid heal) is superseded by the next rival issue; the heal is written', async () => {
  const now = Date.now(), { uid } = await hurtSquad(now);
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 1000);
  assert.equal((await runDoc(uid)).rivalBattleId, null, 'no rival battle open: unbound');
  const healed = await item(uid, 'item.repair_kit', 'kuma', 'bench', now + 2000);
  assert.equal(healed.result.kind, 'duel_repair', 'control: a bench heal inside an open unbound run is a duel_repair (lapse-only sweep)');
  assert.equal((await runDoc(uid)).open, true, 'and the run is not superseded by it');
  const issue = await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 10_000);   // today: too_many_open
  assert.ok(issue.battleId);
  const doc = await runDoc(uid);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'superseded']);
  assert.equal(hp(await get(uid), 'kuma'), healed.result.currentHealth, 'the paid heal reached the ledger');
  assert.equal(doc.runId, run.runId);
});

test('E5 R3: a duelHealingHost issue over a stale unbound run opens a new run', async () => {
  const now = Date.now(), { uid } = await hurtSquad(now);
  const first = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 1000);
  const second = await duel(uid, { operation: 'issue', fielded: ['ace'] }, now + 2000);   // today: battle_open
  assert.notEqual(second.runId, first.runId);
  assert.deepEqual(second.fielded, ['ace']);
  await assert.rejects(() => duel(uid, { operation: 'settle', runId: first.runId, health: [] }, now + 3000), e => code(e) === 'unknown_run', 'the old run id is gone');
});

test('E5 control: a BOUND run whose battle is open is never superseded (second duel issue battle_open, rival issue too_many_open)', async () => {
  const now = Date.now(), { uid } = await hurtSquad(now);
  await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 1000);
  await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 2000);
  await assert.rejects(() => duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 3000), e => code(e) === 'battle_open');
  await rearm(uid);
  await assert.rejects(() => rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 4000), e => code(e) === 'too_many_open');
  assert.equal((await runDoc(uid)).open, true);
});

test('E6 a supersede never reverses another writer: damage written to the ledger after the run opened stands', async () => {
  const now = Date.now(), { uid } = await hurtSquad(now);
  await duel(uid, { operation: 'issue', fielded: ['ace'] }, now + 1000);   // unbound, no heals
  const max = (await get(uid)).holobotVitals.ace.maxHealth;
  // stands in for a wild duel's own settle writing the fight damage
  const hit = Math.floor(max * .3);   // below the run's 40 % row, above the 25 % fight floor (so ACE is still fielded)
  await db.doc(`users/${uid}`).update({ 'holobotVitals.ace': { currentHealth: hit, maxHealth: max, hpUpdatedAt: now + 2000 } });
  const issue = await rival(uid, { operation: 'issue', healthSchema: 'rival-health-1' }, now + 3000);   // today: too_many_open
  assert.equal((await runDoc(uid)).closedBy, 'superseded');
  assert.equal(hp(await get(uid), 'ace'), hit);
  assert.equal(issue.playerCombatants.find(p => p.holobotId === 'ace').currentHealth, hit);
});

// ---------------------------------------------------------------- E7 probe

test('E7 the leaseSchema probe: accepted on issue, the reply keeps today\'s keys; the record carries the lease end', async () => {
  const now = Date.now(), uid = await setup();
  const r = await duel(uid, { operation: 'issue', fielded: ['ace'], leaseSchema: 'duel-run-lease-1' }, now);   // today: invalid_request
  assert.deepEqual(Object.keys(r).sort(), ISSUE_REPLY_KEYS);
  const doc = await runDoc(uid);
  assert.equal(doc.leaseSchema, 'duel-run-lease-1');
  assert.equal(doc.leaseExpiresAtMs, now + LEASE_MS);
  const d = await duel(uid, { operation: 'deploy', runId: r.runId, fielded: ['kuma'] }, now + 1000);
  assert.deepEqual(Object.keys(d).sort(), ISSUE_REPLY_KEYS, 'deploy replies strip the lease fields too');
});

test('E7 guard: another value, or the key on deploy / observe / settle, is invalid_request; a desktop issue is unchanged on the wire', async () => {
  const now = Date.now(), uid = await setup();
  await assert.rejects(() => duel(uid, { operation: 'issue', fielded: ['ace'], leaseSchema: 'x' }, now), e => code(e) === 'invalid_request');
  const r = await duel(uid, { operation: 'issue', fielded: ['ace'] }, now);
  assert.deepEqual(Object.keys(r).sort(), ISSUE_REPLY_KEYS);
  assert.equal((await runDoc(uid)).leaseSchema, undefined);
  for (const data of [{ operation: 'deploy', runId: r.runId, fielded: ['kuma'] }, { operation: 'observe', runId: r.runId, health: [] }, { operation: 'settle', runId: r.runId, health: [] }])
    await assert.rejects(() => duel(uid, { ...data, leaseSchema: 'duel-run-lease-1' }, now + 1000), e => code(e) === 'invalid_request', data.operation);
});

// ---------------------------------------------------------------- E8 every guarded entry sweeps

/** One fresh zone-fixture pilot per entry, holding a LAPSED well-formed run bound to a battle that does not exist (only R2 frees it). */
async function lapsedPilot() {
  const uid = 'runlease_e8_' + Date.now() + '_' + serial++, base = zoneProfile();
  const max = buildPlayerCombatants(base, ['ace'])[0].maxHealth, ace = { currentHealth: Math.round(max / 2), maxHealth: max };   // ACE hurt (the item use needs it)
  await db.doc(`users/${uid}`).set(JSON.parse(JSON.stringify({ ...base, holobotVitals: { ace: { ...ace, hpUpdatedAt: ZONE_T } } })));
  await db.doc(`duelHealingRuns/${uid}`).set({ schemaVersion: 'duel-healing-1', runId: 'stuck', open: true, squad: ['ace', 'kuma', 'shadow'], fielded: ['ace'],
    vitals: { ace }, heals: [], switchLockedUntilMs: 0, issuedAtMs: ZONE_T - 7 * MIN, rivalBattleId: 'rb_000000000000000000000001' });
  return uid;
}
const req = () => 'e8_' + Date.now() + '_' + serial++;
const ENTRIES = [
  ['rival issue', 'too_many_open', uid => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'issue' }, ZONE_T)],
  ['pvpDaily issue', 'too_many_open', async uid => { const list = await transactPvpDaily(db, uid, { operation: 'list' }, ZONE_T); return transactPvpDaily(db, uid, { operation: 'issue', opponentId: list.opponents[0].opponentId }, ZONE_T); }],
  ['Workshop heal', 'battle_open', uid => transactWorkshopHeal(db, uid, { schemaVersion: 'healing-workshop-1', operation: 'heal', requestId: req() }, ZONE_T)],
  ['expedition issue', 'activity_conflict', uid => transactExpedition(db, uid, { schemaVersion: 'zone-run-3', operation: 'issue', requestId: req(), repairKits: 2, carryExtractionCharge: true }, ZONE_T, { config: CONFIG })],
  ['zone run issue', 'unavailable', uid => transactHoloZoneRun(db, uid, { operation: 'issue', zoneId: 'neonforest' }, ZONE_T)],
  ['Arena issue', 'activity_conflict', uid => transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: req(), tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE' }, ZONE_T)],
  ['healing-item use', 'bench_only', uid => transactDesktopItems(db, uid, { schemaVersion: 'desktop-items-2', operation: 'use', itemId: 'item.repair_kit', requestId: req(), holobotId: 'ace' }, ZONE_T)],
];
for (const [entry, todaysRefusal, call] of ENTRIES) {
  test(`E8 ${entry} sweeps a lapsed run first and gets past the duel lease (today: ${todaysRefusal})`, async () => {
    const uid = await lapsedPilot();
    let refusal = null;
    try { await call(uid); } catch (e) { refusal = code(e); }
    assert.equal(refusal, null, `refused ${refusal}`);
    const doc = await runDoc(uid);
    assert.deepEqual([doc.open, doc.closedBy], [false, 'lapsed'], 'the sweep at this entry closed it');
  });
}

// ---------------------------------------------------------------- E9 own settle on a lapsed, unswept run

test('E9 guard: a lapsed run that no sweep has closed still takes its own settle (the presented rows land)', async () => {
  const now = Date.now(), { uid } = await hurtSquad(now);
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 1000);
  const rows = ['shadow', 'ace', 'kuma'].map(id => ({ holobotId: id, currentHealth: id === 'shadow' ? 1 : run.vitals[id].currentHealth }));
  const s = await duel(uid, { operation: 'settle', runId: run.runId, health: rows }, now + 1000 + 7 * MIN);
  assert.equal(s.alreadyProcessed, false);
  assert.equal(hp(await get(uid), 'shadow'), 1);
  assert.equal((await runDoc(uid)).closedBy, undefined, 'closed by its own settle');
});

test('E9 a deploy on a lapsed run answers run_closed (the sweep closed it first)', async () => {
  const now = Date.now(), { uid } = await hurtSquad(now);
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 1000);
  await assert.rejects(() => duel(uid, { operation: 'deploy', runId: run.runId, fielded: ['ace'] }, now + 1000 + LEASE_MS + 1), e => code(e) === 'run_closed');   // today: accepted
  assert.equal((await runDoc(uid)).closedBy, 'lapsed');
});

// ---------------------------------------------------------------- E10 the well-formed gate in the resolver settle

const RESOLVER = { issueLegacy: false, allowLegacySettlement: false };
async function resolverDuel(now) {
  const uid = 'runlease_e10_' + Date.now() + '_' + serial++;
  await db.doc(`users/${uid}`).set({ holobots: [{ name: 'ACE', level: 99, experience: 0, nextLevelExp: 400, attributePoints: 0 }], holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 },
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] }, holobotVitals: { ace: { currentHealth: 100, maxHealth: 9999 } } });
  const issue = await transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', duelSchema: 'duel-receipt-1', operation: 'issue' }, now, () => 0.4, RESOLVER);
  return { uid, issue, settle: () => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', duelSchema: 'duel-receipt-1', operation: 'settle', battleId: issue.battleId, playerIntents: ['strike'] }, now + 20_000, () => 0.4, RESOLVER) };
}

test('E10 guard: a MINIMAL bound open record (test-duel-resolver-emulator.mjs:118) keeps today\'s rule: no HP write, record untouched', async () => {
  const now = Date.now(), { uid, issue, settle } = await resolverDuel(now);
  const seed = { rivalBattleId: issue.battleId, open: true }, before = (await get(uid)).holobotVitals;
  await db.doc(`duelHealingRuns/${uid}`).set(seed);
  assert.ok((await settle()).duelReceipt);
  assert.deepEqual((await get(uid)).holobotVitals, before, 'the bound record owns the HP');
  assert.deepEqual(await runDoc(uid), seed, 'and is left byte-equal');
});

test('E10 control: a WELL-FORMED bound open run: R1 writes the receipt HP and closes the run "battle_closed"', async () => {
  const now = Date.now(), { uid, issue, settle } = await resolverDuel(now);
  const issued = (await get(uid)).holobotVitals.ace;
  await db.doc(`duelHealingRuns/${uid}`).set({ schemaVersion: 'duel-healing-1', runId: 'wf', open: true, squad: ['ace'], fielded: ['ace'], vitals: { ace: { currentHealth: issued.currentHealth, maxHealth: issued.maxHealth } },
    heals: [], switchLockedUntilMs: 0, issuedAtMs: now, rivalBattleId: issue.battleId });
  const s = await settle();
  assert.equal(hp(await get(uid), 'ace'), s.duelReceipt.playerFinal[0].currentHealth, 'today: the ledger is left at the issue row');
  const doc = await runDoc(uid);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'battle_closed']);
});

// ---------------------------------------------------------------- E16 (C4.3) the lapse heal drop on the 'capped' receipt branches

/** A live duel where the healed bot FOUGHT: the run fields SHADOW, then benches it (deploy ACE, after which the 3 s switch lock ends)
 * and a Repair Kit heals SHADOW on the bench. The fixed-seed log below fields SHADOW, so the replay has a row for it. */
async function liveDuelHealedFighter(now) {
  const { uid } = await hurtSquad(now, { holobots: LIVE_BOTS, holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 } });
  const issue = await rival(uid, { operation: 'issue', duelInputs: 'duel-inputs-2' }, now + 1000, LIVE);
  assert.equal(issue.duel.mode, 'input-log');
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 2000);
  await duel(uid, { operation: 'deploy', runId: run.runId, fielded: ['ace'] }, now + 2500);
  const healed = await item(uid, 'item.repair_kit', 'shadow', 'bench_shadow', now + 6000);
  assert.equal(healed.result.kind, 'duel_repair');
  const before = run.vitals.shadow.currentHealth, healEnd = healed.result.currentHealth;
  assert.ok(healEnd > before, 'a paid heal on SHADOW');
  return { uid, issue, delta: healEnd - before, healEnd, runIssuedAt: now + 2000, issuedAt: now + 1000 };
}
/** R1's number for a healed bot with a receipt row: its row on the ledger scale (capped at issue) + its paid heal, at most max and its heal end. */
function healedRowR1(battle, final, delta, healEnd) {
  const issued = battle.issuedVitals[final.holobotId], row = Math.min(issued.currentHealth, ledgerHealthAfterFight(final.currentHealth, final.maxHealth, issued));
  return { row, expected: Math.min(issued.maxHealth, Math.round((row + delta) * 1e6) / 1e6, healEnd) };
}
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);
const battleDoc = async (uid, battleId) => (await db.doc(`rivalBattles/${uid}/battles/${battleId}`).get()).data();

test('E16 capped (C4.3): the run lapses before the live settle; SHADOW fought, was benched and healed: it keeps its paid heal (fight row + heal, as R1)', async () => {
  const now = Date.now(), { uid, issue, delta, healEnd, runIssuedAt } = await liveDuelHealedFighter(now);
  const at = runIssuedAt + LEASE_MS + 1000;   // the run is past its lease; the live battle (2 h TTL) is still open
  const settled = await rival(uid, { operation: 'settle', battleId: issue.battleId, inputLog: liveLog(issue.duel) }, at, LIVE);
  const doc = await runDoc(uid);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'lapsed'], 'the settle\'s own sweep closed the run: the capped branch');
  const final = settled.fightReceipt.playerFinal.find(f => f.holobotId === 'shadow');
  assert.equal(final.fielded, true, 'SHADOW fought in this fixed-seed log, so the replay has a row for it');
  const { row, expected } = healedRowR1(await battleDoc(uid, issue.battleId), final, delta, healEnd);
  assert.ok(expected > row, 'the fixture has a heal to lose');
  const got = hp(await get(uid), 'shadow');
  assert.notEqual(got, row, 'the lapse\'s heal dropped: SHADOW is back on its fight row (dbe3be7)');
  near(got, expected, 'SHADOW: its fight row + the paid heal, capped at its heal end (R1\'s number)');
});

test('E16 control (R1): the same duel settled inside the lease writes the same SHADOW number (green before and after C4.3)', async () => {
  const now = Date.now(), { uid, issue, delta, healEnd, issuedAt } = await liveDuelHealedFighter(now);
  const settled = await rival(uid, { operation: 'settle', battleId: issue.battleId, inputLog: liveLog(issue.duel) }, issuedAt + 30_000, LIVE);
  assert.deepEqual([(await runDoc(uid)).open, (await runDoc(uid)).closedBy], [false, 'battle_closed'], 'R1');
  const { expected } = healedRowR1(await battleDoc(uid, issue.battleId), settled.fightReceipt.playerFinal.find(f => f.holobotId === 'shadow'), delta, healEnd);
  near(hp(await get(uid), 'shadow'), expected, 'SHADOW under R1');
});

/** A resolver (plan-and-send) rival duel with a 3-bot squad, the run bound to it, and a Repair Kit on KUMA on the bench. */
async function resolverDuelBenchHeal(now) {
  const { uid } = await hurtSquad(now, { holobots: LIVE_BOTS, holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 } });
  const issue = await transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', duelSchema: 'duel-receipt-1', operation: 'issue', healthSchema: 'rival-health-1' }, now + 1000, () => 0.4, RESOLVER);
  assert.equal(issue.duel.mode, 'resolver');
  const run = await duel(uid, { operation: 'issue', fielded: ['shadow'] }, now + 2000);
  assert.equal((await runDoc(uid)).rivalBattleId, issue.battleId, 'bound to the resolver battle');
  const healed = await item(uid, 'item.repair_kit', 'kuma', 'bench_kuma', now + 3000);
  assert.equal(healed.result.kind, 'duel_repair');
  const before = run.vitals.kuma.currentHealth, healEnd = healed.result.currentHealth;
  assert.ok(healEnd > before, 'a paid heal on KUMA');
  const settle = at => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', duelSchema: 'duel-receipt-1', operation: 'settle', battleId: issue.battleId, playerIntents: ['strike'] }, at, () => 0.4, RESOLVER);
  return { uid, issue, settle, delta: healEnd - before, healEnd, runIssuedAt: now + 2000, issuedAt: now + 1000 };
}

test('E16 capped resolver (C4.3): the run lapses before the plan-and-send settle; KUMA, healed on the bench, has a receipt row and keeps its paid heal', async () => {
  const now = Date.now(), { uid, issue, settle, delta, healEnd, runIssuedAt } = await resolverDuelBenchHeal(now);
  const settled = await settle(runIssuedAt + LEASE_MS + 1000);
  const doc = await runDoc(uid);
  assert.deepEqual([doc.open, doc.closedBy], [false, 'lapsed'], 'the capped branch');
  const final = settled.duelReceipt.playerFinal.find(f => f.holobotId === 'kuma');
  assert.ok(final, 'the resolver receipt lists every squad bot, KUMA included');
  const { row, expected } = healedRowR1(await battleDoc(uid, issue.battleId), final, delta, healEnd);
  assert.ok(expected > row, 'the fixture has a heal to lose');
  const got = hp(await get(uid), 'kuma');
  assert.notEqual(got, row, 'the lapse\'s heal dropped: KUMA is back on its receipt row (dbe3be7)');
  near(got, expected, 'KUMA: its receipt row + the paid heal, capped at its heal end (R1\'s number)');
});

test('E16 control resolver (R1): the same duel settled inside the lease writes the same KUMA number (green before and after C4.3)', async () => {
  const now = Date.now(), { uid, issue, settle, delta, healEnd, issuedAt } = await resolverDuelBenchHeal(now);
  const settled = await settle(issuedAt + 30_000);
  assert.equal((await runDoc(uid)).closedBy, 'battle_closed', 'R1');
  const { expected } = healedRowR1(await battleDoc(uid, issue.battleId), settled.duelReceipt.playerFinal.find(f => f.holobotId === 'kuma'), delta, healEnd);
  near(hp(await get(uid), 'kuma'), expected, 'KUMA under R1');
});
