// mirrorLeaderboardEntry publishes the profile as it is when the event is handled: events can come late or out of order, so an old
// one neither puts back an older score nor the row of a deleted pilot. Runs the real trigger on a small in-memory store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const docs = new Map();
const snap = (data) => ({ exists: data !== undefined, data: () => data });
const db = {
  doc: (path) => ({ path, set: async (data) => { docs.set(path, data); }, delete: async () => { docs.delete(path); } }),
  runTransaction: async (fn) => fn({ get: async (ref) => snap(docs.get(ref.path)), set: (ref, data) => { docs.set(ref.path, data); }, delete: (ref) => { docs.delete(ref.path); } }),
};
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth: {}, db } };
const { mirrorLeaderboardEntry } = require('../lib/leaderboard/mirrorLeaderboardEntry.js');
const event = (before, after) => mirrorLeaderboardEntry.run({ params: { uid: 'pilot-1' }, data: { before: snap(before), after: snap(after) } });
const row = () => docs.get('leaderboard/pilot-1');

test('a write is published; a write that changes no public field is not', async () => {
  docs.clear(); docs.set('users/pilot-1', { username: 'Kes', wins: 2 });
  await event({ username: 'Kes', wins: 1 }, { username: 'Kes', wins: 2 });
  assert.deepEqual([row().username, row().wins], ['Kes', 2]);
  docs.delete('leaderboard/pilot-1');
  await event({ username: 'Kes', wins: 2, dailyEnergy: 9 }, { username: 'Kes', wins: 2, dailyEnergy: 8 });
  assert.equal(row(), undefined);
});

test('an event that comes late publishes the profile as it is now', async () => {
  docs.clear(); docs.set('users/pilot-1', { username: 'Kes', wins: 7 });
  await event({ username: 'Kes', wins: 1 }, { username: 'Kes', wins: 2 });
  assert.equal(row().wins, 7);
});

test('an event that comes after the deletion leaves no row; the deletion itself removes it', async () => {
  docs.clear();
  await event({ username: 'Kes', wins: 1 }, { username: 'Kes', wins: 2 });
  assert.equal(row(), undefined);
  docs.set('leaderboard/pilot-1', { username: 'Kes' });
  await event({ username: 'Kes', wins: 1 }, undefined);
  assert.equal(row(), undefined);
});
