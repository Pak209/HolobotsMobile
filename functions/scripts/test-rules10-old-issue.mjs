// A duel-rules-10 fight that was issued before the rules moved the rival round the player (side step 550, his own circling, last rank's drive
// 1450) and ends after the deploy: the verifier plays it by the numbers of its own stored issue, so an honest result still counts.
// fixtures/stored-fights/duel-rules-10-before-move.json holds fights which the server before that change issued, played and pinned; never
// write it again from a newer server. duel-rules-10-open-before-move.json: a duel left open in each host by that same server, with every
// document it stored; the same holds for it. When the numbers of duel-rules-10 change again, nothing here changes: no test compares an old
// issue with the goldens, which are today's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as H from './lib/live-hosts.mjs';
import { pinFlags } from './lib/flag-env.mjs';
import { fakeDb } from './lib/fake-firestore.mjs';
import { clone, F, recordFightLog, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
const require = createRequire(import.meta.url);
const { transactArenaMatch } = require('../lib/arena/arenaMatchStore.js'), { transactWildDuel } = require('../lib/city/wildDuelHost.js'), { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js');
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js'), { transactCupLive } = require('../lib/story/cupLiveStore.js');

pinFlags({ HOLOCITY_RULES_10: '1', HOLOCITY_RIVAL_SCALING: undefined, HOLOCITY_REWARDS_79: undefined, HOLOCITY_BATTLE_IQ: undefined, HOLOCITY_READINESS_START: undefined, HOLOCITY_CUP_LIVE: undefined, HOLOCITY_FIGHT_REPLAY: undefined });
const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const BEFORE = read('./fixtures/stored-fights/duel-rules-10-before-move.json').fights, STORED = read('./fixtures/stored-fights/duel-rules-10-open-before-move.json').duels;
/** What the change (7277db5) moved the three numbers to; the drive is the one of the last-rank fight. Written down here, not read from today's rules. */
const MOVED = { strafeFloorPm: 800, circleBiasPm: 1000, lastRankAggression: 580 };
/** The issue of an open duel, out of the document its host keeps it in. */
const issueOf = (d) => d.docs.map(([, x]) => x.duel ?? x.runs?.find((run) => run.runId === d.id)?.duel).find(Boolean);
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

test('each number counts: the same log against an issue with one of the moved numbers in it is refused', () => {
  for (const f of BEFORE) {
    const side = clone(f.issue), round = clone(f.issue);
    side.rules.pace.strafeFloorPm = MOVED.strafeFloorPm; rehash(side); round.cpu.profile.circleBiasPm = MOVED.circleBiasPm;
    assert.throws(() => verifyFightReplay(side, { ...f.log, rulesHash: side.rulesHash }, { battleId: 'x' }), mismatch, `${f.name}: side step`);
    assert.throws(() => verifyFightReplay(round, f.log, { battleId: 'x' }), mismatch, `${f.name}: circling`);
  }
  const last = BEFORE.find((f) => f.name === 'legendary'), drive = clone(last.issue); drive.cpu.profile.aggressionPmPerSec = MOVED.lastRankAggression;
  assert.notEqual(drive.cpu.profile.aggressionPmPerSec, last.issue.cpu.profile.aggressionPmPerSec);
  assert.throws(() => verifyFightReplay(drive, last.log, { battleId: 'x' }), mismatch, 'the last rank\'s drive');
});

test('before() writes what that server wrote, byte for byte', () => {
  for (const { name, issue } of [...BEFORE, ...STORED.map((d) => ({ name: `open duel, ${d.name}`, issue: issueOf(d) }))]) {
    // the same issue with the three numbers moved, as the server after the change wrote it
    const moved = clone(issue); moved.rules.pace.strafeFloorPm = MOVED.strafeFloorPm; moved.cpu.profile.circleBiasPm = MOVED.circleBiasPm;
    if (moved.cpu.rank.rank === 'legendary') moved.cpu.profile.aggressionPmPerSec = MOVED.lastRankAggression;
    assert.notEqual(rehash(moved).rulesHash, issue.rulesHash, name); assert.equal(JSON.stringify(before(moved)), JSON.stringify(issue), name);
  }
});

/** A phone in mid-duel during the deploy: the stored fight and the phone hold the old issue, the settle comes to this server. */
const OPEN = { ...H.HOSTS, 'rival, the calm first duel': () => H.HOSTS.rival('duel-rules-10-calm', { onboarding: { step: 3, skipped: false, stepAt: null } }) };
for (const [name, open] of Object.entries(OPEN)) test(`${name}: a duel open during the deploy settles as the win it was`, async () => {
  const w = await open('duel-rules-10'), old = before(w.duel), swap = (d) => { assert.equal(d.duel.rulesHash, w.duel.rulesHash); d.duel = clone(old); };
  assert.equal(H.id(old), 'duel-rules-10'); assert.equal(old.rules.pace.strafeFloorPm, 550); assert.equal(w.duel.cpu.calm, name.includes('calm') ? 1 : undefined);
  const path = { rival: `rivalBattles/${w.uid}/battles/${w.id}`, arena: `arenaMatches/${w.uid}/matches/${w.id}`, court: `holoZoneRuns/${w.uid}`, wild: `wildDuels/${w.uid}/duels/${w.id}` }[name.split(',')[0]];
  const doc = clone(w.db.read(path)); swap(name === 'court' ? doc.runs.find((r) => r.runId === w.id) : doc); w.db.put(path, doc);
  const log = recordFightLog(old, { read: (t) => ({ ...F.idleInput(), moveX: 127, press: t % 8 === 0 ? F.Press.Light : F.Press.None }) }).wire;
  assert.equal(w.won(await w.settle(log, w.from + 120_000)), true);
});

/** The settle of each host on the documents of a stored duel. */
const SETTLE = {
  rival: (db, d, inputLog, t) => transactRivalBattle(db, d.uid, { schemaVersion: 'rival-battle-3', operation: 'settle', battleId: d.id, inputLog }, t, () => 0.4, { fightReplay: true, issueLegacy: false, allowLegacySettlement: false, ...H.FIGHT }),
  arena: (db, d, inputLog, t) => transactArenaMatch(db, d.uid, { schemaVersion: 'arena-match-1', operation: 'settle', matchId: d.id, inputLog }, t, { arenaFightReplay: true, ...H.FIGHT }),
  court: (db, d, inputLog, t) => transactHoloZoneRun(db, d.uid, { schemaVersion: 'holozone-run-2', operation: 'settle', runId: d.id, inputLog }, t, undefined, { courtFightReplay: true, ...H.FIGHT }),
  wild: (db, d, inputLog, t) => transactWildDuel(db, d.uid, { schemaVersion: 'wild-duel-1', operation: 'settle', battleId: d.id, inputLog }, t, { enabled: true, ...H.FIGHT }),
  cup: (db, d, inputLog, t) => cupCall(db, d, { operation: 'settle', battleId: d.id, inputLog }, t),
};
SETTLE.calm = SETTLE.rival;
const cupCall = (db, d, c, t) => transactCupLive(db, d.uid, { schemaVersion: 'cup-live-1', matchId: d.matchId, ...c }, t, { cupLive: true, fightReplay: true, fightChase: true, fightAttrs: true });
const WON = { rival: (r) => r.didWin, calm: (r) => r.didWin, arena: (r) => r.match.settlementReceipt.outcome === 'win', court: (r) => r.settlement.didWin, wild: (r) => r.winner === 'player', cup: (r, d) => r.cup.phase === 'ready' && r.cup.round === d.round + 1 };
const stored = (d) => { const db = fakeDb({ now: d.from }); for (const [path, data, createdAtMs] of d.docs) db.put(path, data, createdAtMs); return db; };

test('a stored open duel of every host', () => assert.deepEqual(STORED.map((d) => d.name), Object.keys(WON)));
for (const d of STORED) test(`${d.name}: a duel the server before the change stored, open, settles from its own documents`, async () => {
  const issue = issueOf(d), side = clone(issue), round = clone(issue); assert.equal(issue.rules.pace.strafeFloorPm, 550); assert.equal(issue.cpu.calm, d.name === 'calm' ? 1 : undefined);
  // controls. Circling: the rules hash does not cover the rival's profile, so only a fight that feels his old number can tell a host that took the new
  // one. Side step: an issue with the new one is refused by the rules hash in every state hash, also where nobody walks sideways
  side.rules.pace.strafeFloorPm = MOVED.strafeFloorPm; rehash(side); round.cpu.profile.circleBiasPm = MOVED.circleBiasPm; assert.notEqual(issue.cpu.profile.circleBiasPm, MOVED.circleBiasPm);
  assert.throws(() => verifyFightReplay(side, { ...d.log, rulesHash: side.rulesHash }, { battleId: 'x' }), mismatch, 'side step');
  const circling = () => verifyFightReplay(round, d.log, { battleId: 'x' });
  if (issue.cpu.calm) assert.equal(circling().receipt.checkpoints.finalHash, d.expect.finalHash, 'the calm partner never reads his profile'); else assert.throws(circling, mismatch, 'circling');
  const db = stored(d), r = await SETTLE[d.name](db, d, d.log, d.from + 120_000), got = r.fightReceipt;
  assert.equal(WON[d.name](r, d), true); assert.deepEqual({ rulesHash: got.rulesHash, endTick: got.endTick, winner: got.winner, finalHash: got.checkpoints.finalHash }, d.expect);
});

test('cup: the open bout is handed out again as it was stored, and after it the cup goes on with a bout of this server', async () => {
  const d = STORED.find((x) => x.name === 'cup'), db = stored(d), bout = (requestId, expectedRound, t) => cupCall(db, d, { operation: 'bout', requestId, expectedRound }, t);
  const again = await bout('req_bout_1', d.round, d.from + 5_000); assert.equal(again.battleId, d.id); assert.deepEqual(again.duel, issueOf(d));
  const { cup } = await SETTLE.cup(db, d, d.log, d.from + 120_000), next = await bout('req_bout_2', cup.round, d.from + 180_000);
  assert.notEqual(next.battleId, d.id); assert.equal(H.id(next.duel), 'duel-rules-10');
  const r = await SETTLE.cup(db, { ...d, id: next.battleId }, H.rushLog(next.duel), d.from + 300_000); assert.deepEqual([r.alreadyProcessed, r.fightReceipt.verified, r.fightReceipt.rulesHash], [false, true, next.duel.rulesHash]);
});
