// HOLOCITY_APP_CHECK: the named groups refuse a call without a verified App Check token, before the sign-in check; the others do not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
import { withFlagsAsync } from './lib/flag-env.mjs';
const require = createRequire(import.meta.url);
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { auth: {}, db: fakeDb({ now: 0 }) } };
const GROUPS = {
  fitness: [require('../lib/fitness/syncFitnessActivity.js').syncFitnessActivity, require('../lib/fitness/syncWatchWorkoutRewards.js').syncWatchWorkoutRewards, require('../lib/fitness/clearWorkoutCooldown.js').clearWorkoutCooldown],
  referral: [require('../lib/growth/applyReferralCode.js').applyReferralCode, require('../lib/growth/claimGenesisSquad.js').claimGenesisSquad],
};
/** Without a login every one of them ends in `unauthenticated`, unless the gate speaks first. */
const answer = (callable, app) => callable.run({ data: {}, ...(app ? { app } : {}) }).then(() => 'ok', (e) => e.details?.rejectionCode ?? e.code);

for (const [group, callables] of Object.entries(GROUPS)) {
  test(`${group}: enforced, only a verified app gets through; unset, everyone does`, async () => {
    for (const callable of callables) {
      await withFlagsAsync({ HOLOCITY_APP_CHECK: `other, ${group}` }, async () => {
        assert.equal(await answer(callable), 'app_check_required');
        assert.equal(await answer(callable, { appId: 'phone' }), 'unauthenticated');
      });
      for (const value of [undefined, '', '1', Object.keys(GROUPS).find((g) => g !== group)]) {
        await withFlagsAsync({ HOLOCITY_APP_CHECK: value }, async () => assert.equal(await answer(callable), 'unauthenticated'));
      }
    }
  });
}
