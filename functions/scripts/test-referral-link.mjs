// applyReferralCode: links a new account to the owner of a code. Runs the real callable on the in-memory Firestore double. The owner
// is looked up before the transaction and read again inside it; the reply names him by his public pilot name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);

const db = fakeDb({ now: 0 }), { collection } = db;
/** The one query outside a transaction: where + limit + get, with the document references the double's own queries leave out. */
db.collection = (path) => ({ where: (...filter) => ({ limit: (n) => ({
  get: async () => ({ docs: collection(path).where(...filter).limit(n).run().docs.map((doc) => ({ ...doc, ref: { ...db.doc(`${path}/${doc.id}`), id: doc.id } })) }),
}) }) });
const auth = { async getUser(uid) { return { uid, metadata: { creationTime: new Date().toUTCString() } }; } };
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth, db } };
const { applyReferralCode } = require('../lib/growth/applyReferralCode.js');
const apply = (uid, code) => applyReferralCode.run({ auth: { uid, token: {} }, data: { code } });
const fresh = (username = 'Kes') => { db.docs.clear(); db.put('users/friend-1', { username, referralCode: 'FRIEND' }); db.put('users/newcomer', { username: 'New' }); };

test('a code links the new account to its owner and names him', async () => {
  fresh();
  assert.deepEqual(await apply('newcomer', 'friend'), { referrerUsername: 'Kes' });
  assert.equal(db.read('users/newcomer').referredBy, 'friend-1');
  assert.ok(db.read('users/friend-1').referrals.pending, 'one more pending');
  db.put('users/friend-1', { username: 'Kes', referralCode: 'FRIEND' }); // the double's set replaces, where Firestore's merge keeps the code
  await assert.rejects(apply('newcomer', 'friend'), (e) => e.code === 'failed-precondition', 'one code for each account');
});

test('a profile that is gone when the link is written is not written back', async () => {
  fresh();
  const run = db.runTransaction;
  db.runTransaction = async (fn) => { db.docs.delete('users/friend-1'); return run(fn); };
  try { await assert.rejects(apply('newcomer', 'friend'), (e) => e.code === 'not-found' && /That code was not found/.test(e.message)); }
  finally { db.runTransaction = run; }
  assert.equal(db.docs.has('users/friend-1'), false);
  assert.equal(db.read('users/newcomer').referredBy, undefined);
});

test('the reply holds a public name: never an address, and "a pilot" without a name', async () => {
  for (const [username, shown] of [['Kes x@y.z', 'Kes'], ['x@y.z', 'Unnamed pilot'], ['', 'a pilot'], [null, 'a pilot']]) {
    fresh(username);
    assert.deepEqual(await apply('newcomer', 'friend'), { referrerUsername: shown }, String(username));
  }
});
