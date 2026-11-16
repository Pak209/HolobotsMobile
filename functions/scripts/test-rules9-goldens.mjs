// duel-rules-9 goldens + server<->Lite parity (S5, Pak 2026-11-17). The server sim is the Lite frozen rules-9 sim copied byte for byte
// (src/sim/fight: rules.ts, core.ts, contracts.ts, inputLog.ts, brain.ts, paceBrain.ts, ...; Node deviations only in math.ts /
// inputLog.ts base64). fixtures/rules9-goldens-lite.json = the Lite rules9Goldens.test.ts fights exported from the frozen Lite tree:
// each practice issue (pace + phase + jump, with and without both Signature Specials) and the scripted player's duel-inputs-2 log,
// recorded by the Lite session against the Lite rules-9 CPU. The host must verify each log to the SAME rules hash, end tick, winner
// and final state hash the phone pins. fixtures/rules9-server-issue.json = the reverse direction: a server-issued rules-9 fight (rival
// host shape, ACE with Comet Cross) and its log recorded by the server; the Lite replay verified it to the pinned values (2026-11-17).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { F, combatant, recordFightLog, smartPlayer, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
const require = createRequire(import.meta.url);
const { readIssue } = require('../lib/sim/fight/replay.js');
const FI = require('../lib/rival/fightReplayIssue.js');
const S = require('../lib/lib/signatureMoves.js');

const lite = JSON.parse(readFileSync(new URL('./fixtures/rules9-goldens-lite.json', import.meta.url), 'utf8'));
/** The phone's PINNED table (mobile __tests__/rules9Goldens.test.ts, FROZEN 2026-11-17), copied verbatim. */
const PINNED = {
  'ace-kuma-legendary': { rulesHash: '0e0bda5278a658d04c0cfc8aaa537b76884de67c8cbd6bffebb45dc9eb1d20cc', endTick: 1361, winner: 1, finalHash: '9ade31c1e905577200b907d6dca725680cb24987f95024b48ae0d4fe14157e8a' },
  'kuma-hare-elite-sig': { rulesHash: '52dd1952b6875be53dd1d117acc0d4343e19e1b2d3745968c4521df798c0ccf9', endTick: 1056, winner: 1, finalHash: '08de097e63a88042ee882de50e9362d42e0ccf9208ecda361e1b60796b1ac334' },
  'wolf-era-champion': { rulesHash: '077405263f2b1bb378c991aca4ff1087c53ebf2dd0b61a616f5923d36a5d25fa', endTick: 2381, winner: 0, finalHash: '49e2a734819de0475cc943dfd0c22babac1692fd11779a8ed456674bae2925f4' },
  'shadow-ace-rookie-sig': { rulesHash: 'd3f28e43ca24d80531ae41b2b03c77cf328b3dcfc7e0c0d9c82ba8e0c926799f', endTick: 1090, winner: 0, finalHash: '28ad51a93f602cc5bcf11f2983380c13c6fc17e4ddce1bce558530ef396cf59d' },
};
const WIN = { player: 0, opponent: 1, draw: 2 };

test('the four Lite goldens are the pinned ones (fixture exported from the frozen Lite tree)', () => {
  assert.deepEqual(lite.fights.map(f => f.name), Object.keys(PINNED));
  for (const f of lite.fights) assert.deepEqual(f.expect, PINNED[f.name], f.name);
});

for (const name of Object.keys(PINNED)) {
  test(`golden ${name}: the server hashes the Lite rules-9 document to the pinned rules hash and verifies the Lite log to the pinned end`, () => {
    const f = lite.fights.find(x => x.name === name), p = PINNED[name];
    const doc = F.rulesDocFromJson(f.issue.rules);
    assert.equal(f.issue.rules.schemaVersion, 'duel-rules-9'); assert.equal(f.issue.rules.simVersion, 'duel-sim-8');
    for (const k of ['pace', 'phase', 'jump']) assert.ok(doc.tempo[k], `${k} block`);
    assert.equal(!!doc.tempo.sig, name.endsWith('-sig'), 'sig block');
    assert.equal(F.rulesHash(doc.rules, doc.chase, doc.attrs, doc.tempo), p.rulesHash, 'rules hash');
    // the server's serializer writes the Lite document back byte for byte
    assert.equal(JSON.stringify(F.rulesDocToJson6(doc.rules, doc.chase, doc.attrs, doc.tempo)), JSON.stringify(f.issue.rules));
    const v = verifyFightReplay(f.issue, f.log, { battleId: 'rb_practice' });
    assert.equal(v.receipt.rulesHash, p.rulesHash);
    assert.equal(v.receipt.endTick, p.endTick, 'end tick');
    assert.equal(WIN[v.receipt.winner], p.winner, 'winner');
    assert.equal(v.receipt.checkpoints.finalHash, p.finalHash, 'final state hash');
    // deterministic
    assert.deepEqual(verifyFightReplay(f.issue, f.log, { battleId: 'rb_practice' }).receipt, v.receipt);
  });
}

test('a tampered golden log is refused (the rules-9 core is what the host checks)', () => {
  const f = lite.fights[0];
  const log = F.parseInputLog(f.log);
  for (let t = 200; t < 260; t++) log.sides[0].ticks[t] = { ...log.sides[0].ticks[t], moveX: -127, moveZ: 0 };
  assert.throws(() => verifyFightReplay(f.issue, F.inputLogToWire(log), { battleId: 'rb_practice' }), e => e.code === 'replay_mismatch');
});

test('issue shape: a stored rules-9 issue must carry pace + phase + jump, and the rulesId names duel-rules-9 exactly when the document does', () => {
  const f = lite.fights[0];
  assert.ok(readIssue(f.issue));
  const rehash = (rulesDoc, rulesId = f.issue.rulesId) => {
    const d = F.rulesDocFromJson(rulesDoc);
    return { ...f.issue, rulesId, rules: rulesDoc, rulesHash: F.rulesHash(d.rules, d.chase, d.attrs, d.tempo) };
  };
  for (const k of ['phase', 'jump']) {
    const { [k]: _drop, ...rest } = f.issue.rules;
    assert.throws(() => readIssue(rehash(rest)), e => e.code === 'invalid_issue', `missing ${k}`);
  }
  assert.throws(() => readIssue({ ...f.issue, rulesId: 'duel-rules-8:rb_practice' }), e => e.code === 'invalid_issue', 'a rules-9 document under a rules-8 id');
  // a rules-8 document under a rules-9 id
  const eight = FI.buildFightReplayIssue({ battleId: 'rb_x', seed: '5a'.repeat(32), tier: 4, mentor: false, chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true,
    player: [{ ...combatant('ace'), speed: 60, intelligence: 50 }], opponent: [combatant('wolf', 450, 85, 40)] });
  assert.ok(readIssue(eight));
  assert.throws(() => readIssue({ ...eight, rulesId: 'duel-rules-9:rb_x' }), e => e.code === 'invalid_issue');
});

const server = JSON.parse(readFileSync(new URL('./fixtures/rules9-server-issue.json', import.meta.url), 'utf8'));

test('server -> Lite: the server-issued rules-9 fight (rival shape, ACE with Comet Cross) is rebuilt byte for byte and its log verifies to the values the Lite replay pinned', () => {
  const { signatureMoveId, ...p0 } = server.input.player[0];
  const issue = FI.buildFightReplayIssue({ ...server.input, player: [FI.withSignatureMove(p0, S.signatureMoveById(signatureMoveId))] });
  assert.equal(JSON.stringify(issue), JSON.stringify(server.issue), 'the issue builder still issues this exact rules-9 document');
  assert.match(issue.rulesId, /^duel-rules-9:/);
  const v = verifyFightReplay(issue, server.log, { battleId: server.input.battleId });
  assert.deepEqual({ rulesHash: v.receipt.rulesHash, endTick: v.receipt.endTick, winner: WIN[v.receipt.winner], finalHash: v.receipt.checkpoints.finalHash, inputsHash: v.receipt.inputsHash }, server.lite,
    'the Lite replay of the same issue + log (replayRingDuelLog, 2026-11-17)');
});

test('rules-9 issue + smart player log + host verification round trip (every Signature bot, Champion rank)', () => {
  for (const r of S.SIGNATURE_MOVES) {
    const issue = FI.buildFightReplayIssue({ battleId: 'rb_rt9', seed: '6b'.repeat(32), tier: 4, mentor: false, chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true, paceRules: true,
      player: [FI.withSignatureMove({ ...combatant(r.bot, 480, 90, 60), speed: 60, intelligence: 50, level: 10 }, r)], opponent: [combatant('wolf', 450, 85, 40)] });
    assert.ok(issue.rules.sig.moves[0] && issue.rules.sig.moves[1] === null, r.bot);
    const { wire, endTick } = recordFightLog(issue, smartPlayer(issue, r.bot, 'Champion'));
    const v = verifyFightReplay(issue, wire, { battleId: 'rb_rt9' });
    assert.equal(v.receipt.endTick, endTick, r.bot);
  }
});

test('server <-> Lite move block: the server table + signatureMoveBlock give exactly the Lite practice sig entries of the -sig goldens', () => {
  for (const f of lite.fights.filter(x => x.name.endsWith('-sig'))) {
    const doc = F.rulesDocFromJson(f.issue.rules);
    const bots = [f.issue.player.roster[0].holobotId, f.issue.cpu.roster[0].holobotId];
    const mine = doc.rules.fighters.map((d, i) => S.signatureMoveBlock(S.signatureMoveForBot(bots[i]), d, doc.rules));
    assert.deepEqual(f.issue.rules.sig.moves, mine, f.name);
  }
});
