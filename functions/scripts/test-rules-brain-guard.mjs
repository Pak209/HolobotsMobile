// rules-brain-guard-1 (early-progression-1 item 6, Pak 2026-11-12): we learned that changing the CPU brain under an unchanged rules
// id makes older phones fail live-duel verification (the phone predicts the CPU locally with ITS brain; the host replays with its
// own; the rulesHash only covers the rules NUMBERS, not the brain code). This pins a behaviour fingerprint of the fight core + CPU
// brain to each shipped rules version. If the fingerprint moves while the rules id stays 'duel-rules-8', the test fails.
//
// Fingerprint: CPU-vs-CPU fights (every Holobot profile row, the Guild Court beast and the issued Arena CPU, across all six ranks)
// on two FROZEN real live duel-rules-8 rules documents (scripts/fixtures/brain-fingerprint-rules8-input.json); each fight's final
// state hash (which covers both sides' RNG draw counts), end tick and winner are joined and SHA-256'd. Inputs are frozen, so tuning a
// rules default or a profile table row (both travel in the issue) does not move it; changing core / brain code does.
// The phone pins the SAME value (mobile src/lite/features/ringduel/__tests__/rulesBrainGuard.test.ts, verbatim fixture copy).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { F } from './lib/fight-replay-helpers.mjs';

/** rules id -> pinned brain fingerprint. A NEW brain behaviour ships under a NEW rules id with its own row; never re-pin a row. */
export const BRAIN_FINGERPRINTS = Object.freeze({
  'duel-rules-8': '6869d71508267a56d1a4fa29d67122b9974af358def70969ee80f8a4ea5b7b33',
  'duel-rules-9': '0bdfa35c5c46a3b76187a0ca2507aaa2c6f3fb26ec3f9f8fad284ea4157a1768',
  'duel-rules-10': 'e6d4b64fda0b6831dc86c5340d3ba9e05b299e9d5434c53869d3c13927969453',
});

const fixture = JSON.parse(readFileSync(new URL('./fixtures/brain-fingerprint-rules8-input.json', import.meta.url), 'utf8'));
// duel-rules-9 (S5, 2026-11-17): two frozen real live duel-rules-9 documents (scripts/write-brain-fingerprint-rules9-fixture.mjs: an
// Arena-style ACE with its Signature Special vs HARE, and the Guild Court beast), played by the rules-9 CPU brain on BOTH sides
// (cpuBrainFor(true) = PaceCoreBrain, the brain the host replays a rules-9 fight with). The phone pins the same value.
const fixture9 = JSON.parse(readFileSync(new URL('./fixtures/brain-fingerprint-rules9-input.json', import.meta.url), 'utf8'));
// duel-rules-10: the same shape (scripts/write-rules10-fixtures.mjs) with the CPU's rates by rank, which are issued data; the rules-10 CPU
// (KoCoreBrain) plays both sides, the first rank with the teaching beat on.
const fixture10 = JSON.parse(readFileSync(new URL('./fixtures/duel-rules-10/brain-input.json', import.meta.url), 'utf8'));

/** `newBrain`: the CPU brain both sides run (for a rank; default the rules-8 FightCoreBrain, as the rules-8 row was pinned). */
export function brainFingerprint(fx, sim, newBrain = () => new sim.FightCoreBrain()) {
  const docs = { arena: sim.rulesDocFromJson(fx.rulesDocs.arena), court: sim.rulesDocFromJson(fx.rulesDocs.court) };
  const ids = Object.keys(fx.profiles).filter(id => id !== 'arena_cpu');
  const cases = [];
  for (let k = 0; k < ids.length; k++) cases.push({ doc: k % 2 ? 'court' : 'arena', p0: ids[k], p1: ids[(k + 3) % ids.length], r0: sim.RANKS[k % 6], r1: sim.RANKS[(k + 2) % 6] });
  for (let k = 0; k < 6; k++) cases.push({ doc: 'arena', p0: 'ace', p1: 'arena_cpu', r0: sim.RANKS[(k + 3) % 6], r1: sim.RANKS[k] });
  const rows = cases.map((c, k) => {
    const d = docs[c.doc];
    const res = sim.runFight(d.rules, k.toString(16).padStart(2, '0').repeat(32),
      { brain: newBrain(c.r0), profile: fx.profiles[c.p0], skill: sim.issuedSkill(c.r0) },
      { brain: newBrain(c.r1), profile: fx.profiles[c.p1], skill: sim.issuedSkill(c.r1) },
      { recordEvents: false, chase: d.chase, attrs: d.attrs, tempo: d.tempo });
    return `${c.doc}:${c.p0}/${c.r0}-${c.p1}/${c.r1}:${res.finalHash}:${res.endTick}:${res.winner}:${res.reason}`;
  });
  return { fingerprint: createHash('sha256').update(rows.join('|')).digest('hex'), rows };
}

test('the duel-rules-8 brain fingerprint is pinned (a brain / core change needs a NEW rules version)', () => {
  assert.equal(F.RULES_SCHEMA_8, 'duel-rules-8');
  assert.equal(fixture.rulesSchema, 'duel-rules-8');
  for (const doc of Object.values(fixture.rulesDocs)) assert.equal(doc.schemaVersion, 'duel-rules-8', 'the frozen fixture must stay a duel-rules-8 document');
  const { fingerprint, rows } = brainFingerprint(fixture, F);
  console.log(`# duel-rules-8 brain fingerprint ${fingerprint} (${rows.length} CPU-vs-CPU fights)`);
  assert.equal(fingerprint, BRAIN_FINGERPRINTS['duel-rules-8'],
    `The fight core / CPU brain behaviour changed under the unchanged rules id 'duel-rules-8' (fingerprint ${fingerprint}, pinned ` +
    `${BRAIN_FINGERPRINTS['duel-rules-8']}). Phones already shipped with the duel-rules-8 brain will fail live-duel verification ` +
    `(replay_mismatch cpu_stream). Ship the new behaviour under a NEW rules version (duel-rules-9: new RULES_SCHEMA constant, issue it only ` +
    `on the new fightRules ask) and pin a new row for it here and in the phone's rulesBrainGuard.test.ts. Do NOT re-pin duel-rules-8.`);
});

test('the duel-rules-9 brain fingerprint is pinned (pace + jump + phase + Signature core, the rules-9 CPU brain)', () => {
  assert.equal(F.RULES_SCHEMA_9, 'duel-rules-9');
  assert.equal(fixture9.rulesSchema, 'duel-rules-9');
  for (const doc of Object.values(fixture9.rulesDocs)) assert.equal(doc.schemaVersion, 'duel-rules-9', 'the frozen fixture must stay a duel-rules-9 document');
  const { fingerprint, rows } = brainFingerprint(fixture9, F, () => F.cpuBrainFor(true));
  console.log(`# duel-rules-9 brain fingerprint ${fingerprint} (${rows.length} CPU-vs-CPU fights)`);
  assert.equal(fingerprint, BRAIN_FINGERPRINTS['duel-rules-9'],
    `The fight core / rules-9 CPU brain behaviour changed under the unchanged rules id 'duel-rules-9' (fingerprint ${fingerprint}, pinned ` +
    `${BRAIN_FINGERPRINTS['duel-rules-9']}). Ship it under a NEW rules version (duel-rules-10) with its own row here and in the phone's ` +
    `rulesBrainGuard.test.ts. Do NOT re-pin duel-rules-9.`);
});

test('the duel-rules-10 brain fingerprint is pinned (ko core, the rules-10 CPU layer, the teaching beat)', () => {
  assert.equal(F.RULES_SCHEMA_10, 'duel-rules-10');
  assert.equal(fixture10.rulesSchema, 'duel-rules-10');
  for (const doc of Object.values(fixture10.rulesDocs)) assert.equal(doc.schemaVersion, 'duel-rules-10', 'the frozen fixture must stay a duel-rules-10 document');
  const { fingerprint, rows } = brainFingerprint(fixture10, F, (rank) => new F.KoCoreBrain(F.koCpuFromIssue(fixture10.cpu[rank])));
  console.log(`# duel-rules-10 brain fingerprint ${fingerprint} (${rows.length} CPU-vs-CPU fights)`);
  assert.equal(fingerprint, BRAIN_FINGERPRINTS['duel-rules-10'],
    `The fight core / rules-10 CPU behaviour changed under the unchanged rules id 'duel-rules-10' (fingerprint ${fingerprint}, pinned ` +
    `${BRAIN_FINGERPRINTS['duel-rules-10']}). Once an app that plays it is out, ship the change under a NEW rules version with its own row.`);
});

test('every rules version the hosts issue has a pinned brain fingerprint', () => {
  const versions = Object.entries(F).filter(([k, v]) => /^RULES_SCHEMA_\d+$/.test(k) && typeof v === 'string').map(([, v]) => v);
  const newest = versions.sort((a, b) => Number(a.split('-').pop()) - Number(b.split('-').pop())).pop();
  assert.ok(Object.hasOwn(BRAIN_FINGERPRINTS, newest),
    `The newest rules version '${newest}' has no pinned brain fingerprint. Add a frozen fixture and a BRAIN_FINGERPRINTS row for it ` +
    `(here and in the phone's rulesBrainGuard.test.ts) so a later brain change under '${newest}' is caught.`);
});

test('the guard sees a small brain change (one extra RNG draw in one fight)', () => {
  const pinned = brainFingerprint(fixture, F).fingerprint;
  const decide = F.FightCoreBrain.prototype.decide;
  try {
    let n = 0;
    F.FightCoreBrain.prototype.decide = function (view, rng) { if (++n === 500) rng.next(); return decide.call(this, view, rng); };
    assert.notEqual(brainFingerprint(fixture, F).fingerprint, pinned);
  } finally { F.FightCoreBrain.prototype.decide = decide; }
  assert.equal(brainFingerprint(fixture, F).fingerprint, pinned);
});
