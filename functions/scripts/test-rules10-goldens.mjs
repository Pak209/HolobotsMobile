// duel-rules-10 goldens (scripts/write-rules10-fixtures.mjs): the state hash of every vector at every 30th tick, and whole server issues
// with a player log. The issue is rebuilt byte for byte from its input, the document survives parse and write, the log verifies to the
// pinned end (which includes every choice of the CPU), and a changed log or issue is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildFightReplayIssue, clone, F, recordFightLog, verifyFightReplay } from './lib/fight-replay-helpers.mjs';
import { readVector, replayVector, vectorNames } from './lib/rules10-vectors.mjs';
const require = createRequire(import.meta.url);
const { readIssue } = require('../lib/sim/fight/replay.js');
const { signatureMoveForBot } = require('../lib/lib/signatureMoves.js');
const { withSignatureMove } = require('../lib/rival/fightReplayIssue.js');

const goldens = JSON.parse(readFileSync(new URL('./fixtures/duel-rules-10/goldens.json', import.meta.url), 'utf8'));
const build = ({ signatures, ...input }) => buildFightReplayIssue({ ...input, player: input.player.map((c) => (signatures.includes(c.holobotId) ? withSignatureMove(c, signatureMoveForBot(c.holobotId)) : c)) });
const refused = (code) => (e) => e.code === code;

for (const file of vectorNames()) test(`state hashes ${file}`, () => {
  const v = readVector(file), g = goldens.vectors[v.name], { result } = replayVector(v, { hashAt: (t) => (t + 1) % g.hashEvery === 0 });
  assert.equal(result.rulesHash, g.rulesHash);
  assert.equal(result.initialHash, g.initialHash);
  const hashes = g.hashes.match(/.{16}/g) ?? [];
  hashes.forEach((h, k) => assert.equal(result.tickHashes.get((k + 1) * g.hashEvery - 1).slice(0, 16), h, `tick ${(k + 1) * g.hashEvery - 1}`));
  assert.equal(result.finalHash, g.finalHash);
});

for (const f of goldens.fights) test(`golden fight ${f.name}`, () => {
  assert.equal(JSON.stringify(build(f.input)), JSON.stringify(f.issue), 'the host still builds this issue');
  const doc = F.rulesDocFromJson(f.issue.rules);
  assert.equal(F.rulesHash(doc.rules, doc.chase, doc.attrs, doc.tempo), f.expect.rulesHash);
  assert.equal(JSON.stringify(F.rulesDocToJson6(doc.rules, doc.chase, doc.attrs, doc.tempo)), JSON.stringify(f.issue.rules), 'parsed and written back');
  const { receipt, lessonBits } = verifyFightReplay(f.issue, f.log, { battleId: f.input.battleId });
  assert.deepEqual({ rulesHash: receipt.rulesHash, endTick: receipt.endTick, winner: receipt.winner, reason: receipt.reason, finalHash: receipt.checkpoints.finalHash, lessonBits }, f.expect);
});

const first = goldens.fights[0];
test('a changed log, and a log for other rules, are refused', () => {
  const log = F.parseInputLog(first.log);
  for (let t = 100; t < 160; t++) log.sides[0].ticks[t] = { ...log.sides[0].ticks[t], moveX: -127, moveZ: 0 };
  assert.throws(() => verifyFightReplay(first.issue, F.inputLogToWire(log), { battleId: 'x' }), refused('replay_mismatch'));
  assert.throws(() => verifyFightReplay(first.issue, { ...first.log, rulesId: first.log.rulesId.replace('-10:', '-9:') }, { battleId: 'x' }), refused('replay_mismatch'));
});

test('a stored issue must be whole: blocks, CPU rates, lesson, lesson bits, and an id that names its rules', () => {
  const bad = (name, change, rehash = false) => {
    const issue = clone(first.issue); change(issue);
    if (rehash) { const d = F.rulesDocFromJson(issue.rules); issue.rulesHash = F.rulesHash(d.rules, d.chase, d.attrs, d.tempo); }
    assert.throws(() => readIssue(issue), refused('invalid_issue'), name);
  };
  assert.ok(readIssue(first.issue));
  bad('no rates', (i) => { delete i.cpu.ko; });
  bad('a rate over 10000', (i) => { i.cpu.ko.finishBps = 10001; });
  bad('an extra rate', (i) => { i.cpu.ko.more = 1; });
  bad('no lesson', (i) => { delete i.cpu.lesson; });
  bad('no lesson bits', (i) => { delete i.lessonBits; });
  bad('lesson bits 8', (i) => { i.lessonBits = 8; });
  bad('a rules-9 id', (i) => { i.rulesId = i.rulesId.replace('-10:', '-9:'); });
  bad('a changed row', (i) => { i.rules.ko.rows[0].hpPm = 5000; });
  for (const k of ['phase', 'jump']) bad(`no ${k}`, (i) => { delete i.rules[k]; }, true);
  bad('a rules-9 document under a rules-10 id', (i) => { delete i.rules.ko; i.rules.schemaVersion = 'duel-rules-9'; i.rules.simVersion = 'duel-sim-8'; }, true);
});

test('the document is strict: every number, every row, integers in range, on top of the pace block', () => {
  const doc = first.issue.rules, bad = (change, code) => { const d = clone(doc); change(d); assert.throws(() => F.rulesDocFromJson(d), (e) => e instanceof RangeError && (!code || e.message === code), String(change)); };
  for (const k of F.KO_KEYS) bad((d) => { delete d.ko[k]; });
  bad((d) => { d.ko.more = 1; }); bad((d) => { d.ko.slipTicks = 1.5; }); bad((d) => { d.ko.slipTicks = -1; }, 'invalid_ko_slipTicks');
  bad((d) => { d.ko.rows.pop(); }, 'invalid_ko_rows'); bad((d) => { delete d.ko.rows[1].hpPm; }); bad((d) => { d.ko.rows[1].more = 0; });
  bad((d) => { d.ko.rows[0].takePm = 1001; }, 'invalid_ko_rows'); bad((d) => { d.ko.rows[0].hpPm = 0; }, 'invalid_ko_rows'); bad((d) => { d.ko.flashWinded = 2; }, 'invalid_ko_rules');
  bad((d) => { delete d.ko; }, 'missing_ko'); bad((d) => { d.simVersion = 'duel-sim-8'; }, 'invalid_version'); bad((d) => { delete d.pace; });
  bad((d) => { d.schemaVersion = 'duel-rules-9'; d.simVersion = 'duel-sim-8'; });
  const { rules, chase, attrs, tempo } = F.rulesDocFromJson(doc), { pace: _p, phase: _ph, jump: _j, ...noPace } = tempo;
  assert.throws(() => new F.FightCore(rules, '00'.repeat(32), chase, attrs, noPace), /invalid_ko_without_pace/);
});

test('integers stay exact at the edge: attack 100000 against one health', () => {
  const { rules, chase, attrs, tempo } = F.rulesDocFromJson(first.issue.rules);
  rules.fighters[0].attack = 100000; rules.fighters[1].maxHp = rules.fighters[1].hp = 1; rules.fighters[1].defense = 0;
  const issue = { ...clone(first.issue), rules: F.rulesDocToJson6(rules, chase, attrs, tempo), rulesHash: F.rulesHash(rules, chase, attrs, tempo) };
  const { wire } = recordFightLog(issue, { read: (t) => ({ ...F.idleInput(), moveX: 127, press: t % 8 === 0 ? F.Press.Light : F.Press.None }) });
  assert.equal(verifyFightReplay(issue, wire, { battleId: 'x' }).receipt.reason, 'ko');
});

test('a Holobot that comes in hurt loses no health on the way back when nobody touched it, and never gains any', () => {
  const g = goldens.fights.find((f) => f.name === 'rare-hurt'), issue = g.issue, { rules, chase, attrs, tempo } = F.rulesDocFromJson(issue.rules);
  assert.ok(tempo.ko.rows[0].hpPm > 1000 && rules.fighters[0].hp < rules.fighters[0].maxHp);
  const core = new F.FightCore(rules, issue.seed, chase, attrs, tempo), me = core.roster[0][0], came = rules.fighters[0].hp;
  assert.ok(Math.abs(F.townHp(me) - came) <= 1 && F.townHp(me) <= came, `${F.townHp(me)} of ${came}`);
  // the row's health in proportion: the share it came in with is the share it starts with, at every health and every issued row
  const plain = new F.FightCore(rules, issue.seed, chase, attrs, { ...tempo, ko: { ...tempo.ko, rows: tempo.ko.rows.map((r) => ({ ...r, hpPm: 1000 })) } }).roster[0][0];
  assert.equal(me.hp, Math.floor((plain.hp * tempo.ko.rows[0].hpPm) / 1000)); assert.equal(me.maxHp, Math.floor((plain.maxHp * tempo.ko.rows[0].hpPm) / 1000));
  for (const hpPm of [1000, 1100, 1150, 1200, 1350]) for (let hp = 0; hp <= rules.fighters[0].maxHp; hp++) {
    const r = F.cloneRules(rules); r.fighters[0].hp = hp; if (hp === 0) continue;
    const m = new F.FightCore(r, issue.seed, chase, attrs, { ...tempo, ko: { ...tempo.ko, rows: tempo.ko.rows.map((x) => ({ ...x, hpPm })) } }).roster[0][0], back = F.townHp(m);
    assert.ok(back <= hp && back >= Math.max(1, hp - 1), `${hpPm}: ${hp} comes back as ${back}`);
  }
  me.hp = Math.trunc(me.hp / 2);
  assert.ok(Math.abs(F.townHp(me) - came / 2) <= 1);
  me.hp = 0; assert.equal(F.townHp(me), 0);
});

test('the diff tool reads a duel-rules-10 state to the last byte and names the field that differs', () => {
  const f = goldens.fights.find((x) => x.name === 'elite-signature'), { rules, chase, attrs, tempo } = F.rulesDocFromJson(f.issue.rules);
  const at = (change) => { const c = new F.FightCore(rules, f.issue.seed, chase, attrs, tempo); change?.(c.F[1]); return c; };
  assert.ok(!('trailingBytes' in F.coreFields(at())));
  assert.equal(F.coreFields(at())['ko.chinPm'], 180);
  assert.deepEqual(F.diffState(at().stateBytes(), at((m) => { m.shock = 7; m.staMax = 640; }).stateBytes(), rules),
    [{ field: 'cpu-kuma.shock', expected: 0, actual: 7 }, { field: 'cpu-kuma.staMax', expected: 1000, actual: 640 }]);
});
