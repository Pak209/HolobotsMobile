// HoloZone entry: every Holobot with health left may go, a knocked-out one never holds the others back, and only a squad with
// nobody left is refused. Arena, rivals, wild duels, the Guild Court and expeditions keep the 25 % rule (ko-return-25).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Z = require('../lib/lib/holoZoneRuns.js');
const H = require('../lib/lib/rivalHealth.js');
const AH = require('../lib/lib/autoHeal.js');
const E = require('../lib/holozone/expedition.js');

const T0 = Date.UTC(2026, 11, 25, 12, 0, 0), MIN = 60_000, FLAG = 'rival-health-1';
const bot = name => ({ name, level: 1, experience: 0, nextLevelExp: 400, attributePoints: 0 });
const probe = require('../lib/lib/rivalLadder.js').buildPlayerCombatants({ holobots: [bot('ACE'), bot('KUMA'), bot('SHADOW')] }, ['ace', 'kuma', 'shadow']);
const MAX = Object.fromEntries(probe.map(p => [p.holobotId, p.maxHealth]));
/** ACE, KUMA, SHADOW with this health at T0 (undefined: never hurt). */
const profile = hp => ({ holobots: [bot('ACE'), bot('KUMA'), bot('SHADOW')], holosTokens: 0,
  holobotVitals: Object.fromEntries(Object.entries(hp).map(([id, h]) => [id, { currentHealth: h, maxHealth: MAX[id], hpUpdatedAt: T0 }])) });
const SQUAD = ['ace', 'kuma', 'shadow'];
let k = 0;
const uuid = () => `0b9f3c1e-1d2a-4c3b-9a8f-${String(++k).padStart(12, '0')}`;
const issue = (p, { squad = SQUAD, now = T0, zone = 'neonforest', runs = [], health = true } = {}) => {
  const r = Z.issueHoloZoneRun(runs, zone, squad, uuid(), now, { profile: p, includeHealth: health }); Object.assign(p, r.userUpdates); return r;
};
const settle = (p, runs, runId, fielded, health, now = T0 + MIN, kills = 1) => {
  const s = Z.settleHoloZoneRun(p, runs, { runId, kills, bossDefeated: false, fielded, health }, now); Object.assign(p, s.userUpdates); return s;
};
const hpOf = reply => reply.playerCombatants.map(c => [c.holobotId, c.currentHealth]);

test('a healthy, a hurt and a knocked-out one: the run is issued with each at his own health', () => {
  const p = profile({ kuma: 10, shadow: 0 });
  const { reply, doc } = issue(p);
  assert.deepEqual(hpOf(reply), [['ace', MAX.ace], ['kuma', 10], ['shadow', 0]]);
  assert.deepEqual(reply.squad, SQUAD);
  assert.equal(doc.runs[0].issuedVitals.shadow.currentHealth, 0);
  assert.equal(p.holobotVitals.shadow.currentHealth, 0, 'nobody is healed by going');
});

test('one health is enough, for one Holobot alone too', () => {
  assert.deepEqual(hpOf(issue(profile({ ace: 1 }), { squad: ['ace'] }).reply), [['ace', 1]]);
});

test('the leader knocked out: those who can stand come first, so an app that sends out slot 1 sends one who fights', () => {
  const { reply } = issue(profile({ ace: 0, kuma: 5 }));
  assert.deepEqual(reply.squad, ['kuma', 'shadow', 'ace']);
  assert.deepEqual(reply.playerCombatants.map(c => c.holobotId), reply.squad, 'the numbers follow the same order');
});

test('nobody has health left: refused in plain words, nothing written, the open run stays', () => {
  const p = profile({}); const first = issue(p);
  p.holobotVitals = profile({ ace: 0, kuma: 0, shadow: 0 }).holobotVitals; const before = structuredClone([p, first.doc]);
  assert.throws(() => issue(p, { runs: first.doc.runs }), e => {
    assert.equal(e.code, 'holobot_ko');
    assert.match(e.detail.message, /^Nobody in your squad has health left\. Repair one, or come back in \dm\.$/);
    assert.equal(e.detail.minHealthFraction, 0); assert.equal(e.detail.currentHealth, 0);
    assert.doesNotThrow(() => issue(structuredClone(p), { now: e.detail.readyAtMs }), 'the time it names is true');
    assert.throws(() => issue(structuredClone(p), { now: e.detail.readyAtMs - 1 }), /holobot_ko/);
    return true;
  });
  assert.deepEqual([p, first.doc], before);
});

test('healed between the refusal, or the notice, and the start: the run carries the new health', () => {
  const p = profile({ ace: 0 });
  assert.throws(() => issue(p, { squad: ['ace'] }), /holobot_ko/);
  p.travelSquad = { holobotIds: ['ace'] }; p.emergencyPatches = 1;
  Object.assign(p, require('../lib/lib/repairItems.js').repairUse(p, 'ace', 'item.emergency_patch', T0).updates);
  assert.equal(issue(p, { squad: ['ace'] }).reply.playerCombatants[0].currentHealth, p.holobotVitals.ace.currentHealth);
  assert.ok(p.holobotVitals.ace.currentHealth > 0);
});

test('the report: one who never fought is accepted at 0 and keeps the healing time he had; the fighter\'s loss is written', () => {
  const p = profile({ kuma: 40, shadow: 0 });
  const later = T0 + 10 * MIN, rested = AH.effectiveHealth({ currentHealth: 0, maxHealth: MAX.shadow, hpUpdatedAt: T0 }, later);
  assert.ok(rested > 0, 'fixture: ten minutes heal something');
  const run = issue(p);
  const s = settle(p, run.doc.runs, run.reply.runId, ['ace'], [{ holobotId: 'ace', currentHealth: 50 }, { holobotId: 'kuma', currentHealth: 40 }, { holobotId: 'shadow', currentHealth: 0 }], later);
  assert.equal(p.holobotVitals.ace.currentHealth, 50);
  assert.equal(AH.effectiveHealth(p.holobotVitals.shadow, later), rested, 'a visit he sat out does not set his healing back');
  assert.deepEqual(p.holobotVitals.shadow, { currentHealth: 0, maxHealth: MAX.shadow, hpUpdatedAt: T0 });
  assert.equal(p.holobotVitals.kuma.hpUpdatedAt, T0);
  assert.deepEqual(s.reply.progression.map(r => r.holobotId), ['ace']);
  // Sent again: replayed, nothing written.
  const before = structuredClone(p), again = settle(p, s.doc.runs, run.reply.runId, ['ace'], undefined, later + 1);
  assert.equal(again.reply.alreadyProcessed, true); assert.deepEqual(p, before);
});

test('the report: nobody goes up, and a loss off the field still counts', () => {
  const p = profile({ kuma: 40, shadow: 0 }), run = issue(p);
  assert.throws(() => settle(p, run.doc.runs, run.reply.runId, ['ace'], [{ holobotId: 'kuma', currentHealth: 41 }]), /invalid_request/);
  settle(p, run.doc.runs, run.reply.runId, ['ace'], [{ holobotId: 'kuma', currentHealth: 12 }]);
  assert.equal(p.holobotVitals.kuma.currentHealth, 12);
});

test('the report: a number above 0 for one the run holds at 0 is left out, and the others are still paid', () => {
  // Time heals him during a long visit, so an app can show, and send, a little more than the run holds.
  const later = T0 + 40 * MIN, p = profile({ kuma: 40, shadow: 0 }), run = issue(p), before = structuredClone(p.holobotVitals.shadow);
  assert.ok(AH.effectiveHealth(before, later) >= 3, 'fixture: forty minutes heal at least 3');
  const s = settle(p, run.doc.runs, run.reply.runId, ['ace', 'shadow'], [{ holobotId: 'ace', currentHealth: 50 }, { holobotId: 'shadow', currentHealth: 3 }], later);
  assert.deepEqual(s.reply.progression.map(r => r.holobotId), ['ace']); assert.equal(s.reply.holosGranted, 100);
  assert.equal(p.holobotVitals.ace.currentHealth, 50);
  assert.deepEqual(p.holobotVitals.shadow, before, 'neither raised nor set back');
  assert.throws(() => { const q = profile({ shadow: 0 }), r = issue(q, { squad: ['ace', 'shadow'] }); settle(q, r.doc.runs, r.reply.runId, ['ace'], [{ holobotId: 'kuma', currentHealth: 1 }]); }, /invalid_request/, 'one who is not in the run is still refused');
});

test('a knocked-out one an app reports as fielded earns nothing; repaired during the run he does', () => {
  for (const [health, earns] of [[0, ['ace']], [60, ['ace', 'shadow']]]) {
    const p = profile({ shadow: 0 }), run = issue(p);
    run.doc.runs[0].issuedVitals.shadow.currentHealth = health;   // what desktopItemsHost writes for a repair in the open run
    const s = settle(p, run.doc.runs, run.reply.runId, ['ace', 'shadow'], undefined);
    assert.deepEqual(s.reply.progression.map(r => r.holobotId), earns);
    assert.deepEqual(s.reply.settlement.fielded, earns, 'the reply names those who got something: the app checks one against the other');
    assert.equal(s.reply.holosGranted, 100, 'the visit pays as before');
  }
});

test('asked again after a lost answer: the second run is ruled the same way and the first one closes', () => {
  const p = profile({ ace: 0, kuma: 3 }), a = issue(p), b = issue(p, { runs: a.doc.runs, now: T0 + 1000 });
  assert.deepEqual(hpOf(b.reply), hpOf(a.reply)); assert.equal(b.doc.runs[0].closedAtMs, T0 + 1000);
});

test('unchanged: a client that cannot be told the health, the Guild Court, duels and expeditions keep the quarter', () => {
  const p = profile({ kuma: 10 });
  assert.throws(() => issue(p, { health: false }), /holobot_ko/, 'it would fight at full health');
  assert.throws(() => issue(p, { zone: 'guild_court' }), e => e.code === 'holobot_ko' && e.detail.minHealthFraction === AH.KO_RETURN_FRACTION);
  assert.throws(() => H.requireLivingVitals(p, SQUAD, T0), /holobot_ko/);
  assert.deepEqual(H.fightReadySquad(p, SQUAD, T0), ['ace', 'shadow']);
  assert.throws(() => E.issueExpedition({ ...p, storyFlags: { arenaGatheringSeen: true, tournamentsWon: 3, arenaArcBuilt: true, holoZonesArcBuilt: true }, travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: SQUAD } },
    { repairKits: 0, carryExtractionCharge: false }, 'x', 1, T0, {}), /holobot_ko/);
});
test('a damaged ledger still fails closed, and an empty squad is as before', () => {
  assert.throws(() => issue({ ...profile({}), holobotVitals: { ace: { currentHealth: -1, maxHealth: 10 } } }), /unavailable/);
  assert.deepEqual(issue(profile({}), { squad: [] }).reply.squad, []);
});
