// Log lines name what happened and not who: the account repair line and the purchase webhook carry no account id and no stored value.
// The account repair's audit entry keeps both, server-only. Runs the real modules on the in-memory Firestore double.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);

process.env.REVENUECAT_WEBHOOK_AUTH = 'test-only';
const db = fakeDb({ now: 0 });
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth: {}, db } };
const { logger } = require('firebase-functions/v2');
const { recordAccountRepair } = require('../lib/lib/accountRepairAudit.js');
const { revenuecatWebhook } = require('../lib/monetization/revenuecatWebhook.js');

async function linesOf(run) {
  const kept = { info: logger.info, warn: logger.warn, error: logger.error }, lines = [];
  for (const level of Object.keys(kept)) logger[level] = (...args) => lines.push([level, ...args]);
  try { await run(); } finally { Object.assign(logger, kept); }
  return lines;
}

test('account repair: the audit entry holds the values, the log line the source and the paths', async () => {
  const lines = await linesOf(() => db.runTransaction(async (tx) => recordAccountRepair(db, tx, 'pilot-1', 'testSource', [{ path: 'holosTokens', before: -5, after: 0 }], 7)));
  assert.deepEqual(lines, [['info', 'accountRepair', { source: 'testSource', paths: ['holosTokens'] }]]);
  const [entry] = [...db.docs.entries()].filter(([path]) => path.startsWith('accountRepairs/pilot-1/entries/')).map(([, row]) => row.data);
  assert.deepEqual(entry.changes, [{ path: 'holosTokens', before: 'number:-5', after: 'number:0' }]);
});

test('purchase webhook: the outcome, product and type, without the account', async () => {
  db.put('users/pilot-1', { holobots: [] });
  const event = (app_user_id) => ({ event: { type: 'RENEWAL', app_user_id, product_id: 'battle_pass_monthly', expiration_at_ms: 4_000_000_000_000 } });
  const post = (body) => new Promise((resolve) => {
    const reply = { status(code) { reply.code = code; return reply; }, json(value) { resolve({ code: reply.code, value }); }, send(value) { resolve({ code: reply.code, value }); }, on() {}, set() {}, setHeader() {}, getHeader() {} };
    revenuecatWebhook({ method: 'POST', get: () => 'test-only', headers: {}, body }, reply);
  });
  let known, unknown;
  const lines = await linesOf(async () => { known = await post(event('pilot-1')); unknown = await post(event('pilot-2')); });
  assert.deepEqual([known.value, unknown.value], [{ handled: true, outcome: 'battle-pass-updated' }, { handled: false, outcome: 'unknown-user' }]);
  assert.deepEqual(lines, [
    ['info', 'revenuecatWebhook: event settled', { outcome: 'battle-pass-updated', productId: 'battle_pass_monthly', type: 'RENEWAL' }],
    ['warn', 'revenuecatWebhook: no user doc for app_user_id; skipping', { productId: 'battle_pass_monthly', type: 'RENEWAL' }],
  ]);
});
