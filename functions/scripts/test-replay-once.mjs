// The same log for the same issue is replayed once; its verdict is a fresh copy each time. A refused log is never kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clone, issueFor, recordFightLog, smartPlayer, verifyFightReplay } from './lib/fight-replay-helpers.mjs';

test('one replay for one fight and log', () => {
  const issue = issueFor(), battleId = 'rb_fixture000000000000000000', { wire } = recordFightLog(issue, smartPlayer(issue));
  let clock = 0;
  const verify = (i, log, id = battleId) => { const before = clock; let out; try { out = verifyFightReplay(i, log, { battleId: id, now: () => ++clock }); } catch (e) { out = e; } return { out, replayed: clock > before }; };
  const first = verify(issue, wire), again = verify(clone(issue), JSON.stringify(wire));
  assert.deepEqual([first.replayed, again.replayed], [true, false]);
  assert.deepEqual(again.out, first.out);
  again.out.receipt.winner = 'changed';
  assert.deepEqual(verify(issue, wire).out, first.out, 'a caller cannot change the kept verdict');
  assert.equal(verify(issue, wire, 'rb_other00000000000000000000').out.receipt.battleId, 'rb_other00000000000000000000');
  const bad = clone(wire); bad.hashes = 'f'.repeat(16) + bad.hashes.slice(16);
  for (let n = 0; n < 2; n++) { const r = verify(issue, bad); assert.equal(r.out.code, 'replay_mismatch'); assert.equal(r.replayed, true); }
});
