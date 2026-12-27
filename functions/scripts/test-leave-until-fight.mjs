// Leaving a live duel is free until FIGHT! appears; after that it is a loss. duel-rules-10 fights only: the app marks the moment
// (`fight_started`). Older rules keep their 60 seconds and take no mark; with duel-rules-10 on, their fights left for free come again too. The same in rival, Arena, Guild Court and wild duel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pinFlags, withFlagsAsync } from './lib/flag-env.mjs';
import { account, code, dump, FIGHT, HOSTS, id, next, played, rushLog, SEED, T0 } from './lib/live-hosts.mjs';
import { verifyFightReplay } from './lib/fight-replay-helpers.mjs';
const L = createRequire(import.meta.url)('../lib/lib/leftBeforeFight.js');

pinFlags({ HOLOCITY_RULES_10: '1', HOLOCITY_RIVAL_SCALING: undefined, HOLOCITY_BATTLE_IQ: undefined, HOLOCITY_READINESS_START: undefined });
const TEN = 'duel-rules-10', FREE = 'left_before_fight', OTHER = { rival: 'rb_' + '0'.repeat(24), arena: 'am_' + '0'.repeat(32), court: '00000009-1111-4111-8111-111111111111', wild: 'wd_' + '9'.repeat(32) };
const leaves = (w) => w.db.read(`rivalBattles/${w.uid}/ledger/freeLeaves`)?.days;

for (const [name, open] of Object.entries(HOSTS)) {
  test(`${name}: after the mark leaving is a loss, however soon`, async () => {
    const w = await open(TEN); assert.equal(id(w.duel), TEN);
    const m = await w.mark(w.from + 4_000);
    assert.deepEqual([m.started, m.alreadyProcessed, 'closedBy' in m], [true, false, false]);
    assert.equal(w.stored().fightStartedAtMs, w.from + 4_000);
    assert.equal(w.closedBy(await w.leave(w.from + 5_000, true)), 'forfeit'); assert.equal(leaves(w), undefined);
  });

  test(`${name}: without a mark: in time, late, and the account's daily count`, async () => {
    const used = async (n) => { const w = await open(TEN); if (n) w.db.put(`rivalBattles/${w.uid}/ledger/freeLeaves`, { schemaVersion: 'free-leaves-1', days: { '2026-12-26': { rival: 7, late: n } } }); return w; };
    for (const n of [0, 2]) { const w = await used(n); assert.equal(w.closedBy(await w.leave(w.from + 15_001, true)), FREE); assert.equal(leaves(w)['2026-12-26'].late, n + 1); }
    const last = await open(TEN); assert.equal(last.closedBy(await last.leave(last.stored().expiresAtMs, true)), FREE, 'until the fight expires');
    const full = await used(3), soon = await used(3);
    assert.equal(full.closedBy(await full.leave(full.from + 15_001, true)), 'forfeit'); assert.equal(leaves(full)['2026-12-26'].late, 3);
    assert.equal(soon.closedBy(await soon.leave(soon.from + 15_000, true)), FREE); assert.equal(leaves(soon)['2026-12-26'].late, 3, 'in time costs none of the three');
    // a leave that does not claim it stays a loss
    const c = await open(TEN); assert.equal(c.closedBy(await c.leave(c.from + 1_000)), 'forfeit');
  });

  test(`${name}: the mark sent twice keeps the first time and writes once`, async () => {
    const w = await open(TEN); await w.mark(w.from + 4_000); const before = dump(w.db);
    const again = await w.mark(w.from + 9_000);
    assert.deepEqual([again.started, again.alreadyProcessed], [true, true]); assert.equal(dump(w.db), before);
  });

  test(`${name}: a mark that comes after the free leave changes nothing and says the fight is closed; a repeated leave answers the same`, async () => {
    const w = await open(TEN); await w.leave(w.from + 3_000, true); const before = dump(w.db);
    const m = await w.mark(w.from + 4_000);
    assert.deepEqual([m.started, m.closedBy], [false, FREE]); assert.equal(w.closedBy(await w.leave(w.from + 50_000, true)), FREE); assert.equal(dump(w.db), before);
  });

  test(`${name}: older rules take no mark and keep their 60 seconds`, async () => {
    const w = await open('duel-rules-9'), before = dump(w.db), m = await w.mark(w.from + 4_000);
    assert.equal(m.started, false); assert.equal(dump(w.db), before, 'nothing written');
    assert.equal(w.closedBy(await w.leave(w.from + 60_000, true)), FREE); assert.deepEqual(leaves(w) ?? {}, {}, 'and nothing counted');
    const late = await open('duel-rules-9'); assert.equal(late.closedBy(await late.leave(late.from + 60_001, true)), 'forfeit');
  });

  test(`${name}: a marked fight settles as any other; a mark after the settle writes nothing`, async () => {
    const w = await open(TEN), log = rushLog(w.duel), end = verifyFightReplay(w.duel, log, { battleId: w.id }).receipt.endTick; await w.mark(w.from + 4_000);
    assert.equal(w.won(await w.settle(log, w.from + 4_000 + played(end))), true);
    const before = dump(w.db), m = await w.mark(w.from + 60_000); assert.equal(m.started, true); assert.equal(m.alreadyProcessed, true); assert.equal(dump(w.db), before);
    const bare = await open(TEN); assert.equal(bare.won(await bare.settle(rushLog(bare.duel), bare.from + 30_000)), true, 'a lost mark costs nothing');
    assert.deepEqual([(await bare.mark(bare.from + 31_000)).started, 'fightStartedAtMs' in bare.stored()], [false, false]);
  });

  test(`${name}: a mark for no fight of this pilot, or for one past its time, is refused`, async () => {
    const w = await open(TEN), before = dump(w.db);
    await assert.rejects(w.mark(w.from + 1_000, OTHER[name]), (e) => /^unknown_/.test(e.code)); await assert.rejects(w.mark(w.from + 1_000, 'no id'), code('invalid_request'));
    assert.equal(dump(w.db), before); await assert.rejects(w.mark(w.from + 3 * 3_600_000), (e) => /expired/.test(e.code));
  });

  test(`${name}: free leaves are counted by day and kind, as a record only`, async () => {
    const w = await open(TEN), r = await w.leave(w.from + 2_000, true);
    assert.deepEqual(leaves(w), { '2026-12-26': { [name]: 1 } }); assert.ok(!JSON.stringify(r).includes('freeLeaves'));
    assert.equal(w.closedBy(await w.leave(w.from + 3_000, true)), FREE); assert.deepEqual(leaves(w), { '2026-12-26': { [name]: 1 } }, 'a repeat counts nothing');
  });
}

/** Runs `f` while the hosts would draw another fight than the first one. */
const redrawn = async (f) => { next.seed = 'b7'.repeat(32); next.roll = 0.9; try { return await f(); } finally { next.seed = SEED; next.roll = 0.4; } };
const kept = (w) => w.db.read(`rivalBattles/${w.uid}/ledger/freeLeaves`)?.kept;
const cpu = (duel) => duel.cpu.roster.map((x) => x.holobotId);
for (const [name, open] of Object.entries(HOSTS)) {
  test(`${name}: a fight left for free comes again, as often as it is left; after a fight that counted a new one is drawn`, async () => {
    for (const late of [2_000, 20_000]) {
      const w = await open(TEN); await w.leave(w.from + late, true); assert.equal(kept(w)[name].seed, w.duel.seed);
      const second = await redrawn(() => w.again(T0 + 30_000));
      assert.equal(second.duel.seed, w.duel.seed); assert.deepEqual(cpu(second.duel), cpu(w.duel)); assert.equal(kept(w)?.[name], undefined, 'on its way again');
      assert.ok(!JSON.stringify(second).includes('fightDraws'));
    }
    const lost = await open(TEN); await lost.mark(lost.from + 1_000); await lost.leave(lost.from + 2_000, true);
    assert.notEqual((await redrawn(() => lost.again(T0 + 3_600_000 * 3))).duel.seed, lost.duel.seed);
  });

  test(`${name}: with duel-rules-10 on, a fight left for free comes again whatever rules it is asked under`, async () => {
    for (const rules of ['duel-rules-9', 'duel-rules-6']) {
      const w = await open(rules), first = w.duel; let last = await w.leave(w.from + 2_000, true); assert.equal(w.closedBy(last), FREE); assert.equal(kept(w)[name].seed, first.seed);
      assert.deepEqual(leaves(w), {}, 'only duel-rules-10 leaves are counted');
      const again = await redrawn(() => w.again(T0 + 30_000));
      assert.ok(again.duel.rulesId.startsWith(rules)); assert.deepEqual([again.duel.seed, cpu(again.duel)], [first.seed, cpu(first)]); assert.equal(kept(w)?.[name], undefined);
    }
    const lost = await open('duel-rules-9'); await lost.leave(lost.from + 2_000); assert.equal(kept(lost), undefined);
    assert.notEqual((await redrawn(() => lost.again(T0 + 3_600_000 * 3))).duel.seed, lost.duel.seed);
  });

  test(`${name}: with duel-rules-10 off, every fight is drawn anew, nothing is kept and a kept fight stays where it is`, () => withFlagsAsync({ HOLOCITY_RULES_10: undefined }, async () => {
    const w = await open('duel-rules-9'); await w.leave(w.from + 2_000, true); assert.equal(w.db.read(`rivalBattles/${w.uid}/ledger/freeLeaves`), undefined);
    w.db.put(`rivalBattles/${w.uid}/ledger/freeLeaves`, { schemaVersion: 'free-leaves-1', days: {}, kept: { [name]: { seed: 'aa'.repeat(32) } } });
    assert.equal((await redrawn(() => w.again(T0 + 30_000))).duel.seed, 'b7'.repeat(32)); assert.equal(kept(w)[name].seed, 'aa'.repeat(32));
  }));
}

test('Arena: the kept fight is one for the Arena, not one for each opponent', async () => {
  const w = await HOSTS.arena(TEN); await w.leave(w.from + 1_000, true);
  assert.equal((await redrawn(() => w.again(T0 + 30_000, 'KUMA'))).duel.seed, w.duel.seed);
});

test('Arena: a match given back before its start keeps its fight too, and is no free leave', async () => {
  const { transactArenaMatch } = createRequire(import.meta.url)('../lib/arena/arenaMatchStore.js'), { db, uid } = account();
  const call = (c, t) => transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', ...c }, t, { arenaFightReplay: true, ...FIGHT });
  const issue = (n, t, fightRules = TEN) => call({ operation: 'issue', requestId: `req_back_${n}`, tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', duelInputs: 'duel-inputs-2', fightRules }, t);
  const w = { db, uid }, a = await issue(1, T0); await call({ operation: 'cancel', matchId: a.matchId }, T0 + 1_000);
  assert.equal(kept(w).arena.seed, a.duel.seed); assert.deepEqual(leaves(w), {});
  const b = await redrawn(() => issue(2, T0 + 2_000)); assert.equal(b.duel.seed, a.duel.seed);
  await call({ operation: 'cancel', matchId: b.matchId }, T0 + 3 * 3_600_000); assert.equal(kept(w).arena.seed, a.duel.seed, 'also when it ran out before the start');
  const nine = account(); const c = await transactArenaMatch(nine.db, nine.uid, { schemaVersion: 'arena-match-1', operation: 'issue', requestId: 'req_back_9', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-9' }, T0, { arenaFightReplay: true, ...FIGHT });
  await transactArenaMatch(nine.db, nine.uid, { schemaVersion: 'arena-match-1', operation: 'cancel', matchId: c.matchId }, T0 + 1_000); assert.equal(kept(nine).arena.seed, c.duel.seed);
});

test('wild: a duel replaced for free hands its fight to the new one; one replaced at a loss does not', async () => {
  const w = await HOSTS.wild(TEN); assert.equal((await redrawn(() => w.again(T0 + 10_000))).duel.seed, w.duel.seed); assert.equal(kept(w)?.wild, undefined);
  const gone = await HOSTS.wild(TEN); await gone.mark(T0 + 4_000); assert.equal((await redrawn(() => gone.again(T0 + 10_000))).duel.seed, 'b7'.repeat(32));
});

test('a kept fight that cannot be read is no obstacle: a new one is drawn; the others stay kept', () => {
  const seed = 'aa'.repeat(32), doc = { days: {}, kept: { rival: { seed, draws: [0.5] }, wild: { seed } } };
  assert.deepEqual(L.takeKeptFight(doc, 'wild'), { kept: { seed }, rest: { schemaVersion: 'free-leaves-1', days: {}, kept: { rival: { seed, draws: [0.5] } } } });
  for (const bad of [undefined, null, 3, { kept: 3 }, { kept: { wild: { seed: 'x' } } }, { kept: { wild: { seed, draws: [2] } } }, { kept: { wild: { seed, draws: 'x' } } }]) assert.deepEqual(L.takeKeptFight(bad, 'wild'), {});
  assert.deepEqual(L.freeLeavesAfter(doc, 'court', T0, false, { seed }).kept, { ...doc.kept, court: { seed } });
});

test('rival: three free leaves in a row count three; the next issue is open at once, as before', async () => {
  const w = await HOSTS.rival(TEN); await w.leave(T0 + 1_000, true);
  let i = await w.again(T0 + 2_000);
  const { transactRivalBattle } = createRequire(import.meta.url)('../lib/rival/rivalBattleStore.js');
  for (const t of [3_000, 5_000]) { await transactRivalBattle(w.db, w.uid, { schemaVersion: 'rival-battle-3', operation: 'forfeit', battleId: i.battleId, leftBeforeFight: true }, T0 + t); i = await redrawn(() => w.again(T0 + t + 1_000)); assert.deepEqual([i.duel.seed, cpu(i.duel)], [w.duel.seed, cpu(w.duel)]); }
  assert.deepEqual(leaves(w), { '2026-12-26': { rival: 3 } });
});

test('wild: a new challenge gives the Unit of the open one back only while leaving it would be free, and counts like a leave', async () => {
  const units = (w) => w.user().buddyUnits.light, again = (w, t) => w.call({ operation: 'issue', requestId: 'req_rules10_2', spotId: 'kuma_transit', tier: 'light', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules: TEN }, w.from + t);
  const HostStore = createRequire(import.meta.url)('../lib/city/wildDuelHost.js'); assert.ok(HostStore);
  for (const [mark, t, left, row] of [[false, 10_000, 2, { wild: 1 }], [false, 15_001, 2, { wild: 1, late: 1 }], [false, 15_001, 1, { late: 3 }], [true, 10_000, 1, undefined]]) {
    const w = await HOSTS.wild(TEN); assert.equal(units(w), 2); if (mark) await w.mark(w.from + 4_000);
    if (row?.late === 3) w.db.put(`rivalBattles/${w.uid}/ledger/freeLeaves`, { days: { '2026-12-26': row } });
    w.battleIds.push('wd_' + '2'.padStart(32, '0')); await again(w, t); assert.equal(units(w), left, `${mark} ${t}`); assert.deepEqual(leaves(w)?.['2026-12-26'], row);
  }
});

test('Arena: before the start there is no fight to mark, and the cancel is the refund it was', async () => {
  const A = createRequire(import.meta.url)('../lib/arena/arenaMatchStore.js'), { db, uid } = account();
  const call = (c, t) => A.transactArenaMatch(db, uid, { schemaVersion: 'arena-match-1', ...c }, t, { arenaFightReplay: true, fightChase: true, fightAttrs: true });
  const i = await call({ operation: 'issue', requestId: 'req_mark_1', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', duelInputs: 'duel-inputs-2', fightRules: TEN }, T0);
  await assert.rejects(call({ operation: 'fight_started', matchId: i.matchId }, T0 + 1_000), code('invalid_state'));
  const started = await call({ operation: 'start', matchId: i.matchId }, T0 + 100_000); await call({ operation: 'fight_started', matchId: i.matchId }, T0 + 104_000);
  assert.ok(!('fightStartedAtMs' in (await call({ operation: 'resume', matchId: i.matchId }, T0 + 105_000)).match), 'the mark is in no reply'); assert.equal(started.match.state, 'active');
});

test('the three are for the account, not for each kind of fight, and new the next day', async () => {
  const at = T0 + 20_000, ask = (doc, kind, now) => L.ruleLeave(async () => doc, 'u', kind, { rulesId: 'duel-rules-10:x', sinceMs: now - 20_000 }, now);
  let doc; for (const kind of ['rival', 'arena', 'wild']) { const r = await ask(doc, kind, at); assert.equal(r.free, true); doc = r.record.data; }
  assert.deepEqual(await ask(doc, 'court', at), { free: false }); assert.equal((await ask(doc, 'court', at + 86_400_000)).free, true);
  assert.deepEqual(await L.ruleLeave(async () => assert.fail('read'), 'u', 'rival', { rulesId: 'duel-rules-9:x', sinceMs: T0 }, T0 + 60_000), { free: true });
  assert.deepEqual(await ask(doc, 'rival', at).then(() => L.ruleLeave(async () => doc, 'u', 'rival', { rulesId: 'duel-rules-10:x', sinceMs: at + 1 }, at)), { free: false }, 'before its issue');
});

test('the record keeps 30 days and starts over when it cannot be read', () => {
  let doc; for (let d = 0; d < 40; d++) doc = L.freeLeavesAfter(doc, 'rival', T0 + d * 86_400_000);
  assert.equal(Object.keys(doc.days).length, 30); assert.ok(!('2026-12-26' in doc.days)); assert.deepEqual(L.freeLeavesAfter(doc, 'wild', T0 + 39 * 86_400_000).days['2027-02-03'], { rival: 1, wild: 1 });
  for (const bad of [null, 3, { days: 3 }, { days: { x: 1 } }, { days: { '2026-12-26': { rival: 'x' } } }]) assert.deepEqual(L.freeLeavesAfter(bad, 'rival', T0).days, { '2026-12-26': { rival: 1 } });
});
