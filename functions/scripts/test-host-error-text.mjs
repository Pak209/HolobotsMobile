// The Workshop heal and duel healing hosts answer a refusal with their own snake_case code. Any other failure (a database or runtime
// error) reaches the client as the generic internal error, never as its text. Runs the real callables.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let failure = null;
const db = { doc: (path) => ({ path, get: async () => { throw failure; } }), runTransaction: async () => { throw failure; } };
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth: {}, db } };
const { workshopHealHost } = require('../lib/workshop/workshopHealHost.js');
const { duelHealingHost } = require('../lib/duels/duelHealingHost.js');
const { RepairError } = require('../lib/lib/repairItems.js');
const { HttpsError } = require('firebase-functions/v2/https');
const HOSTS = {
  workshop: (data = { schemaVersion: 'healing-workshop-1', operation: 'heal', requestId: 'req_1' }) => workshopHealHost.run({ auth: { uid: 'pilot-1', token: {} }, data }),
  duel: (data = { schemaVersion: 'duel-healing-1', operation: 'settle', runId: 'r', health: [] }) => duelHealingHost.run({ auth: { uid: 'pilot-1', token: {} }, data }),
};

for (const [name, call] of Object.entries(HOSTS)) {
  test(`${name}: a refusal keeps its code in the message and in rejectionCode`, async () => {
    await assert.rejects(call({ schemaVersion: 'nope' }), (e) => e.code === 'failed-precondition' && e.message === 'invalid_request' && e.details.rejectionCode === 'invalid_request');
    for (const code of ['battle_open', 'health_unavailable', 'unavailable']) {
      failure = new RepairError(code);
      await assert.rejects(call(), (e) => e.code === 'failed-precondition' && e.message === code && e.details.rejectionCode === code, code);
    }
  });

  test(`${name}: a database or runtime error is not a refusal and its text stays on the host`, async () => {
    for (const error of [Object.assign(new Error('10 ABORTED: too much contention on users/pilot-1'), { code: 10 }), new TypeError('Cannot read properties of undefined'), Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })]) {
      failure = error;
      await assert.rejects(call(), (e) => !(e instanceof HttpsError) && e === error, error.message);
    }
  });
}
