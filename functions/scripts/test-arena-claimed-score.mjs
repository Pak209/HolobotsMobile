// Past the daily limit a win the phone only reports leaves `wins` (and so the public score) alone; a resolver win still counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const A = require('../lib/arena/arenaMatchStore.js');
const P = require('../lib/lib/progression.js');
const T = Date.UTC(2026, 11, 26, 12), day = '2026-12-26';

async function win(paidSettles, resolver, lose = false) {
  const db = fakeDb({ now: T }), at = T + 25_000;
  db.put('users/me', { holobots: [{ name: 'ACE', level: 21, experience: 0, nextLevelExp: P.calculateExperience(22), attributePoints: 0, boostedAttributes: { attack: 2000, defense: 2000, health: 2000, speed: 2000 } }],
    arenaPassses: 5, holosTokens: 1000, syncPoints: 0, wins: 0, losses: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 } });
  db.put('arenaMatches/me/ledger/cpuPayouts', { schemaVersion: A.ARENA_CPU_PAYOUTS_SCHEMA, day, paidSettles });
  const call = (body, now) => A.transactArenaMatch(db, 'me', { schemaVersion: 'arena-match-1', ...body }, now, { arenaFightReplay: false });
  const i = await call({ operation: 'issue', requestId: 'req_score_1', tierId: 'rookie', paymentMethod: 'tokens', holobotId: 'ace', opponentName: 'HARE', ...(resolver ? { duelSchema: 'duel-receipt-1' } : {}) }, T);
  await call({ operation: 'start', matchId: i.matchId }, T + 1);
  const claim = resolver ? { playerIntents: ['strike', 'heavy', 'strike', 'defend'] } : { playerFinalHealth: lose ? 0 : 1, opponentFinalHealth: lose ? 1 : 0, combosCompleted: 0, perfectDefenses: 0 };
  const r = await call({ operation: 'settle', matchId: i.matchId, ...claim }, at);
  assert.equal(r.match.settlementReceipt.outcome, lose ? 'loss' : 'win', 'control: the fight ends as asked');
  if (lose) return db.read('users/me').losses;
  return { wins: db.read('users/me').wins, withheld: r.match.settlementReceipt.settlement.payoutWithheld };
}
const CAP = A.ARENA_CPU_DAILY_PAYOUT_CAP;

test('a reported win counts while it is paid and not after the daily limit; a resolver win always counts', async () => {
  assert.deepEqual(await win(CAP - 1, false), { wins: 1, withheld: undefined });
  assert.deepEqual(await win(CAP, false), { wins: 0, withheld: 'daily_cap' });
  assert.deepEqual(await win(CAP, true), { wins: 1, withheld: 'daily_cap' });
});

test('a reported loss counts while the fight is paid and not after the daily limit, like a reported win', async () => {
  assert.equal(await win(CAP - 1, false, true), 1);
  assert.equal(await win(CAP, false, true), 0);
});
