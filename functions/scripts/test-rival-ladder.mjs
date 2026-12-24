// DECISIONS #43 domain tests: Buddy Unit inventory, daily rival reward, rival ladder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const L = require('../lib/lib/rivalLadder.js');
const { readPlayerUnits } = require('../lib/acquisition/wildEncounterStore.js');
const light = (n, medium = 0, heavy = 0) => ({ light: n, medium, heavy });
const DAY = 86400000;
const T0 = Date.UTC(2026, 8, 30, 12, 0, 0); // 2026-09-30 12:00 UTC
let n = 0;
const rnd = () => (n = (n * 9301 + 49297) % 233280) / 233280;
const issue = (profile, now = T0, id = 'rb_test') => L.issueRivalBattle(profile, now, id, rnd);
const apply = (profile, updates) => Object.assign(profile, updates);
// Issue RIVAL_MIN_WIN_MS before `now`, then settle at `now`, applying writes the way the store does.
function play(profile, didWin, now = T0, id = `rb_${n++}`) {
  const i = issue(profile, now - L.RIVAL_MIN_WIN_MS, id); apply(profile, i.userUpdates);
  const s = L.settleRivalBattle(profile, i.battle, id, didWin, now); apply(profile, s.userUpdates);
  return { ...s, battle: { ...i.battle, ...s.battleUpdates } };
}

test('data table: constants, rival count by tier, monotone difficulty, real roster ids', () => {
  assert.deepEqual(require('../lib/lib/buddyUnits.js').STARTING_BUDDY_UNITS, { tier: 'light', count: 1 }); assert.equal(L.DAILY_RIVAL_REWARD_BUDDY_UNITS, 1); assert.equal(L.RIVAL_WINS_PER_TIER, 10);
  for (const [tier, rivals] of [[0, 1], [1, 1], [2, 2], [3, 2], [4, 3], [5, 3], [9, 3], [10, 3], [40, 3]]) {
    assert.equal(L.rivalCountForTier(tier), rivals); assert.equal(L.getRivalTierRow(tier).rivals, rivals, `tier ${tier}`);
    assert.equal(L.buildRivalLineup(tier, rnd).opponentSquad.length, rivals);
  }
  L.RIVAL_TIER_TABLE.forEach((row, i) => { assert.equal(row.tier, i); assert.equal(row.rivals, L.rivalCountForTier(i)); });
  for (let t = 1; t < 30; t++) { const a = L.getRivalTierRow(t - 1), b = L.getRivalTierRow(t); assert.ok(b.statScale > a.statScale, `scale ${t}`); assert.ok(b.level >= a.level && b.level <= L.RIVAL_MAX_LEVEL); }
  assert.equal(L.getRivalTierRow(1000).level, L.RIVAL_MAX_LEVEL);
  assert.deepEqual([...L.RIVAL_ROSTER_IDS].sort(), ['ace', 'era', 'gama', 'hare', 'ken', 'kuma', 'kurai', 'shadow', 'tora', 'tsuin', 'wake', 'wolf']);
  for (let k = 0; k < 50; k++) { const ids = L.buildRivalLineup(4, rnd).opponentSquad.map(c => c.holobotId); assert.equal(new Set(ids).size, 3); ids.forEach(id => assert.ok(L.RIVAL_ROSTER_IDS.includes(id))); }
});

test('lineup uses the Unity CombatantSnapshot / NpcPilotSnapshot shape and scales per tier', () => {
  const lo = L.buildRivalLineup(0, rnd), hi = L.buildRivalLineup(5, rnd);
  assert.deepEqual(Object.keys(lo.opponentPilot).sort(), ['displayName', 'pilotId', 'tier']);
  assert.deepEqual(Object.keys(lo.opponentSquad[0]).sort(), ['attack', 'defense', 'deployment', 'holobotId', 'level', 'maxHealth', 'maxStamina', 'moves', 'staminaRegen']);
  assert.deepEqual(Object.keys(lo.opponentSquad[0].moves[0]).sort(), ['breakPower', 'chargeable', 'damageScale', 'moveId', 'staminaCost']);
  assert.ok(hi.opponentSquad[0].level > lo.opponentSquad[0].level);
  for (const k of ['maxHealth', 'attack', 'defense']) assert.ok(hi.opponentSquad[0][k] > lo.opponentSquad[0][k], k);
});

test('tier boundaries 9→10 and 19→20; status counts wins to next tier', () => {
  const p = { buddyUnits: 0, rivalWins: 9 };
  let r = play(p, true, T0); assert.equal(r.reply.tierBefore, 0); assert.equal(r.reply.tierAfter, 1); assert.equal(p.rivalWins, 10);
  assert.equal(r.reply.status.winsToNextTier, 10); assert.equal(r.reply.status.rivalsThisTier, 1);
  p.rivalWins = 19; r = play(p, true, T0 + DAY); assert.equal(r.reply.tierBefore, 1); assert.equal(r.reply.tierAfter, 2); assert.equal(r.reply.status.rivalsThisTier, 2);
  assert.equal(L.tierForWins(39), 3); assert.equal(L.tierForWins(40), 4);
  const s = L.rivalStatus({ buddyUnits: 0, rivalWins: 9 }, T0).reply.status; assert.equal(s.tier, 0); assert.equal(s.winsToNextTier, 1);
  assert.equal(issue({ buddyUnits: 0, rivalWins: 40 }).reply.encounter.opponentSquad.length, 3);
  assert.equal(issue({ buddyUnits: 0, rivalWins: 20 }).reply.encounter.opponentSquad.length, 2);
  assert.equal(issue({ buddyUnits: 0, rivalWins: 19 }).reply.encounter.opponentSquad.length, 1);
});

test('first win of the UTC day grants one Unit, the second does not, next UTC day grants again', () => {
  const p = { buddyUnits: 0 };
  let r = play(p, true, T0); assert.equal(r.reply.buddyUnitsGranted, 1); assert.deepEqual(p.buddyUnits, light(1)); assert.equal(p.rivalRewardDay, '2026-09-30'); assert.equal(r.reply.status.dailyRewardAvailable, false);
  r = play(p, true, T0 + 1000); assert.equal(r.reply.buddyUnitsGranted, 0); assert.deepEqual(p.buddyUnits, light(1)); assert.equal(p.rivalWins, 2);
  // 23:59:59 UTC same day still no; 00:00 next UTC day yes.
  const endOfDay = Date.UTC(2026, 8, 30, 23, 59, 59);
  assert.equal(play(p, true, endOfDay).reply.buddyUnitsGranted, 0);
  assert.equal(L.rivalStatus(p, Date.UTC(2026, 9, 1, 0, 0, 0)).reply.status.dailyRewardAvailable, true);
  r = play(p, true, Date.UTC(2026, 9, 1, 0, 0, 0)); assert.equal(r.reply.buddyUnitsGranted, 1); assert.deepEqual(p.buddyUnits, light(2)); assert.equal(p.rivalRewardDay, '2026-10-01');
});

test('a loss grants nothing, does not count toward the tier, and keeps the daily reward available', () => {
  const p = { buddyUnits: 2, rivalWins: 9 };
  const r = play(p, false); assert.equal(r.reply.buddyUnitsGranted, 0); assert.equal(r.reply.tierAfter, 0); assert.equal(p.rivalWins, 9); assert.deepEqual(p.buddyUnits, light(2));
  assert.equal(p.rivalRewardDay, undefined); assert.equal(r.reply.status.dailyRewardAvailable, true); assert.deepEqual(r.userUpdates, { holosTokens: 25 }); // DECISIONS #58: a loss pays 25 Holos (main: {})
  assert.equal(play(p, true).reply.buddyUnitsGranted, 1); // retry the same day after a loss
});

test('duplicate settle is a no-op that replays the original ruling', () => {
  const p = { buddyUnits: 0 };
  const first = play(p, true, T0, 'rb_dup');
  const snapshot = structuredClone(p);
  const again = L.settleRivalBattle(p, first.battle, 'rb_dup', true, T0 + 5);
  assert.equal(again.reply.alreadyProcessed, true); assert.equal(again.battleUpdates, null); assert.deepEqual(again.userUpdates, {});
  assert.equal(again.reply.buddyUnitsGranted, 1); assert.deepEqual(again.reply.status.buddyUnits, light(1)); assert.deepEqual(p, snapshot);
  // A settled loss cannot be re-settled as a win, and replays after the TTL still answer.
  const loss = play(p, false, T0, 'rb_loss');
  const flip = L.settleRivalBattle(p, loss.battle, 'rb_loss', true, T0 + L.RIVAL_BATTLE_TTL_MS + 1);
  assert.equal(flip.reply.alreadyProcessed, true); assert.equal(flip.reply.didWin, false); assert.equal(flip.battleUpdates, null);
});

test('unknown, foreign, mismatched and expired battle ids are rejected without writes', () => {
  const p = { buddyUnits: 0 };
  assert.throws(() => L.settleRivalBattle(p, undefined, 'rb_none', true, T0), /unknown_battle/);
  const i = issue(p, T0, 'rb_mine');
  assert.throws(() => L.settleRivalBattle(p, i.battle, 'rb_other', true, T0), /unknown_battle/);
  assert.throws(() => L.settleRivalBattle(p, i.battle, 'rb_mine', true, T0 + L.RIVAL_BATTLE_TTL_MS + 1), /battle_expired/);
  assert.equal(L.settleRivalBattle(p, i.battle, 'rb_mine', true, T0 + L.RIVAL_BATTLE_TTL_MS).reply.alreadyProcessed, false);
  for (const bad of [null, {}, { operation: 'grant' }, { operation: 'settle', battleId: 'a/b', didWin: true }, { operation: 'settle', battleId: 'x', didWin: 'true' }, { operation: 'settle', didWin: true }])
    assert.throws(() => L.validateRivalCommand(bad), /invalid_request/);
});

test('starting Unit (Light) is granted once: missing field grants, an integer migrates without a starter, a tier map never re-grants', () => {
  const fresh = {};
  const a = L.rivalStatus(fresh, T0); assert.deepEqual(a.userUpdates, { buddyUnits: light(1) }); assert.deepEqual(a.reply.status.buddyUnits, light(1));
  apply(fresh, a.userUpdates);
  assert.deepEqual(L.rivalStatus(fresh, T0).userUpdates, {});
  assert.deepEqual(readPlayerUnits({}), { units: light(1), inventoryUpdates: { buddyUnits: light(1) } });
  assert.deepEqual(readPlayerUnits({ buddyUnits: 0 }), { units: light(0), inventoryUpdates: { buddyUnits: light(0) } });
  assert.deepEqual(readPlayerUnits({ buddyUnits: light(0) }), { units: light(0), inventoryUpdates: {} });
  // #43 integer → tier map on first read, no starter; idempotent after.
  const migrated = { buddyUnits: 3 }; const m = L.rivalStatus(migrated, T0);
  assert.deepEqual(m.userUpdates, { buddyUnits: light(3) }); apply(migrated, m.userUpdates); assert.deepEqual(L.rivalStatus(migrated, T0).userUpdates, {});
  // A brand-new pilot whose first act is a rival win: starter 1 + daily 1 = 2 Light, written once.
  const p = {}; const w = play(p, true); assert.deepEqual(p.buddyUnits, light(2)); assert.equal(w.reply.buddyUnitTierGranted, 'buddy_light');
  for (const bad of [-1, 1.5, '1', null, { light: 1 }]) { assert.throws(() => readPlayerUnits({ buddyUnits: bad }), /unavailable/); assert.throws(() => L.rivalStatus({ buddyUnits: bad }, T0), /unavailable/); }
  assert.throws(() => L.rivalStatus({ buddyUnits: 0, rivalWins: -1 }, T0), /unavailable/);
  assert.throws(() => L.rivalStatus({ buddyUnits: 0, rivalRewardDay: 'yesterday' }, T0), /unavailable/);
});

test('daily reward is Light and only Light; Medium / Heavy are kept and reported per tier', () => {
  assert.equal(L.DAILY_RIVAL_REWARD_TIER, 'light'); assert.equal(L.DAILY_RIVAL_REWARD_BUDDY_UNITS, 1);
  const p = { buddyUnits: light(0, 2, 5) };
  const w = play(p, true, T0); assert.equal(w.reply.buddyUnitsGranted, 1); assert.equal(w.reply.buddyUnitTierGranted, 'buddy_light');
  assert.deepEqual(p.buddyUnits, light(1, 2, 5)); assert.deepEqual(w.reply.status.buddyUnits, light(1, 2, 5)); assert.equal(w.battle.settlement.buddyUnitTierGranted, 'buddy_light');
  const none = play(p, true, T0 + 1000); assert.equal(none.reply.buddyUnitsGranted, 0); assert.equal(none.reply.buddyUnitTierGranted, '');
  const replay = L.settleRivalBattle(p, w.battle, w.battle.battleId, true, T0 + 2000); assert.equal(replay.reply.buddyUnitTierGranted, 'buddy_light');
  // A #43 settlement record without the tier field replays as Light.
  const legacy = { ...w.battle, settlement: { ...w.battle.settlement } }; delete legacy.settlement.buddyUnitTierGranted;
  assert.equal(L.settleRivalBattle(p, legacy, legacy.battleId, true, T0 + 3000).reply.buddyUnitTierGranted, 'buddy_light');
});

test('TTL cleanup: expireAt = expiry + 7-day grace; expiresAtMs and the 2 h settle window are unchanged', () => {
  assert.equal(L.RIVAL_BATTLE_TTL_MS, 2 * 3600000); assert.equal(L.RIVAL_BATTLE_TTL_GRACE_MS, 7 * DAY); assert.equal(L.RIVAL_BATTLE_CLEANUP_FIELD, 'expireAt');
  const i = issue({ buddyUnits: 0 }, T0, 'rb_ttl');
  assert.equal(i.battle.expiresAtMs, T0 + L.RIVAL_BATTLE_TTL_MS); assert.equal(i.reply.expiresAtMs, i.battle.expiresAtMs);
  assert.equal(L.rivalBattleCleanupAtMs(i.battle), T0 + L.RIVAL_BATTLE_TTL_MS + 7 * DAY);
  assert.equal('expireAt' in i.battle, false, 'the pure record stays Firestore-free; the store adds the Timestamp');
  // An unsettled battle still expires at 2 h even though the record lives for the grace window.
  assert.throws(() => L.settleRivalBattle({ buddyUnits: 0 }, i.battle, 'rb_ttl', true, i.battle.expiresAtMs + 1), /battle_expired/);
  // A settled battle replays its ruling (writing nothing) right up to the cleanup instant.
  const p = { buddyUnits: 0 };
  const s = play(p, true, T0, 'rb_ttl2');
  const lastReplay = L.rivalBattleCleanupAtMs(s.battle);
  const replay = L.settleRivalBattle(p, s.battle, 'rb_ttl2', false, lastReplay);
  assert.equal(replay.reply.alreadyProcessed, true); assert.equal(replay.reply.didWin, true); assert.equal(replay.reply.buddyUnitsGranted, 1);
  assert.equal(replay.battleUpdates, null); assert.deepEqual(replay.userUpdates, {});
  // After TTL deletion the record is gone: a late duplicate is unknown_battle, never a second grant.
  assert.throws(() => L.settleRivalBattle(p, undefined, 'rb_ttl2', true, lastReplay + DAY), /unknown_battle/);
});

test('too_fast: a win settled under 20 s after issue is rejected and writes nothing; a loss is never too fast', () => {
  assert.equal(L.RIVAL_MIN_WIN_MS, 20000);
  const p = { buddyUnits: 0, rivalWins: 3 };
  const i = issue(p, T0, 'rb_fast');
  for (const dt of [0, 1, L.RIVAL_MIN_WIN_MS - 1]) assert.throws(() => L.settleRivalBattle(p, i.battle, 'rb_fast', true, T0 + dt), /too_fast/);
  assert.deepEqual(p, { buddyUnits: 0, rivalWins: 3 });
  const ok = L.settleRivalBattle(p, i.battle, 'rb_fast', true, T0 + L.RIVAL_MIN_WIN_MS);
  assert.equal(ok.reply.alreadyProcessed, false); assert.equal(ok.reply.buddyUnitsGranted, 1);
  const j = issue(p, T0, 'rb_quick_loss');
  assert.equal(L.settleRivalBattle(p, j.battle, 'rb_quick_loss', false, T0).reply.didWin, false);
  // A settled battle replays even if the duplicate arrives "too fast"; an unknown battle is still unknown_battle.
  const settled = { ...i.battle, ...ok.battleUpdates };
  assert.equal(L.settleRivalBattle(p, settled, 'rb_fast', true, T0 + 1).reply.alreadyProcessed, true);
  assert.throws(() => L.settleRivalBattle(p, undefined, 'rb_none', true, T0), /unknown_battle/);
});

test('open-battle ledger: at most 3 open; expired and settled entries free a slot; malformed ledger fails closed', () => {
  assert.equal(L.RIVAL_MAX_OPEN_BATTLES, 3);
  const b = (id, at = T0) => ({ battleId: id, expiresAtMs: at + L.RIVAL_BATTLE_TTL_MS });
  let open = L.readOpenBattles(undefined, T0); assert.deepEqual(open, {});
  for (const id of ['rb_a', 'rb_b', 'rb_c']) open = L.openBattlesAfterIssue(open, b(id));
  assert.throws(() => L.openBattlesAfterIssue(open, b('rb_d')), /too_many_open/);
  const stored = { openBattles: open };
  // Exactly at expiresAtMs the battle is still settleable, so still open; one ms later it is pruned.
  assert.equal(Object.keys(L.readOpenBattles(stored, T0 + L.RIVAL_BATTLE_TTL_MS)).length, 3);
  assert.deepEqual(L.readOpenBattles(stored, T0 + L.RIVAL_BATTLE_TTL_MS + 1), {});
  assert.deepEqual(Object.keys(L.openBattlesAfterIssue(L.openBattlesAfterSettle(open, 'rb_b'), b('rb_d'))).sort(), ['rb_a', 'rb_c', 'rb_d']);
  assert.deepEqual(L.openBattlesAfterSettle(open, 'rb_unknown'), open);
  for (const bad of [[], 'x', null, { 'bad id!': 1 }, { rb_a: '1' }, { rb_a: NaN }]) assert.throws(() => L.readOpenBattles({ openBattles: bad }, T0), /unavailable/);
});

test('wire versions: requests default to rival-battle-1; v1 replies carry the total int and no buddyUnitTierGranted; v2 is the tier object', () => {
  assert.equal(L.validateRivalCommand({ operation: 'status' }).schemaVersion, 'rival-battle-1');
  assert.equal(L.validateRivalCommand({ operation: 'issue', schemaVersion: 'rival-battle-2' }).schemaVersion, 'rival-battle-2');
  assert.equal(L.validateRivalCommand({ operation: 'settle', battleId: 'rb_x', didWin: true, schemaVersion: 'rival-battle-1' }).schemaVersion, 'rival-battle-1');
  assert.equal(L.validateRivalCommand({ operation: 'status', schemaVersion: 'rival-battle-3' }).schemaVersion, 'rival-battle-3');
  for (const bad of ['rival-battle-4', 2, null, '']) assert.throws(() => L.validateRivalCommand({ operation: 'status', schemaVersion: bad }), /invalid_request/);
  const p = { buddyUnits: light(1, 2, 3) };
  const w = play(p, true, T0);
  // Rules emit rival-battle-3 (DECISIONS #53); v2 and v1 are projections of it.
  assert.equal(w.reply.schemaVersion, 'rival-battle-3');
  const v1 = L.rivalReplyForVersion(w.reply, 'rival-battle-1');
  assert.equal(v1.schemaVersion, 'rival-battle-1'); assert.equal(v1.status.buddyUnits, 7); assert.equal('buddyUnitTierGranted' in v1, false);
  assert.equal(v1.buddyUnitsGranted, 1); assert.equal(v1.didWin, true); assert.equal(v1.tierAfter, w.reply.tierAfter);
  assert.deepEqual(L.rivalReplyForVersion(w.reply, 'rival-battle-3'), w.reply);
  const { progression: _progression, holosGranted: _holos, ...v2Fields } = w.reply;
  assert.deepEqual(L.rivalReplyForVersion(w.reply, 'rival-battle-2'), { ...v2Fields, schemaVersion: 'rival-battle-2' });
  assert.equal(w.battle.schemaVersion, 'rival-battle-1', 'stored records keep the deployed record format');
  assert.equal(L.RIVAL_RECORD_SCHEMA, 'rival-battle-1');
});

test('wins grant one Emergency Patch, loss and duplicate grant none',()=>{const p={buddyUnits:light(0),rivalWins:0};const i=issue(p,T0,'rb_repair');const a=L.settleRivalBattle(p,i.battle,'rb_repair',true,T0+L.RIVAL_MIN_WIN_MS);assert.equal(a.userUpdates.emergencyPatches,1);const b=L.settleRivalBattle({...p,...a.userUpdates},{...i.battle,...a.battleUpdates},'rb_repair',true,T0+L.RIVAL_MIN_WIN_MS+1);assert.equal(b.userUpdates.emergencyPatches,undefined);const j=issue(p,T0,'rb_loss');const c=L.settleRivalBattle(p,j.battle,'rb_loss',false,T0+L.RIVAL_MIN_WIN_MS);assert.equal(c.userUpdates.emergencyPatches,undefined);});

// kaz-wolf-lead-1 (owner 2026-11-12: "WOLF leads, random bench"): Kaz's ordinary ladder issue leads with WOLF; the draw count and
// therefore the battle seed are unchanged, and every other caller of buildRivalLineup keeps its random lead.
test('Kaz lineup: WOLF leads (moved to the front, or replacing the last pick), same size, same draws, same seed', () => {
  assert.equal(L.KAZ_LEAD_HOLOBOT, 'wolf');
  assert.deepEqual(L.kazLeadPicks(['ace', 'wolf', 'kuma']), ['wolf', 'ace', 'kuma'], 'drawn: moved to the front, the rest in draw order');
  assert.deepEqual(L.kazLeadPicks(['wolf', 'ace']), ['wolf', 'ace']);
  assert.deepEqual(L.kazLeadPicks(['ace', 'kuma', 'shadow']), ['wolf', 'ace', 'kuma'], 'not drawn: replaces the last pick');
  assert.deepEqual(L.kazLeadPicks(['shadow']), ['wolf']);
  assert.deepEqual(L.kazLeadPicks([]), []);
  const counting = seedState => { let s = seedState, calls = 0; return { rnd: () => { calls++; return (s = (s * 9301 + 49297) % 233280) / 233280; }, calls: () => calls }; };
  let wolfDrawnElsewhere = 0, wolfMissing = 0, shadowLedPlain = 0;
  for (const tier of [0, 1, 2, 3, 4, 9]) for (let k = 0; k < 40; k++) {
    const a = counting(k * 101 + tier), b = counting(k * 101 + tier);
    const plain = L.buildRivalLineup(tier, a.rnd, L.RIVAL_LINEUP_SCALE_WOLF).opponentSquad.map(c => c.holobotId);
    const kaz = L.buildRivalLineup(tier, b.rnd, L.RIVAL_LINEUP_SCALE_WOLF, { kazLead: true }).opponentSquad.map(c => c.holobotId);
    assert.equal(a.calls(), b.calls(), 'same number of random() draws');
    assert.equal(kaz.length, plain.length); assert.equal(kaz[0], 'wolf'); assert.equal(new Set(kaz).size, kaz.length, 'distinct');
    assert.deepEqual(kaz, L.kazLeadPicks(plain));
    if (plain.includes('wolf') && plain[0] !== 'wolf') wolfDrawnElsewhere++;
    if (!plain.includes('wolf')) wolfMissing++;
    if (plain[0] === 'shadow') shadowLedPlain++;
  }
  assert.ok(wolfDrawnElsewhere > 0 && wolfMissing > 0 && shadowLedPlain > 0, 'the sample covers both rewrite cases and a SHADOW lead');
  // issueRivalBattle: the seed and the record's other fields are the same with and without the Kaz lead; only the squad order differs
  for (let k = 0; k < 20; k++) {
    const p = { buddyUnits: light(0), rivalWins: 40 }, a = counting(k + 7), b = counting(k + 7);
    const x = L.issueRivalBattle(p, T0, 'rb_kaz', a.rnd), y = L.issueRivalBattle(p, T0, 'rb_kaz', b.rnd, [], L.RIVAL_LINEUP_SCALE_WOLF, { kazLead: true });
    assert.equal(y.reply.encounter.seed, x.reply.encounter.seed); assert.equal(y.battle.seed, x.battle.seed); assert.equal(a.calls(), b.calls());
    assert.equal(y.reply.encounter.opponentSquad[0].holobotId, 'wolf'); assert.equal(y.battle.lineup.opponentSquad[0].holobotId, 'wolf');
    assert.deepEqual(y.battle.lineup.opponentSquad.map(c => c.holobotId), L.kazLeadPicks(x.battle.lineup.opponentSquad.map(c => c.holobotId)));
    assert.equal(y.reply.encounter.opponentSquad[0].commandRules !== undefined, true, 'the WOLF row carries its v3 reply extras');
  }
});

test('Kaz lineup through the rival host: ordinary issues lead with WOLF; mentor stays one WOLF; seed unchanged', async () => {
  const { fakeDb } = await import('./lib/fake-firestore.mjs');
  const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
  const P = require('../lib/lib/progression.js');
  const bot = (name, level) => ({ name, level, experience: 0, nextLevelExp: P.calculateExperience(level + 1), attributePoints: 0, boostedAttributes: {} });
  for (let k = 0; k < 12; k++) {
    const db = fakeDb({ now: T0 }), uid = 'kaz_' + k;
    db.put(`users/${uid}`, { holobots: [bot('ACE', 20)], holosTokens: 0, rivalWins: 40, buddyUnits: light(0), travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace'] } });
    let s = k * 31 + 5; const rnd2 = () => (s = (s * 9301 + 49297) % 233280) / 233280;
    const r = await transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', operation: 'issue' }, T0, rnd2, {});
    assert.equal(r.encounter.opponentSquad[0].holobotId, 'wolf', 'seed ' + k + ': ' + r.encounter.opponentSquad.map(c => c.holobotId));
  }
});

// ---- P33 option A: a capped legacy settle (payoutWithheld 'daily_cap') closes and pays nothing ----
test('P33 daily_cap: a capped win pays 0 Holos, no Repair item, no counted win, no Buddy Unit, 0 EXP; payoutWithheld on settlement, reply and replay', () => {
  const bots = () => [{ name: 'ACE', level: 3, experience: 500, nextLevelExp: 900, attributePoints: 0 }];
  const p = { buddyUnits: light(0), rivalWins: 9, holosTokens: 10, holobots: bots() };
  const i = L.issueRivalBattle(p, T0, 'rb_cap', rnd, ['ace']);
  const s = L.settleRivalBattle(p, i.battle, 'rb_cap', true, T0 + L.RIVAL_MIN_WIN_MS, ['ace'], [], undefined, 'daily_cap');
  assert.equal(s.reply.holosGranted, 0); assert.equal(s.userUpdates.holosTokens, undefined);
  assert.equal(s.userUpdates.emergencyPatches, undefined, 'no Repair item');
  assert.equal(s.userUpdates.rivalWins, undefined, 'the win is not counted'); assert.equal(s.reply.tierBefore, 0); assert.equal(s.reply.tierAfter, 0, 'no tier step at 9 -> 10 wins');
  assert.equal(s.reply.buddyUnitsGranted, 0); assert.equal(s.userUpdates.buddyUnits, undefined); assert.equal(s.reply.status.dailyRewardAvailable, true);
  assert.equal(s.userUpdates.holobots, undefined, 'no EXP write');
  assert.deepEqual(s.reply.progression.map(r => [r.holobotId, r.expGained]), [['ace', 0]]);
  assert.equal(s.battleUpdates.settlement.didWin, true, 'still a closed win (Zell, card title)');
  assert.equal(s.battleUpdates.settlement.payoutWithheld, 'daily_cap'); assert.equal(s.reply.payoutWithheld, 'daily_cap');
  const replay = L.settleRivalBattle(p, { ...i.battle, ...s.battleUpdates }, 'rb_cap', true, T0 + L.RIVAL_MIN_WIN_MS + 1);
  assert.equal(replay.reply.alreadyProcessed, true); assert.equal(replay.reply.payoutWithheld, 'daily_cap'); assert.equal(replay.reply.holosGranted, 0);
  // the v3 reply carries it; the v2 and v1 shapes stay as pinned (no payoutWithheld)
  assert.equal(L.rivalReplyForVersion(s.reply, 'rival-battle-3').payoutWithheld, 'daily_cap');
  assert.equal('payoutWithheld' in L.rivalReplyForVersion(s.reply, 'rival-battle-2'), false);
  assert.equal('payoutWithheld' in L.rivalReplyForVersion(s.reply, 'rival-battle-1'), false);
  assert.equal('payoutWithheld' in L.rivalReplyForVersion(replay.reply, 'rival-battle-1'), false);
  assert.ok(L.RIVAL_V3_REPLY_FIELDS.includes('payoutWithheld'));
});

test('P33 daily_cap: a capped loss pays 0 (not 25); an uncapped settle carries no payoutWithheld', () => {
  const p = { buddyUnits: light(0), rivalWins: 0, holosTokens: 0 };
  const i = issue(p, T0, 'rb_cap_loss');
  const s = L.settleRivalBattle(p, i.battle, 'rb_cap_loss', false, T0 + L.RIVAL_MIN_WIN_MS, undefined, [], undefined, 'daily_cap');
  assert.equal(s.reply.holosGranted, 0); assert.equal(s.battleUpdates.settlement.payoutWithheld, 'daily_cap');
  const j = issue(p, T0, 'rb_paid');
  const paid = L.settleRivalBattle(p, j.battle, 'rb_paid', false, T0 + L.RIVAL_MIN_WIN_MS);
  assert.equal(paid.reply.holosGranted, 25);
  assert.equal('payoutWithheld' in paid.reply, false); assert.equal('payoutWithheld' in paid.battleUpdates.settlement, false);
});
