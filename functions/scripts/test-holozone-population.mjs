// DECISIONS #54 plan §P1 item 2 domain tests: the zone's beast roster / spawn counts / respawn rule served by zone and
// tier on holozone-run-2 (issue + status), v1 replies byte-identical to the deployed shape, the table's data rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Z = require('../lib/lib/holoZoneRuns.js');
const W = require('../lib/lib/holoZoneWire.js');
const P = require('../lib/lib/holoZonePopulation.js');
const B = require('../lib/lib/battleSettlement.js');

const T0 = Date.UTC(2026, 9, 6, 18, 0, 0);
const ID = '0b9f3c1e-1d2a-4c3b-9a8f-000000000001';
const bots = () => [
  { name: 'ACE', level: 4, experience: 1700, nextLevelExp: 2500, rank: 'Starter', attributePoints: 1, boostedAttributes: { attack: 3 }, career: { workouts: 2 } },
  { name: 'KUMA', level: 1, experience: 350, nextLevelExp: 400, attributePoints: 0 },
];
const issue = () => Z.issueHoloZoneRun([], 'neonforest', ['ace', 'kuma'], ID, T0 - Z.HOLOZONE_MIN_XP_MS);
const settle = (runs) => Z.settleHoloZoneRun({ holobots: bots() }, runs, { runId: ID, kills: 3, bossDefeated: false, fielded: ['ace', 'kuma'] }, T0);
const V1 = 'holozone-run-1', V2 = 'holozone-run-2';

// The deployed holozone-run-1 replies for the inputs above, as main d5ad1de's rule functions print them (key order included).
const PINNED_V1 = {
  issue: '{"schemaVersion":"holozone-run-1","runId":"0b9f3c1e-1d2a-4c3b-9a8f-000000000001","zoneId":"neonforest","tier":0,"squad":["ace","kuma"],"issuedAtMs":1791309580000,"expiresAtMs":1791316780000}',
  status: '{"schemaVersion":"holozone-run-1","run":{"runId":"0b9f3c1e-1d2a-4c3b-9a8f-000000000001","zoneId":"neonforest","tier":0,"squad":["ace","kuma"],"issuedAtMs":1791309580000,"expiresAtMs":1791316780000}}',
  settle: '{"schemaVersion":"holozone-run-1","runId":"0b9f3c1e-1d2a-4c3b-9a8f-000000000001","alreadyProcessed":false,"settlement":{"kind":"beast","zoneId":"neonforest","tier":0,"kills":3,"bossDefeated":false,"fielded":["ace","kuma"],"didWin":true,"combosCompleted":3,"perfectDefenses":0,"tableExp":123,"expPerHolobot":123,"expWithheld":false,"settledAtMs":1791309600000},"progression":[{"holobotId":"ace","expGained":123,"levelBefore":4,"levelAfter":5,"attributePoints":2,"experience":1823,"nextLevelExp":3600,"rank":"Starter"},{"holobotId":"kuma","expGained":123,"levelBefore":1,"levelAfter":2,"attributePoints":1,"experience":473,"nextLevelExp":500,"rank":"Starter"}]}',
  statusAfter: '{"schemaVersion":"holozone-run-1","run":null}',
};
const NEONFOREST_T0 = {
  zoneId: 'neonforest', tier: 0,
  beasts: [{ beastId: 'scrapling', count: 3, respawn: { kind: 'timer', delaySeconds: 8, maxRespawns: 22 } }],
  boss: { bossId: 'root_nexus', count: 1, respawn: { kind: 'none' } },
  spawnCount: 3, maxKillsCredited: 25,
};

test('table: every zone in HOLOZONE_ZONE_TIERS has a population row for its tier; every row is well-formed; the table is frozen', () => {
  const coverage = P.holoZonePopulationCoverage();
  assert.deepEqual(coverage, Object.entries(Z.HOLOZONE_ZONE_TIERS).map(([zoneId, tier]) => ({ zoneId, tier, covered: true })));
  for (const [zoneId, rows] of Object.entries(P.HOLOZONE_POPULATION_TABLE)) {
    assert.ok(Object.isFrozen(rows), zoneId);
    for (const [tier, row] of Object.entries(rows)) assert.ok(P.validHoloZonePopulationRow(row), `${zoneId} tier ${tier}`);
  }
  assert.ok(Object.isFrozen(P.HOLOZONE_POPULATION_TABLE));
});

test('producer defaults: the Neon Forest at tier 0 fields three Scraplings (8 s, 22 returns: 3 + 22 = the 25 credited kills) and the Root Nexus once', () => {
  const p = P.holoZonePopulation('neonforest', 0);
  assert.deepEqual(p, NEONFOREST_T0);
  assert.equal(p.maxKillsCredited, B.MAX_PERFORMANCE_EVENTS);
  assert.equal(p.spawnCount + p.beasts.reduce((n, b) => n + (b.respawn.kind === 'timer' ? b.respawn.maxRespawns : 0), 0), p.maxKillsCredited, 'the roster never promises more Scrapling kills than the host credits');
  assert.equal(p.beasts[0].beastId, 'scrapling'); assert.equal(p.boss.respawn.kind, 'none');
  // Every beast / boss id obeys the lowercase stable-id rule Unity's BeastSnapshot.beastId uses.
  for (const id of [...p.beasts.map(b => b.beastId), p.boss.bossId]) assert.match(id, P.HOLOZONE_BEAST_ID);
});

// Pak 2026-11-28: the two promoted zones, the 2026-10-11 producer defaults moved verbatim from the drafts module.
const timer = (delaySeconds, maxRespawns) => ({ kind: 'timer', delaySeconds, maxRespawns });
const TIDE_HOLLOW_T1 = {
  zoneId: 'tide_hollow', tier: 1,
  beasts: [{ beastId: 'cacheback', count: 3, respawn: timer(8, 14) }, { beastId: 'nullstalker', count: 2, respawn: timer(12, 6) }],
  boss: null, spawnCount: 5, maxKillsCredited: 25,
};
const SKY_REACH_T2 = {
  zoneId: 'sky_reach', tier: 2,
  beasts: [{ beastId: 'nullstalker', count: 3, respawn: timer(8, 12) }, { beastId: 'wyrm', count: 2, respawn: timer(15, 8) }],
  boss: null, spawnCount: 5, maxKillsCredited: 25,
};
// The issue / status replies for the promoted zones, written out by hand (same run id and times as PINNED_V1).
const RUN_JSON = (zoneId, tier) => `"runId":"0b9f3c1e-1d2a-4c3b-9a8f-000000000001","zoneId":"${zoneId}","tier":${tier},"squad":["ace","kuma"],"issuedAtMs":1791309580000,"expiresAtMs":1791316780000`;
const TIDE_POP_JSON = '{"zoneId":"tide_hollow","tier":1,"beasts":[{"beastId":"cacheback","count":3,"respawn":{"kind":"timer","delaySeconds":8,"maxRespawns":14}},{"beastId":"nullstalker","count":2,"respawn":{"kind":"timer","delaySeconds":12,"maxRespawns":6}}],"boss":null,"spawnCount":5,"maxKillsCredited":25}';
const SKY_POP_JSON = '{"zoneId":"sky_reach","tier":2,"beasts":[{"beastId":"nullstalker","count":3,"respawn":{"kind":"timer","delaySeconds":8,"maxRespawns":12}},{"beastId":"wyrm","count":2,"respawn":{"kind":"timer","delaySeconds":15,"maxRespawns":8}}],"boss":null,"spawnCount":5,"maxKillsCredited":25}';
const PINNED_PROMOTED = {
  tide_hollow: {
    v1Issue: `{"schemaVersion":"holozone-run-1",${RUN_JSON('tide_hollow', 1)}}`,
    v2Issue: `{"schemaVersion":"holozone-run-2",${RUN_JSON('tide_hollow', 1)},"population":${TIDE_POP_JSON}}`,
    v2Status: `{"schemaVersion":"holozone-run-2","run":{${RUN_JSON('tide_hollow', 1)}},"population":${TIDE_POP_JSON}}`,
  },
  sky_reach: {
    v1Issue: `{"schemaVersion":"holozone-run-1",${RUN_JSON('sky_reach', 2)}}`,
    v2Issue: `{"schemaVersion":"holozone-run-2",${RUN_JSON('sky_reach', 2)},"population":${SKY_POP_JSON}}`,
    v2Status: `{"schemaVersion":"holozone-run-2","run":{${RUN_JSON('sky_reach', 2)}},"population":${SKY_POP_JSON}}`,
  },
};

test('promoted zones (Pak 2026-11-28): tide_hollow tier 1 and sky_reach tier 2 serve the producer-default rosters, 5 bodies + 20 returns = the 25 credited kills, no boss named', () => {
  assert.deepEqual(P.holoZonePopulation('tide_hollow', 1), TIDE_HOLLOW_T1);
  assert.deepEqual(P.holoZonePopulation('sky_reach', 2), SKY_REACH_T2);
  for (const p of [TIDE_HOLLOW_T1, SKY_REACH_T2]) {
    assert.equal(p.spawnCount + p.beasts.reduce((n, b) => n + (b.respawn.kind === 'timer' ? b.respawn.maxRespawns : 0), 0), B.MAX_PERFORMANCE_EVENTS, p.zoneId);
    // Only the four Unity BeastSnapshot ids (the scenes field stand-ins on the Neon Forest rigs).
    for (const b of p.beasts) assert.ok(['scrapling', 'nullstalker', 'cacheback', 'wyrm'].includes(b.beastId), `${p.zoneId}: ${b.beastId}`);
  }
  // Only the zone's own tier has a row; the coverage pin above covers both.
  for (const [z, t] of [['tide_hollow', 0], ['tide_hollow', 2], ['sky_reach', 1], ['sky_reach', 0]]) assert.equal(P.holoZonePopulation(z, t), null, `${z}@${t}`);
  assert.deepEqual(P.holoZonePopulationCoverage(), [
    { zoneId: 'neonforest', tier: 0, covered: true }, { zoneId: 'tide_hollow', tier: 1, covered: true }, { zoneId: 'sky_reach', tier: 2, covered: true }]);
  // Known-bad: a one-value edit is not the producer default.
  assert.notDeepEqual(P.holoZonePopulation('sky_reach', 2), { ...SKY_REACH_T2, beasts: [SKY_REACH_T2.beasts[0], { ...SKY_REACH_T2.beasts[1], respawn: timer(15, 9) }] });
});

test('promoted zones: v1 / v2 issue and v2 status bytes are the hand-written pins; v1 never carries a population; the Neon Forest pins are unchanged beside them', () => {
  for (const [zoneId, pin] of Object.entries(PINNED_PROMOTED)) {
    const i = Z.issueHoloZoneRun([], zoneId, ['ace', 'kuma'], ID, T0 - Z.HOLOZONE_MIN_XP_MS);
    assert.equal(JSON.stringify(W.holoZoneIssueReplyForVersion(i.reply, V1)), pin.v1Issue, zoneId);
    assert.equal(JSON.stringify(W.holoZoneIssueReplyForVersion(i.reply, V2)), pin.v2Issue, zoneId);
    assert.equal(JSON.stringify(W.holoZoneStatusReplyForVersion(Z.holoZoneStatus(i.doc.runs, T0), V2)), pin.v2Status, zoneId);
    assert.equal('population' in W.holoZoneIssueReplyForVersion(i.reply, V1), false);
  }
  assert.equal(JSON.stringify(W.holoZoneIssueReplyForVersion(issue().reply, V1)), PINNED_V1.issue);
  // Known-bad: the pin with the tier changed is not what the host serves.
  const i = Z.issueHoloZoneRun([], 'sky_reach', ['ace', 'kuma'], ID, T0 - Z.HOLOZONE_MIN_XP_MS);
  assert.notEqual(JSON.stringify(W.holoZoneIssueReplyForVersion(i.reply, V2)), PINNED_PROMOTED.sky_reach.v2Issue.replace('"tier":2', '"tier":1'));
});

test('lookup: a fresh copy each call (mutating a reply never touches the table); unknown zone / tier → null', () => {
  const a = P.holoZonePopulation('neonforest', 0);
  a.beasts[0].count = 99; a.beasts[0].respawn.delaySeconds = 0; a.boss.count = 5; a.beasts.push({ beastId: 'wyrm', count: 1, respawn: { kind: 'none' } });
  assert.deepEqual(P.holoZonePopulation('neonforest', 0), NEONFOREST_T0);
  assert.equal(P.holoZonePopulation('neonforest', 1), null);
  assert.equal(P.holoZonePopulation('crystalcaves', 0), null);
  assert.equal(P.holoZonePopulation('toString', 0), null);
  assert.equal(P.holoZonePopulation('neonforest', 'toString'), null);
});

test('known-bad rows are rejected by the shape rule (the control for the table test)', () => {
  const ok = { beasts: [{ beastId: 'scrapling', count: 1, respawn: { kind: 'timer', delaySeconds: 8, maxRespawns: 24 } }], boss: null };
  assert.ok(P.validHoloZonePopulationRow(ok));
  const bad = [
    { ...ok, beasts: [] },
    { ...ok, beasts: [ok.beasts[0], { ...ok.beasts[0] }] },
    { ...ok, beasts: [{ ...ok.beasts[0], beastId: 'Scrapling' }] },
    { ...ok, beasts: [{ ...ok.beasts[0], beastId: 'has space' }] },
    { ...ok, beasts: [{ ...ok.beasts[0], count: 0 }] },
    { ...ok, beasts: [{ ...ok.beasts[0], count: 1.5 }] },
    { ...ok, beasts: [{ ...ok.beasts[0], respawn: { kind: 'timer', delaySeconds: -1, maxRespawns: 24 } }] },
    { ...ok, beasts: [{ ...ok.beasts[0], respawn: { kind: 'timer', delaySeconds: 8, maxRespawns: 2.5 } }] },
    { ...ok, beasts: [{ ...ok.beasts[0], respawn: { kind: 'timer', delaySeconds: 8, maxRespawns: -1 } }] },
    { ...ok, beasts: [{ ...ok.beasts[0], respawn: { kind: 'random' } }] },
    { ...ok, boss: { bossId: 'ROOT', count: 1, respawn: { kind: 'none' } } },
    { ...ok, boss: { bossId: 'root_nexus', count: 0, respawn: { kind: 'none' } } },
  ];
  for (const row of bad) assert.equal(P.validHoloZonePopulationRow(row), false, JSON.stringify(row));
});

test('requests: holozone-run-2 is accepted and carried on the command; missing = v1; any other version is invalid_request', () => {
  assert.deepEqual(Z.validateHoloZoneCommand({ operation: 'status' }), { operation: 'status', schemaVersion: V1 });
  assert.deepEqual(Z.validateHoloZoneCommand({ schemaVersion: V2, operation: 'status' }), { operation: 'status', schemaVersion: V2 });
  assert.deepEqual(Z.validateHoloZoneCommand({ schemaVersion: V2, operation: 'issue', zoneId: 'neonforest' }), { operation: 'issue', zoneId: 'neonforest', schemaVersion: V2 });
  assert.equal(Z.validateHoloZoneCommand({ schemaVersion: V2, operation: 'settle', runId: ID, kills: 1, bossDefeated: false, fielded: [] }).schemaVersion, V2);
  for (const v of ['holozone-run-3', 'holozone-run-0', 'rival-battle-3', 2, null, '']) {
    assert.throws(() => Z.validateHoloZoneCommand({ schemaVersion: v, operation: 'status' }), /invalid_request/, JSON.stringify(v));
  }
});

test('v1 replies are byte-identical to the deployed holozone-run-1 shape (pinned strings, key order included)', () => {
  const i = issue();
  assert.equal(JSON.stringify(W.holoZoneIssueReplyForVersion(i.reply, V1)), PINNED_V1.issue);
  assert.equal(JSON.stringify(W.holoZoneStatusReplyForVersion(Z.holoZoneStatus(i.doc.runs, T0), V1)), PINNED_V1.status);
  const s = settle(i.doc.runs);
  assert.equal(JSON.stringify(W.holoZoneSettleReplyForVersion(s.reply, V1)), PINNED_V1.settle);
  assert.equal(JSON.stringify(W.holoZoneStatusReplyForVersion(Z.holoZoneStatus(s.doc.runs, T0), V1)), PINNED_V1.statusAfter);
  // v1 is the identity: the very object the rules produced, no copy, no added key.
  assert.equal(W.holoZoneIssueReplyForVersion(i.reply, V1), i.reply);
  assert.equal('population' in W.holoZoneIssueReplyForVersion(i.reply, V1), false);
});

test('v2: issue adds population (= the table for the issued zone and tier); status adds the open run\'s population, null once settled; settle is the v1 reply under v2', () => {
  const i = issue();
  const v2 = W.holoZoneIssueReplyForVersion(i.reply, V2);
  assert.equal(v2.schemaVersion, V2);
  assert.deepEqual(Object.keys(v2), [...Object.keys(i.reply), 'population']);
  assert.deepEqual(v2.population, P.holoZonePopulation('neonforest', 0));
  assert.deepEqual(v2.population, NEONFOREST_T0);
  const st = W.holoZoneStatusReplyForVersion(Z.holoZoneStatus(i.doc.runs, T0), V2);
  assert.equal(st.schemaVersion, V2); assert.deepEqual(st.run, i.reply.run ?? Z.viewOf(i.doc.runs[0])); assert.deepEqual(st.population, NEONFOREST_T0);
  const s = settle(i.doc.runs);
  const sv2 = W.holoZoneSettleReplyForVersion(s.reply, V2);
  assert.deepEqual(sv2, { ...s.reply, schemaVersion: V2 });
  assert.equal('population' in sv2, false);
  const after = W.holoZoneStatusReplyForVersion(Z.holoZoneStatus(s.doc.runs, T0), V2);
  assert.deepEqual(after, { schemaVersion: V2, run: null, population: null });
  // Expired / no open run: population null, never a throw.
  assert.deepEqual(W.holoZoneStatusReplyForVersion(Z.holoZoneStatus(i.doc.runs, T0 + Z.HOLOZONE_RUN_TTL_MS * 2), V2), { schemaVersion: V2, run: null, population: null });
});

test('control: the v2 bytes differ from the pinned v1 only by the version and the added population (strip them → the v1 bytes)', () => {
  const i = issue();
  const v2 = W.holoZoneIssueReplyForVersion(i.reply, V2);
  const text = JSON.stringify(v2);
  assert.notEqual(text, PINNED_V1.issue);
  const { population: _p, ...rest } = v2;
  assert.equal(JSON.stringify({ ...rest, schemaVersion: V1 }), PINNED_V1.issue);
  assert.deepEqual(W.HOLOZONE_V2_REPLY_FIELDS, ['population']);
  // A key-order-only change to the v1 reply would be caught by the pin (known-bad).
  const reordered = { runId: i.reply.runId, schemaVersion: i.reply.schemaVersion, zoneId: i.reply.zoneId, tier: i.reply.tier, squad: i.reply.squad, issuedAtMs: i.reply.issuedAtMs, expiresAtMs: i.reply.expiresAtMs };
  assert.notEqual(JSON.stringify(reordered), PINNED_V1.issue);
});

test('a zone with no population row still issues (population null), the run is otherwise the same', () => {
  const saved = P.HOLOZONE_POPULATION_TABLE;
  const i = issue();
  const reply = { ...i.reply, zoneId: 'neonforest', tier: 7 }; // a tier the table has no row for (the zone tier table says 0; simulate a re-tiered zone)
  const v2 = W.holoZoneIssueReplyForVersion(reply, V2);
  assert.equal(v2.population, null);
  assert.deepEqual({ ...v2, population: undefined, schemaVersion: V1 }, { ...reply, population: undefined });
  assert.equal(P.HOLOZONE_POPULATION_TABLE, saved);
});
