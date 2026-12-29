// A duel-rules-10 fight that was issued before the rules moved the rival round the player (side step 550, his own circling, last rank's drive
// 1450) and ends after the deploy: the verifier plays it by the numbers of its own stored issue, so an honest result still counts.
// fixtures/stored-fights/duel-rules-10-before-move.json holds fights which the server before that change issued, played and pinned; never
// write it again from a newer server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as H from './lib/live-hosts.mjs';
import { pinFlags } from './lib/flag-env.mjs';
import { clone, F, recordFightLog, verifyFightReplay } from './lib/fight-replay-helpers.mjs';

pinFlags({ HOLOCITY_RULES_10: '1', HOLOCITY_RIVAL_SCALING: undefined, HOLOCITY_REWARDS_79: undefined, HOLOCITY_BATTLE_IQ: undefined, HOLOCITY_READINESS_START: undefined });
const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const BEFORE = read('./fixtures/stored-fights/duel-rules-10-before-move.json').fights, NOW = read('./fixtures/duel-rules-10/goldens.json').fights;
const rehash = (issue) => { const d = F.rulesDocFromJson(issue.rules); issue.rulesHash = F.rulesHash(d.rules, d.chase, d.attrs, d.tempo); return issue; };
/** The same issue as the server before the change wrote it. */
function before(issue) {
  const old = clone(issue), own = F.issuedProfile(F.brainProfile(old.cpu.roster[0].profile));
  old.rules.pace.strafeFloorPm = 550; old.cpu.profile.circleBiasPm = own.circleBiasPm;
  if (old.cpu.rank.rank === 'legendary') old.cpu.profile.aggressionPmPerSec = Math.min(1000, Math.floor((own.aggressionPmPerSec * 1450) / 1000));
  return rehash(old);
}
const mismatch = (e) => e.code === 'replay_mismatch' && e.detail.reason !== 'identity';

for (const f of BEFORE) test(`issued before the change, verified after it: ${f.name}`, () => {
  assert.equal(f.issue.rules.pace.strafeFloorPm, 550);
  const { receipt, lessonBits } = verifyFightReplay(f.issue, f.log, { battleId: `rb_${f.name}` });
  assert.deepEqual({ rulesHash: receipt.rulesHash, endTick: receipt.endTick, winner: receipt.winner, reason: receipt.reason, finalHash: receipt.checkpoints.finalHash, lessonBits }, f.expect);
});

test('each number counts: the same log against an issue with one of today\'s numbers in it is refused', () => {
  for (const f of BEFORE) {
    const now = NOW.find((x) => x.name === f.name).issue, side = clone(f.issue), round = clone(f.issue);
    side.rules.pace.strafeFloorPm = now.rules.pace.strafeFloorPm; rehash(side); round.cpu.profile.circleBiasPm = now.cpu.profile.circleBiasPm;
    assert.throws(() => verifyFightReplay(side, { ...f.log, rulesHash: side.rulesHash }, { battleId: 'x' }), mismatch, `${f.name}: side step`);
    assert.throws(() => verifyFightReplay(round, f.log, { battleId: 'x' }), mismatch, `${f.name}: circling`);
  }
  const last = BEFORE.find((f) => f.name === 'legendary'), drive = clone(last.issue); drive.cpu.profile.aggressionPmPerSec = NOW.find((f) => f.name === 'legendary').issue.cpu.profile.aggressionPmPerSec;
  assert.notEqual(drive.cpu.profile.aggressionPmPerSec, last.issue.cpu.profile.aggressionPmPerSec);
  assert.throws(() => verifyFightReplay(drive, last.log, { battleId: 'x' }), mismatch, 'the last rank\'s drive');
});

test('before() writes what that server wrote, byte for byte', () => {
  for (const f of BEFORE) assert.equal(JSON.stringify(before(NOW.find((x) => x.name === f.name).issue)), JSON.stringify(f.issue), f.name);
});

/** A phone in mid-duel during the deploy: the stored fight and the phone hold the old issue, the settle comes to this server. */
const OPEN = { ...H.HOSTS, 'rival, the calm first duel': () => H.HOSTS.rival('duel-rules-10-calm', { onboarding: { step: 3, skipped: false, stepAt: null } }) };
for (const [name, open] of Object.entries(OPEN)) test(`${name}: a duel open during the deploy settles as the win it was`, async () => {
  const w = await open('duel-rules-10'), old = before(w.duel), swap = (d) => { assert.equal(d.duel.rulesHash, w.duel.rulesHash); d.duel = clone(old); };
  assert.equal(H.id(old), 'duel-rules-10'); assert.notEqual(old.rulesHash, w.duel.rulesHash); assert.equal(w.duel.cpu.calm, name.includes('calm') ? 1 : undefined);
  const path = { rival: `rivalBattles/${w.uid}/battles/${w.id}`, arena: `arenaMatches/${w.uid}/matches/${w.id}`, court: `holoZoneRuns/${w.uid}`, wild: `wildDuels/${w.uid}/duels/${w.id}` }[name.split(',')[0]];
  const doc = clone(w.db.read(path)); swap(name === 'court' ? doc.runs.find((r) => r.runId === w.id) : doc); w.db.put(path, doc);
  const log = recordFightLog(old, { read: (t) => ({ ...F.idleInput(), moveX: 127, press: t % 8 === 0 ? F.Press.Light : F.Press.None }) }).wire;
  assert.equal(w.won(await w.settle(log, w.from + 120_000)), true);
});
