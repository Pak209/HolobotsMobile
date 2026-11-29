// Promotion pin (Pak 2026-11-28: HoloZones open for every pilot, Tide Hollow comes in now). PR #67 item 4 recorded
// producer-default populations for tide_hollow and sky_reach as INERT drafts in lib/holoZonePopulationDrafts.ts; they moved,
// verbatim, into the live HOLOZONE_POPULATION_TABLE together with their HOLOZONE_ZONE_TIERS entries. Every gate runs a
// known-bad control next to its known-good: the live rows are exactly the producer defaults (test literals AND the
// Documentation/DRAFTS JSON mirror, the provenance record), the drafts registry is empty and no zone is both draft and
// live, the shape and ceiling rules, and no runtime import of the drafts module. (The live Neon Forest v1 / v2 bytes are
// pinned by test-holozone-population.mjs, which also pins the promoted zones' replies.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
const require = createRequire(import.meta.url);
const Z = require('../lib/lib/holoZoneRuns.js');
const P = require('../lib/lib/holoZonePopulation.js');
const B = require('../lib/lib/battleSettlement.js');
const D = require('../lib/lib/holoZonePopulationDrafts.js');
const ts = require('typescript');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'src');
const DRAFTS_MODULE = path.join(SRC, 'lib', 'holoZonePopulationDrafts.ts');
const DRAFT_JSON = path.join(HERE, '..', '..', 'Documentation', 'DRAFTS', '2026-10-10-future-zone-populations.json');

const PROMOTED = [['tide_hollow', 1], ['sky_reach', 2]];
// The four lowercase stable ids Unity's BeastSnapshot.beastId carries (HolobotsUnity StreamingAssets/Samples/encounter-payload.sample.json).
const UNITY_BEAST_IDS = ['scrapling', 'nullstalker', 'cacheback', 'wyrm'];

// The producer defaults (chair lane, 2026-10-11) as the holozone-run-2 `population` each promoted zone serves.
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

const liveRow = (zoneId, tier) => P.HOLOZONE_POPULATION_TABLE[zoneId][tier];
const mutated = (value, edit) => { const copy = structuredClone(value); edit(copy); return copy; };
const timerReturns = (p) => p.beasts.reduce((n, b) => n + (b.respawn.kind === 'timer' ? b.respawn.maxRespawns : 0), 0);
// The producer ceiling rule: the bodies at entry plus every timed return equal the kills the settle credits.
const ceilingHolds = (p) => p.spawnCount + timerReturns(p) === B.MAX_PERFORMANCE_EVENTS;

test('promoted: tide_hollow tier 1 and sky_reach tier 2 are live (tier entry AND table row) with exactly the producer-default rows; known-bad: a one-value edit no longer matches', () => {
  for (const [zoneId, tier] of PROMOTED) {
    assert.equal(Z.HOLOZONE_ZONE_TIERS[zoneId], tier, zoneId);
    assert.ok(Object.hasOwn(P.HOLOZONE_POPULATION_TABLE, zoneId) && Object.hasOwn(P.HOLOZONE_POPULATION_TABLE[zoneId], tier), zoneId);
    assert.ok(Object.isFrozen(P.HOLOZONE_POPULATION_TABLE[zoneId]), zoneId);
    assert.deepEqual(Object.keys(P.HOLOZONE_POPULATION_TABLE[zoneId]), [String(tier)], `${zoneId}: one row, its own tier`);
  }
  assert.deepEqual(P.holoZonePopulation('tide_hollow', 1), TIDE_HOLLOW_T1);
  assert.deepEqual(P.holoZonePopulation('sky_reach', 2), SKY_REACH_T2);
  // The same keys, in the same order, as the Neon Forest population; the bytes are the live builder's.
  const liveKeys = Object.keys(P.holoZonePopulation('neonforest', 0));
  for (const [zoneId, tier] of PROMOTED) {
    const p = P.holoZonePopulation(zoneId, tier);
    assert.deepEqual(Object.keys(p), liveKeys, zoneId);
    assert.equal(JSON.stringify(p), JSON.stringify(P.populationFromRow(zoneId, tier, liveRow(zoneId, tier))), zoneId);
  }
  // Known-bad: cacheback returns 14 -> 15 is caught by the same comparison.
  assert.equal(isDeepStrictEqual(P.holoZonePopulation('tide_hollow', 1), mutated(TIDE_HOLLOW_T1, (p) => { p.beasts[0].respawn.maxRespawns = 15; })), false);
});

test('drafts registry: empty after the move, frozen, every lookup null; no zone is both draft and live; known-bad: a registry still holding a promoted row is flagged', () => {
  assert.deepEqual(Object.keys(D.HOLOZONE_POPULATION_DRAFTS), []);
  assert.ok(Object.isFrozen(D.HOLOZONE_POPULATION_DRAFTS));
  for (const [z, t] of [...PROMOTED, ['neonforest', 0], ['toString', 0]]) assert.equal(D.draftZonePopulation(z, t), null, `${z}@${t}`);
  const draftAndLive = (drafts) => Object.keys(drafts).filter((z) => Object.hasOwn(Z.HOLOZONE_ZONE_TIERS, z) || Object.hasOwn(P.HOLOZONE_POPULATION_TABLE, z));
  assert.deepEqual(draftAndLive(D.HOLOZONE_POPULATION_DRAFTS), []);
  assert.deepEqual(draftAndLive({ tide_hollow: { 1: liveRow('tide_hollow', 1) } }), ['tide_hollow']);
  // A tier entry without its table row (a half promotion) shows as uncovered; the live coverage is complete.
  assert.deepEqual(P.holoZonePopulationCoverage().filter((c) => !c.covered), []);
  const coverageOf = (tiers, table) => Object.entries(tiers).map(([zoneId, tier]) => ({ zoneId, tier, covered: Object.hasOwn(table, zoneId) && Object.hasOwn(table[zoneId], tier) }));
  const { sky_reach: _sky, ...withoutSky } = P.HOLOZONE_POPULATION_TABLE;
  assert.deepEqual(coverageOf(Z.HOLOZONE_ZONE_TIERS, withoutSky).at(-1), { zoneId: 'sky_reach', tier: 2, covered: false });
});

test('shape: the promoted rows pass validHoloZonePopulationRow with only the four Unity beast ids and no boss; known-bad: beastId "Bad Id" and count 0 fail the rule, an invented id fails the id check', () => {
  for (const [zoneId, tier] of PROMOTED) {
    const row = liveRow(zoneId, tier);
    assert.ok(P.validHoloZonePopulationRow(row), `${zoneId}@${tier}`);
    for (const b of row.beasts) assert.ok(UNITY_BEAST_IDS.includes(b.beastId), `${zoneId}: ${b.beastId}`);
    assert.equal(row.boss, null, `${zoneId}: no boss is named yet`);
  }
  const row = liveRow('tide_hollow', 1);
  assert.equal(P.validHoloZonePopulationRow(mutated(row, (r) => { r.beasts[0].beastId = 'Bad Id'; })), false);
  assert.equal(P.validHoloZonePopulationRow(mutated(row, (r) => { r.beasts[0].count = 0; })), false);
  // Well-formed but invented: the shape rule accepts it, the Unity id check does not.
  for (const id of ['kraken', 'root_nexus']) {
    const invented = mutated(row, (r) => { r.beasts[0].beastId = id; });
    assert.ok(P.validHoloZonePopulationRow(invented), id);
    assert.equal(invented.beasts.every((b) => UNITY_BEAST_IDS.includes(b.beastId)), false, id);
  }
});

test('ceiling: spawnCount + the timed returns == MAX_PERFORMANCE_EVENTS (25) for both promoted zones (5 + 20), the Neon Forest rule (3 + 22); known-bad: maxRespawns 15 (26) and 13 (24) fail', () => {
  assert.equal(B.MAX_PERFORMANCE_EVENTS, 25);
  assert.ok(ceilingHolds(P.holoZonePopulation('neonforest', 0)), 'the Neon Forest rule');
  for (const [zoneId, tier] of PROMOTED) {
    const p = P.holoZonePopulation(zoneId, tier);
    assert.ok(ceilingHolds(p), `${zoneId}@${tier}`);
    assert.deepEqual([p.spawnCount, timerReturns(p), p.maxKillsCredited], [5, 20, B.MAX_PERFORMANCE_EVENTS], zoneId);
  }
  for (const n of [15, 13]) {
    const bad = P.populationFromRow('tide_hollow', 1, mutated(liveRow('tide_hollow', 1), (r) => { r.beasts[0].respawn.maxRespawns = n; }));
    assert.equal(ceilingHolds(bad), false, `maxRespawns ${n}`);
  }
});

test('JSON mirror (provenance) <-> live: every Documentation/DRAFTS row equals the live population for its zone and tier, still marked an untuned producer default; known-bad: each in-memory edit of the JSON is caught', () => {
  const doc = JSON.parse(readFileSync(DRAFT_JSON, 'utf8'));
  const mismatches = (d) => {
    const out = [];
    const jsonKeys = d.rows.map((r) => `${r.zoneId}@${r.tier}`).sort();
    const promotedKeys = PROMOTED.map(([zoneId, tier]) => `${zoneId}@${tier}`).sort();
    if (!isDeepStrictEqual(jsonKeys, promotedKeys)) out.push(`zone@tier: json [${jsonKeys}] vs promoted [${promotedKeys}]`);
    for (const r of d.rows) {
      const fromJson = { zoneId: r.zoneId, tier: r.tier, beasts: r.beasts, boss: r.boss, spawnCount: r.spawnCount, maxKillsCredited: r.maxKillsCredited };
      if (!isDeepStrictEqual(fromJson, P.holoZonePopulation(r.zoneId, r.tier))) out.push(`${r.zoneId}@${r.tier}`);
    }
    return out;
  };
  assert.deepEqual(mismatches(doc), []);
  // Pak has not tuned the numbers: the record still says producer default, not approved.
  for (const r of doc.rows) assert.deepEqual([r.state, r.approved], ['PRODUCER_DEFAULT', false], r.zoneId);
  const edits = {
    'returns 14 -> 15': (d) => { d.rows[0].beasts[0].respawn.maxRespawns = 15; },
    'spawnCount 5 -> 6': (d) => { d.rows[0].spawnCount = 6; },
    'maxKillsCredited 25 -> 24': (d) => { d.rows[0].maxKillsCredited = 24; },
    'a boss invented': (d) => { d.rows[0].boss = { bossId: 'root_nexus', count: 1, respawn: { kind: 'none' } }; },
    'tier 2 -> 1': (d) => { d.rows[1].tier = 1; },
    'wyrm -> scrapling': (d) => { d.rows[1].beasts[1].beastId = 'scrapling'; },
    'delay 15 -> 16': (d) => { d.rows[1].beasts[1].respawn.delaySeconds = 16; },
    'a row dropped': (d) => { d.rows.pop(); },
  };
  for (const [name, edit] of Object.entries(edits)) assert.notDeepEqual(mismatches(mutated(doc, edit)), [], name);
});

test('no runtime import: no file under functions/src but the drafts module itself imports it (the TypeScript import scanner); known-bad: the import line in any form is caught by the same scan', () => {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const sources = walk(SRC).filter((f) => /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(f));
  const specifiers = (text) => ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName);
  const importsDrafts = (text) => specifiers(text).some((s) => /(^|\/)holoZonePopulationDrafts(\.[cm]?[jt]s)?$/.test(s));
  assert.ok(sources.includes(DRAFTS_MODULE));
  assert.ok(sources.length >= 60, `scanned ${sources.length} files`);
  assert.deepEqual(sources.filter((f) => f !== DRAFTS_MODULE && importsDrafts(readFileSync(f, 'utf8'))).map((f) => path.relative(SRC, f)), []);
  // Positive control: the scanner sees real imports (the wire and the drafts both import the live population module).
  const wire = readFileSync(path.join(SRC, 'lib', 'holoZoneWire.ts'), 'utf8');
  assert.ok(specifiers(wire).includes('./holoZonePopulation'));
  assert.ok(specifiers(readFileSync(DRAFTS_MODULE, 'utf8')).includes('./holoZonePopulation'));
  // Known-bad: the import line, in every form, added to a runtime file's text is caught ...
  for (const line of [
    'import { HOLOZONE_POPULATION_DRAFTS } from "./holoZonePopulationDrafts";',
    "import type { HoloZonePopulationRow } from '../lib/holoZonePopulationDrafts';",
    'export { draftZonePopulation } from "./holoZonePopulationDrafts";',
    'import "./holoZonePopulationDrafts.js";',
    'const D = require("./holoZonePopulationDrafts");',
    'const load = () => import("./holoZonePopulationDrafts");',
  ]) assert.ok(importsDrafts(`${wire}\n${line}\n`), line);
  // ... while a comment or a plain string naming it is not an import.
  assert.equal(importsDrafts(`${wire}\n// lib/holoZonePopulationDrafts.ts is tests-only\nconst note = "holoZonePopulationDrafts";\n`), false);
});
