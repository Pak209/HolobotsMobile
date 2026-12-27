// deleteUserAccountV2: a login without a profile stays without one, also when the deletion breaks off, so the same login can still
// choose its first Holobot. Runs the real callables on the in-memory Firestore double.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);

const db = fakeDb({ now: 0 });
let breaks = true;
db.recursiveDelete = async (ref) => {
  if (breaks) throw new Error('the connection broke off');
  for (const path of [...db.docs.keys()]) if (path === ref.path || path.startsWith(`${ref.path}/`)) db.docs.delete(path);
};
const auth = { async deleteUser() { throw new Error('the connection broke off'); } };
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth, db } };
const { deleteUserAccountV2 } = require('../lib/account/deleteUserAccount.js');
const { createGenesisProfile } = require('../lib/account/createGenesisProfile.js');
const as = (uid, data = {}) => ({ auth: { uid, token: {} }, data });

test('a deletion that breaks off writes no profile for a login that has none, and the first Holobot can still be chosen', async () => {
  breaks = true;
  await assert.rejects(deleteUserAccountV2.run(as('no-holobot')), (e) => e.code === 'internal');
  assert.equal(db.docs.has('users/no-holobot'), false);
  assert.equal((await createGenesisProfile.run(as('no-holobot', { starterHolobot: 'ACE', username: 'Kes' }))).created, true);
  assert.equal(db.read('users/no-holobot').username, 'Kes');
});

test('a profile that exists still has its presence cleared first, and keeps the rest until it is deleted', async () => {
  breaks = true;
  db.put('users/pilot', { username: 'Kes', pvpPresence: { roomId: 'r' } });
  await assert.rejects(deleteUserAccountV2.run(as('pilot')), (e) => e.code === 'internal');
  assert.deepEqual(db.read('users/pilot'), { username: 'Kes', pvpPresence: null });
});
