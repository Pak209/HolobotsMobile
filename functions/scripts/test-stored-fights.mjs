// A stored fight this server can no longer read locks nothing: a finished one is read as finished; an open one is closed at the next call,
// without a win or a loss and with everything back that was paid for it. The fixture holds the first duel-rules-10 fights as they were
// issued, one per host; the rules changed under the same name since.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as H from './lib/live-hosts.mjs';
import { fakeDb } from './lib/fake-firestore.mjs';
import { pinFlags } from './lib/flag-env.mjs';
import { F, recordFightLog } from './lib/fight-replay-helpers.mjs';
import { T, CONFIG, profile as zoneProfile } from './zone-expedition-fixtures.mjs';
const require = createRequire(import.meta.url);
const { readIssue } = require('../lib/sim/fight/replay.js'), A = require('../lib/arena/arenaMatchStore.js'), S = require('../lib/story/cupLiveStore.js'), I = require('../lib/quests/introQuestStore.js');
const { transactDuelHealing } = require('../lib/duels/duelHealingHost.js'), Z = require('../lib/holozone/expedition.js'), { transactExpedition } = require('../lib/holozone/expeditionStore.js');
pinFlags({ HOLOCITY_RULES_10: '1', HOLOCITY_RIVAL_SCALING: undefined, HOLOCITY_REWARDS_79: undefined, HOLOCITY_CUP_LIVE: undefined });
const FIRST = JSON.parse(readFileSync(new URL('./fixtures/stored-fights/duel-rules-10-first.json', import.meta.url)));
const older = (host, id) => ({ ...structuredClone(FIRST[host]), rulesId: `duel-rules-10:${id}` });
const HOUR = 3_600_000, lines = [], log = console.warn; console.warn = (x) => { lines.push(String(x)); };
const said = (host) => { const n = lines.filter((x) => { try { const l = JSON.parse(x); return l.event === 'stored_fight_unreadable' && l.host === host; } catch { return false; } }).length; lines.length = 0; return n; };
const path = { rival: (w) => `rivalBattles/${w.uid}/battles/${w.id}`, arena: (w) => `arenaMatches/${w.uid}/matches/${w.id}`, wild: (w) => `wildDuels/${w.uid}/duels/${w.id}`, court: (w) => `holoZoneRuns/${w.uid}` };
/** The fight's stored block as the first version wrote it. */
function age(host, w) {
  const doc = structuredClone(w.db.read(path[host](w))), put = (d) => { d.duel = older(host, w.id); };
  if (host === 'court') put(doc.runs.find((r) => r.runId === w.id)); else put(doc);
  w.db.put(path[host](w), doc);
}
test('the fixture is a fight of this name that this server does not read', () => { for (const host of Object.keys(H.HOSTS)) assert.throws(() => readIssue(older(host, 'x')), (e) => e.code === 'invalid_issue', host); });

const purse = (w) => { const { holosTokens, arenaPassses, buddyUnits, wins, losses, holobots, syncPoints } = w.user(); return { holosTokens, arenaPassses, buddyUnits, wins, losses, exp: holobots[0].experience, syncPoints }; };
const hp = (w) => w.user().holobotVitals?.ace?.currentHealth;
const FULL = { holosTokens: 1000, arenaPassses: 5, buddyUnits: { light: 3, medium: 0, heavy: 0 }, wins: 0, losses: 0, exp: 0, syncPoints: 0 };
for (const [host, open] of Object.entries(H.HOSTS)) {
  test(`${host}: an open one is closed at once, free, and the next fight is issued`, async () => {
    const w = await open('duel-rules-10'), full = hp(w); age(host, w);
    const next = await w.again(w.from + 60_000); assert.ok(next, host); assert.equal(said(host), 1, 'one log line');
    if (host === 'arena') assert.equal(w.stored().settlementReceipt.outcome, 'cancelled_before_start');
    else assert.equal((host === 'rival' ? w.stored().settlement : w.stored()).closedBy, 'left_before_fight');
    // what the new fight costs is all that is gone
    assert.deepEqual(purse(w), { ...FULL, ...(host === 'arena' ? { holosTokens: 950 } : {}), ...(host === 'wild' ? { buddyUnits: { light: 2, medium: 0, heavy: 0 } } : {}) }); assert.equal(hp(w), full);
  });
  test(`${host}: its late result, or a leave, finds it closed without a loss`, async () => {
    for (const act of [(w) => w.settle(H.rushLog(w.duel), w.from + 60_000), (w) => w.leave(w.from + 60_000)]) {
      const w = await open('duel-rules-10'); age(host, w); let answer; try { answer = await act(w); } catch (e) { answer = e; }
      assert.ok(!['unavailable', 'replay_mismatch'].includes(answer?.code), `${host} ${answer?.code}`); assert.deepEqual(purse(w), FULL); assert.equal(said(host), 1);
      const before = H.dump(w.db); try { await act(w); } catch {} assert.equal(H.dump(w.db), before, 'once');
    }
  });
  test(`${host}: three hours later it is still no loss`, async () => {
    const w = await open('duel-rules-10'); age(host, w); await w.again(w.from + 3 * HOUR); assert.equal(purse(w).losses, 0); assert.equal(said(host), 1);
    if (host === 'rival') assert.deepEqual(w.db.read(`rivalBattles/${w.uid}`).rivalLastSettledAtMs, {});
  });
  test(`${host}: a finished one is answered from its receipt`, async () => {
    const w = await open('duel-rules-10'), first = await w.settle(H.rushLog(w.duel), w.from + 100_000); assert.equal(w.won(first), true); age(host, w);
    const before = H.dump(w.db), again = await w.settle(H.rushLog(w.duel), w.from + 101_000); assert.equal(w.won(again), true); assert.equal(H.dump(w.db), before); assert.equal(said(host), 0);
    assert.ok(await w.again(w.from + 3 * HOUR));
  });
  test(`${host}: a readable open fight is left alone`, async () => {
    const w = await open('duel-rules-10'); try { await w.again(w.from + 1_000); } catch {} assert.equal(said(host), 0); if (host !== 'wild' && host !== 'court') assert.ok(!w.stored().settlement && !w.stored().settlementReceipt);
  });
}
const arena = (w, c, t) => A.transactArenaMatch(w.db, w.uid, { schemaVersion: 'arena-match-1', ...c }, t, { arenaFightReplay: true, ...H.FIGHT });
test('arena: the page that asks for the latest match opens after a finished one, and after an open one', async () => {
  const w = await H.HOSTS.arena('duel-rules-10'); await w.settle(H.rushLog(w.duel), w.from + 100_000); age('arena', w);
  assert.equal((await arena(w, { operation: 'resume' }, w.from + 200_000)).match.state, 'settled');
  const o = await H.HOSTS.arena('duel-rules-10'); age('arena', o); const r = await arena(o, { operation: 'resume' }, o.from + 60_000);
  assert.deepEqual([r.match.state, r.match.settlementReceipt.refund.amount, o.db.read(`arenaMatches/${o.uid}`).open], ['cancelled', 50, false]); assert.equal(said('arena'), 1);
});
test('arena: paid but not started, with the free first entry: the entry comes back', async () => {
  const w = await H.HOSTS.arena('duel-rules-10'); await w.leave(w.from + 1_000, true);
  const again = await arena(w, { operation: 'issue', requestId: 'req_unstarted', tierId: 'rookie', paymentMethod: 'pass', holobotId: 'ace', opponentName: 'HARE', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' }, w.from + 2_000);
  const v = { ...w, id: again.matchId }; age('arena', v); await arena(w, { operation: 'cancel', matchId: v.id }, w.from + HOUR); assert.deepEqual(purse(w), FULL); assert.equal(said('arena'), 1);
});
test('First Steps: a won Arena fight still counts when its fight is no longer read', async () => {
  const w = await H.HOSTS.arena('duel-rules-10'); await w.settle(H.rushLog(w.duel), w.from + 100_000); age('arena', w);
  assert.equal(A.readArenaMatchRecord(w.stored(), w.id).settlementReceipt.outcome, 'win');
});
test('rival: the healing run of such a fight closes with it', async () => {
  const w = await H.HOSTS.rival('duel-rules-10'), run = await transactDuelHealing(w.db, w.uid, { schemaVersion: 'duel-healing-1', operation: 'issue', fielded: ['ace'] }, w.from + 1_000); age('rival', w);
  await w.again(w.from + 60_000); const d = w.db.read(`duelHealingRuns/${w.uid}`); assert.deepEqual([d.runId, d.open, d.closedBy], [run.runId, false, 'battle_closed']); said('rival');
});
test('live cup: the bout is given back and comes again', async () => {
  const a = H.account(), FIGHT = { cupLive: true, fightReplay: true, fightChase: true, fightAttrs: true };
  const paid = await A.transactArenaMatch(a.db, a.uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: 'req_entry_1', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', tournamentId: 'starter', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-10' }, H.T0, FIGHT);
  const call = (c, ms) => S.transactCupLive(a.db, a.uid, { schemaVersion: 'cup-live-1', matchId: paid.matchId, ...c }, H.T0 + ms, FIGHT); const round = (await call({ operation: 'start' }, 1_000)).cup.round;
  const state = () => a.db.read(`arenaBrackets/${a.uid}/live/${paid.matchId}`), spoil = (id) => { const p = `arenaBrackets/${a.uid}/live/${paid.matchId}/bouts/${id}`; a.db.put(p, { ...a.db.read(p), duel: older('rival', id) }); };
  for (const [n, act] of [[1, (b) => call({ operation: 'settle', battleId: b.battleId, inputLog: H.rushLog(b.duel) }, 100_000)], [2, () => call({ operation: 'resume' }, 4 * HOUR)]]) {
    const b = await call({ operation: 'bout', requestId: `req_bout_${n}`, expectedRound: round }, n * 10_000); spoil(b.battleId); try { await act(b); } catch (e) { assert.equal(e.code, 'unknown_bout'); }
    assert.deepEqual([state().phase, state().open, said('cup')], ['ready', null, 1]);
  }
  const b = await call({ operation: 'bout', requestId: 'req_bout_9', expectedRound: round }, 5 * HOUR), r = await call({ operation: 'settle', battleId: b.battleId, inputLog: H.rushLog(b.duel) }, 5 * HOUR + 100_000); assert.equal(r.cup.round, round + 1);
});
test('expedition: the beast waits as before the fight, and the energy is back', async () => {
  pinFlags({ HOLOCITY_FIGHT_REPLAY: '1', [Z.ZONE_REALTIME_FLAG]: '1', HOLOCITY_FIGHT_CHASE: '1', HOLOCITY_FIGHT_ATTRS: '1' });
  const db = fakeDb({ now: T }), uid = 'zone_1'; db.put(`users/${uid}`, zoneProfile({ holobots: ['ACE', 'KUMA', 'SHADOW'].map((name) => ({ name, level: 10 })) }));
  let n = 0; const call = (c, at) => transactExpedition(db, uid, { schemaVersion: 'zone-run-6', ...(c.operation === 'status' ? {} : { requestId: `zone_req_${++n}` }), ...c }, at, { config: CONFIG, newId: () => 'run_1', seed: () => 1 });
  const i = await call({ operation: 'issue', repairKits: 0, carryExtractionCharge: false, duelInputs: 'duel-inputs-2' }, T); await call({ operation: 'move', runId: 'run_1', sectorId: 'gate1' }, T + 1);
  const at = i.run.layout.sectors.find((x) => x.band === 1 && !x.safe && x.cache).id, stored = () => db.read(`holoZoneRuns/${uid}/expeditions/run_1`); await call({ operation: 'move', runId: 'run_1', sectorId: at }, T + 2); const energy = stored().energy;
  for (const act of [(f) => call({ operation: 'fight_settle', runId: 'run_1', fightId: f.fightId, inputLog: recordFightLog(f.issue, { read: () => F.idleInput() }).wire }, T + 60_000), () => call({ operation: 'status' }, T + 60_000), (f) => call({ operation: 'resume', runId: 'run_1', fightId: f.fightId }, T + 9 * HOUR)]) {
    await call({ operation: 'engage', runId: 'run_1', duelInputs: 'duel-inputs-2' }, T + 100); assert.ok(stored().energy < energy);
    const f = structuredClone(stored().pendingFight); db.put(`holoZoneRuns/${uid}/expeditions/run_1`, { ...stored(), pendingFight: { ...f, issue: older('rival', f.fightId) } });
    try { await act(f); } catch (e) { assert.equal(e.code, 'no_pending_fight'); }
    assert.deepEqual([stored().pendingFight, stored().energy, stored().state, db.read(`users/${uid}`).expeditionSupplies.energy, said('expedition')], [null, energy, 'open', energy, 1]);
  }
});
test.after(() => { console.warn = log; });
