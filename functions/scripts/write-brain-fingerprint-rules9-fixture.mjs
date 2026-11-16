// rules-9 brain guard (S5, 2026-11-17): writes scripts/fixtures/brain-fingerprint-rules9-input.json, the FROZEN input of the
// duel-rules-9 brain fingerprint (scripts/test-rules-brain-guard.mjs; the phone pins the same value from a verbatim copy). Same shape
// as the rules-8 fixture: two real live duel-rules-9 issues supply the rules documents (an Arena-style ACE with its Signature Special
// vs HARE, so the sig block is covered, and the Guild Court beast without one); the CPU rows are the issued profiles at fixture time.
// Run once: node scripts/write-brain-fingerprint-rules9-fixture.mjs (after npm run build). Never re-run to "fix" a failing guard.
import { writeFileSync } from 'node:fs';
import { F, buildFightReplayIssue } from './lib/fight-replay-helpers.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { courtLiveIssue } = require('../lib/lib/holoZoneCourtLive.js');
const { buildPlayerCombatants } = require('../lib/lib/rivalLadder.js');
const { withSignatureMove } = require('../lib/rival/fightReplayIssue.js');
const { signatureMoveForBot } = require('../lib/lib/signatureMoves.js');

const seed = 'b9'.repeat(32);
const ace = buildPlayerCombatants({ holobots: [{ name: 'ACE', level: 6 }] }, ['ace'])[0];
const arena = buildFightReplayIssue({ battleId: 'am_' + '9'.repeat(32), seed, tier: 2, mentor: false,
  player: [withSignatureMove({ ...ace, currentHealth: ace.maxHealth }, signatureMoveForBot('ace'))], opponent: [{ holobotId: 'hare', level: 6, maxHealth: 190, attack: 50, defense: 50, speed: 40, statSource: 'progression' }],
  chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true, paceRules: true });
const court = courtLiveIssue({ fighter: { ...ace, currentHealth: ace.maxHealth }, gear: { attack: 0, defense: 0, health: 0, speed: 0, special: 0 }, zoneId: 'guild_court', tier: 0, runId: 'run_fp9', seed,
  chase: true, attrs: true, tempo: true, guardHold: true, staminaWind: true, paceRules: true });
for (const i of [arena, court]) if (!i || !String(i.rulesId).startsWith('duel-rules-9:')) throw Error('not a duel-rules-9 issue');
if (!arena.rules.sig || court.rules.sig) throw Error('expected the sig block on the arena doc only');
const ids = ['ace', 'wolf', 'gama', 'kuma', 'hare', 'ken', 'shadow', 'tora', 'kurai', 'era', 'tsuin', 'wake', 'jusan'];
const fixture = {
  schemaVersion: 'brain-fingerprint-input-1', rulesSchema: 'duel-rules-9',
  rulesDocs: { arena: arena.rules, court: court.rules },
  profiles: Object.fromEntries([...ids.map(id => [id, F.issuedProfile(F.brainProfile(id))]), ['beast_bruiser', court.cpu.profile], ['arena_cpu', arena.cpu.profile]]),
};
writeFileSync(new URL('./fixtures/brain-fingerprint-rules9-input.json', import.meta.url), JSON.stringify(fixture, null, 1) + '\n');
console.log('wrote fixture', Object.keys(fixture.profiles).length, 'profiles');
