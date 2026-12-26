// A fitness reward counts once per real session and day. Runs the three real callables (phone sync, watch sync,
// Quick Refill) on a small in-memory Firestore, with the requests the shipped phone and watch apps send.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const docs = new Map();
const read = (path) => docs.get(path);
const db = {
  doc: (path) => {
    assert.equal(path.split('/').length % 2, 0, `document path: ${path}`);
    return { path };
  },
  async runTransaction(fn) {
    const writes = [];
    const out = await fn({
      async get(ref) { return { exists: docs.has(ref.path), data: () => read(ref.path) }; },
      set(ref, data, options) { writes.push(() => docs.set(ref.path, { ...(options?.merge ? read(ref.path) : {}), ...data })); },
    });
    writes.forEach((write) => write());
    return out;
  },
};
const adminPath = require.resolve('../lib/admin.js');
require.cache[adminPath] = { id: adminPath, filename: adminPath, loaded: true, exports: { db } };
const { syncFitnessActivity } = require('../lib/fitness/syncFitnessActivity.js');
const { syncWatchWorkoutRewards } = require('../lib/fitness/syncWatchWorkoutRewards.js');
const { clearWorkoutCooldown } = require('../lib/fitness/clearWorkoutCooldown.js');

const DAY = 86_400_000, NOW = Date.UTC(2026, 11, 26, 12), TODAY = '2026-12-26';
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
let serial = 0;

function pilot(t, now = NOW) {
  mock.timers.enable({ apis: ['Date'], now });
  t.after(() => mock.timers.reset());
  const uid = `fit${serial++}`;
  docs.set(`users/${uid}`, { syncPoints: 0, holosTokens: 0, holobots: [{ name: 'ACE', level: 1, experience: 0 }] });
  const run = (callable, data) => callable.run({ auth: { uid, token: {} }, data });
  return {
    phone: (over) => run(syncFitnessActivity, { activityId: `workout_${serial++}`, date: TODAY, distanceMeters: 1000, workoutMinutes: 5, stepsTotal: 1200, sessionIncrement: 1, syncPointsAwarded: 373, holosAwarded: 12, expAwarded: 280, holobotName: 'ACE', ...over }),
    // What useWorkout.ts sends on pause: no id, no session, no claimed amounts.
    pause: (over) => run(syncFitnessActivity, { date: TODAY, distanceMeters: 400, workoutMinutes: 2, stepsTotal: 3000, ...over }),
    watch: (...rows) => run(syncWatchWorkoutRewards, { workouts: rows.map((over) => ({ workoutId: `watch_${serial++}`, date: TODAY, distanceMeters: 1000, elapsedSeconds: 300, stepCount: 1200, syncPointsEarned: 373, holosEarned: 12, expEarned: 280, holobotName: 'ACE', ...over })) }),
    refill: (date) => run(clearWorkoutCooldown, { date }),
    user: () => read(`users/${uid}`),
    day: (key) => read(`users/${uid}/fitness_daily/${key}`),
    dayDocs: () => [...docs.keys()].filter((path) => path.startsWith(`users/${uid}/`)).map((path) => path.split('/').slice(3).join('/')).sort(),
  };
}

test('phone: a claimed amount is paid only with a counted session; other syncs pay new steps', async (t) => {
  for (const sessionIncrement of [undefined, 0, 0.9, -1]) {
    const p = pilot(t);
    const first = await p.phone({ sessionIncrement });
    assert.equal(first.awardedDelta, 1, `1,200 new steps pay 1 (${sessionIncrement})`);
    const again = await p.phone({ sessionIncrement });
    assert.equal(again.awardedDelta, 0, 'no new steps');
    assert.equal(p.user().syncPoints, 1);
    assert.equal(p.user().holosTokens, 0);
    assert.equal(p.user().holobots[0].experience, 0);
    mock.timers.reset();
  }
});

test('phone: pause, resume and finish pay as before, four sessions a day', async (t) => {
  const p = pilot(t);
  assert.equal((await p.pause({ stepsTotal: 3000 })).awardedDelta, 3);
  assert.equal((await p.pause({ stepsTotal: 3000 })).awardedDelta, 0);
  assert.equal((await p.pause({ stepsTotal: 5000 })).awardedDelta, 2);
  for (let n = 1; n <= 4; n += 1) {
    const done = await p.phone({ activityId: `done_${n}`, stepsTotal: 5200 });
    assert.equal(done.awardedDelta, 373);
    assert.equal(done.workoutSessionsCompleted, n);
  }
  assert.equal((await p.phone({ activityId: 'done_4' })).awardedDelta, 0, 'a retry is a replay');
  assert.equal((await p.phone()).awardedDelta, 0, 'fifth session');
  assert.equal(p.user().holosTokens, 48);
  assert.equal(p.user().syncPoints, 5 + 4 * 373);
});

test('phone: every time zone keeps its own day', async (t) => {
  // 12:00 UTC: UTC+14 already has the 27th. 05:00 UTC on the 27th: UTC-12 still has the 26th.
  const east = pilot(t);
  await east.phone({ date: '2026-12-27' });
  assert.deepEqual(east.dayDocs(), ['2026-12-27']);
  mock.timers.reset();
  const west = pilot(t, Date.UTC(2026, 11, 27, 5));
  await west.phone({ date: '2026-12-26' });
  assert.deepEqual(west.dayDocs(), ['2026-12-26']);
});

test('phone: a clock that is wrong still gets paid, on the host day and inside its four sessions', async (t) => {
  const p = pilot(t);
  const wrong = ['2027-12-26', '2026-12-28', '1970-01-01', '2026-02-30', '2026-13-01'];
  const paid = [];
  for (const date of wrong) paid.push((await p.phone({ date })).awardedDelta);
  assert.deepEqual(paid, [373, 373, 373, 373, 0]);
  assert.deepEqual(p.dayDocs(), [TODAY]);
  assert.equal(p.day(TODAY).workoutSessionsCompleted, 4);
  await assert.rejects(() => p.phone({ date: 'today' }), (error) => error.code === 'invalid-argument');
});

test('phone: steps under a day outside the window count with the host day', async (t) => {
  const p = pilot(t);
  let paid = 0;
  for (const date of ['2031-01-01', '2031-01-02', '1999-01-01', TODAY]) paid += (await p.pause({ date, stepsTotal: 9000 })).awardedDelta;
  assert.equal(paid, 9);
});

test('watch: the longest queue one call can carry, one workout a day, is paid in full on its own days', async (t) => {
  const p = pilot(t);
  // UTC-12 late in the evening: the newest entry is already one host day old.
  const rows = Array.from({ length: 25 }, (_, n) => ({ workoutId: `late_${n}`, date: dayKey(NOW - (25 - n) * DAY) }));
  const reply = await p.watch(...rows);
  assert.ok(reply.results.every((row) => row.syncPoints === 373 && !row.capped));
  assert.equal(p.dayDocs().length, 25);
  const retry = await p.watch(...rows);
  assert.ok(retry.results.every((row) => row.alreadyProcessed));
  assert.equal(p.user().syncPoints, 25 * 373);
});

test('watch: a day the host cannot place shares the host day and never blocks the queue', async (t) => {
  const p = pilot(t);
  // No date, the bridge's own stand-in (a UUID), another calendar, too old, ahead, and longer paths.
  const reply = await p.watch({ date: undefined }, { date: '4B2A6B1E-6C0B-4B4B-9F0E-0C1D2E3F4A5B' }, { date: '2569-12-26' }, { date: dayKey(NOW - 26 * DAY) }, { date: '2030-01-01' }, { date: '2026-12-25/a/b' });
  assert.deepEqual(reply.results.map((row) => row.capped), [false, false, false, false, true, true]);
  assert.deepEqual(p.dayDocs(), [TODAY]);
  assert.equal(p.user().syncPoints, 4 * 373);
});

test('phone and watch share one count, and Quick Refill reads the same day', async (t) => {
  const p = pilot(t);
  await p.watch({}, {});
  await p.phone({ date: '2027-06-01' });
  assert.notEqual(p.day(TODAY).workoutCooldownEndsAt, null);
  assert.deepEqual(await p.refill('2027-06-01'), { cooldownEndsAt: null, sessionsCompleted: 3 });
  assert.equal(p.day(TODAY).workoutCooldownEndsAt, null);
  await p.phone();
  await assert.rejects(() => p.refill('2027-06-01'), (error) => error.code === 'failed-precondition');
  assert.deepEqual(p.dayDocs(), [TODAY]);
});
