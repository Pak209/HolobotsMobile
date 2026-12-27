// createWebviewBridgeToken: the web sections get a sign-in token only for a session that is still valid, by the Admin SDK's own
// revocation rule (verifyIdToken with checkRevoked). Runs the real callable on a stand-in for Firebase Auth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const users = new Map(), minted = [];
let failure = null;
const auth = {
  async getUser(uid) {
    if (failure) throw failure;
    if (!users.has(uid)) throw Object.assign(new Error('no user record'), { code: 'auth/user-not-found' });
    return { uid, disabled: false, ...users.get(uid) };
  },
  async createCustomToken(uid) { minted.push(uid); return `token-for-${uid}`; },
};
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth, db: {} } };
const { createWebviewBridgeToken } = require('../lib/account/createWebviewBridgeToken.js');

const VALID_AFTER = Date.UTC(2026, 11, 26, 12);
const call = (uid, authTime) => createWebviewBridgeToken.run({ auth: { uid, token: { auth_time: authTime } }, data: null });
const refused = (error) => { assert.equal(error.code, 'unauthenticated'); assert.equal(error.message, 'Your session has ended. Please sign in again.'); return true; };

test('a session signed in at or after the account\'s valid-from time gets its token', async () => {
  users.set('pilot', { tokensValidAfterTime: new Date(VALID_AFTER).toUTCString() });
  users.set('no-time', {});
  assert.deepEqual(await call('pilot', VALID_AFTER / 1000), { token: 'token-for-pilot' });
  assert.deepEqual(await call('pilot', VALID_AFTER / 1000 + 86_400), { token: 'token-for-pilot' });
  assert.deepEqual(await call('no-time', 1), { token: 'token-for-no-time' });
});

test('an ended session, a disabled account and an account that is gone get none', async () => {
  minted.length = 0;
  users.set('off', { disabled: true });
  users.set('unreadable', { tokensValidAfterTime: 'junk' });
  await assert.rejects(call('pilot', VALID_AFTER / 1000 - 1), refused);
  await assert.rejects(call('pilot', undefined), refused, 'no sign-in time');
  await assert.rejects(call('off', VALID_AFTER / 1000 + 10), refused);
  await assert.rejects(call('unreadable', VALID_AFTER / 1000 + 10), refused);
  await assert.rejects(call('gone', VALID_AFTER / 1000 + 10), refused);
  await assert.rejects(createWebviewBridgeToken.run({ data: null }), (e) => e.code === 'unauthenticated');
  assert.deepEqual(minted, []);
});

test('Firebase Auth not answering is an error, not an ended session', async () => {
  failure = Object.assign(new Error('try later'), { code: 'auth/internal-error' });
  try { await assert.rejects(call('pilot', VALID_AFTER / 1000 + 10), (e) => e.code !== 'unauthenticated'); } finally { failure = null; }
});
