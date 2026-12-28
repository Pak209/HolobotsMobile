// Writes the FROZEN duel-rules-10 fixtures (after npm run build). Run once; never re-run to "fix" a failing test: once an app that plays
// duel-rules-10 is out, a change of core or brain needs a new rules version.
//  - fixtures/duel-rules-10/brain-input.json: the input of the brain fingerprint (scripts/test-rules-brain-guard.mjs), the shape of the
//    rules-9 one plus the CPU rates by rank;
//  - fixtures/duel-rules-10/goldens.json: `vectors` = the rules hash and the state hash at every 30th tick for each vector; `fights` =
//    whole server issues with a player log against the rules-10 CPU, what the replay of it says, and what the issue was built from.
// Another implementation is right when it hashes the documents to the same rules hash, replays every log to the same hashes and makes
// the CPU's choices recorded in the log's side 1.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildFightReplayIssue, F, recordFightLog, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
import { koPlayer, readVector, replayVector, vectorNames } from './lib/rules10-vectors.mjs';
const require = createRequire(import.meta.url);
const { getHolobotBattleStats } = require('../lib/lib/progression.js');
const { courtLiveIssue } = require('../lib/lib/holoZoneCourtLive.js');
const { buildPlayerCombatants } = require('../lib/lib/rivalLadder.js');
const { RULES10_CPU_RATES } = require('../lib/lib/rules10Issue.js');
const { signatureMoveForBot } = require('../lib/lib/signatureMoves.js');
const { withSignatureMove } = require('../lib/rival/fightReplayIssue.js');

const DIR = new URL('./fixtures/duel-rules-10/', import.meta.url);
const ASK = { chase: true, attrs: true, tempo: true, live: true, guardHold: true, staminaWind: true, paceRules: true, knockout: true };
const bot = (holobotId, level = 12, extra = {}) => {
  const s = getHolobotBattleStats(holobotId.toUpperCase(), level, { attack: 40, defense: 30, health: 30, speed: 20 });
  return { holobotId, level, maxHealth: s.maxHP, currentHealth: s.maxHP, attack: s.attack, defense: s.defense, speed: s.speed, intelligence: s.intelligence, statSource: 'progression', ...extra };
};
const fight = (name, rank, input) => {
  const { signatures = [], ...rest } = input, seed = name.length.toString(16).padStart(2, '0').repeat(31) + rest.tier.toString(16).padStart(2, '0');
  const built = { battleId: `rb_${name}`, seed, mentor: false, ...ASK, ...rest };
  const issue = buildFightReplayIssue({ ...built, player: built.player.map((c) => (signatures.includes(c.holobotId) ? withSignatureMove(c, signatureMoveForBot(c.holobotId)) : c)) });
  const { wire } = recordFightLog(issue, koPlayer(issue, built.player[0].holobotId, rank));
  const { receipt, lessonBits } = verifyFightReplay(issue, wire, { battleId: built.battleId });
  return { name, input: { ...built, signatures }, issue, log: wire,
    expect: { rulesHash: receipt.rulesHash, endTick: receipt.endTick, winner: receipt.winner, reason: receipt.reason, finalHash: receipt.checkpoints.finalHash, lessonBits } };
};
const fights = [
  fight('rookie-lesson', 'Champion', { tier: 0, player: [bot('ace')], opponent: [bot('wolf')] }),
  fight('starter-guarded', 'Rookie', { tier: 2, lessonBits: 1, player: [bot('kuma')], opponent: [bot('hare')] }),
  fight('champion', 'Elite', { tier: 4, lessonBits: 7, player: [bot('hare')], opponent: [bot('shadow')] }),
  fight('rare-hurt', 'Elite', { tier: 5, lessonBits: 3, player: [bot('ken', 12, { currentHealth: 120 })], opponent: [bot('tora')] }),
  fight('elite-signature', 'Legendary', { tier: 7, lessonBits: 7, signatures: ['ace'], player: [bot('ace')], opponent: [bot('kuma')] }),
  fight('legendary', 'Legendary', { tier: 9, lessonBits: 7, player: [bot('shadow')], opponent: [bot('wake')] }),
  fight('squad', 'Legendary', { tier: 5, lessonBits: 5, player: [bot('ace'), bot('kuma')], opponent: [bot('wolf'), bot('era')] }),
];
const vectors = Object.fromEntries(vectorNames().map((file) => {
  const v = readVector(file), { result } = replayVector(v, { hashAt: (t) => (t + 1) % 30 === 0 });
  const hashes = [...result.tickHashes].filter(([t]) => (t + 1) % 30 === 0).map(([, h]) => h.slice(0, 16)).join('');
  return [v.name, { rulesHash: result.rulesHash, initialHash: result.initialHash, hashEvery: 30, hashes, finalHash: result.finalHash }];
}));
writeFileSync(new URL('goldens.json', DIR), JSON.stringify({ schemaVersion: 'duel-rules-10-goldens-1', vectors, fights }) + '\n');

const ace = { ...buildPlayerCombatants({ holobots: [{ name: 'ACE', level: 6 }] }, ['ace'])[0] };
const arena = buildFightReplayIssue({ battleId: 'am_' + '9'.repeat(32), seed: 'ba'.repeat(32), tier: 5, mentor: false, ...ASK,
  player: [withSignatureMove({ ...ace, currentHealth: ace.maxHealth }, signatureMoveForBot('ace'))], opponent: [bot('hare', 6)] });
const court = courtLiveIssue({ fighter: { ...ace, currentHealth: ace.maxHealth }, gear: { attack: 0, defense: 0, health: 0, speed: 0, special: 0 }, zoneId: 'guild_court', tier: 0, runId: 'run_fp10', seed: 'ba'.repeat(32), ...ASK });
for (const i of [arena, court]) if (!String(i?.rulesId).startsWith('duel-rules-10:')) throw Error('not a duel-rules-10 issue');
if (!arena.rules.sig || court.rules.sig) throw Error('expected the sig block on the arena document only');
writeFileSync(new URL('brain-input.json', DIR), JSON.stringify({
  schemaVersion: 'brain-fingerprint-input-1', rulesSchema: 'duel-rules-10', rulesDocs: { arena: arena.rules, court: court.rules },
  profiles: Object.fromEntries([...F.PROFILE_ROSTER_IDS.map((id) => [id, F.issuedProfile(F.brainProfile(id))]), ['beast_bruiser', court.cpu.profile], ['arena_cpu', arena.cpu.profile]]),
  cpu: Object.fromEntries(F.RANKS.map((r, i) => [r, { ko: RULES10_CPU_RATES[i], lesson: i === 0 ? 1 : 0 }])),
}, null, 1) + '\n');
console.log('wrote', fights.map((f) => [f.name, f.expect.endTick, f.expect.winner, f.expect.lessonBits].join(' ')).join('; '));
