// A fitness reward counts once per real session and day. Runs the three real callables (phone sync, watch sync,
// Quick Refill) on a small in-memory Firestore, with the requests the shipped phone and watch apps send.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const docs = new Map();
/** Stand-in for the time Firestore keeps with a profile document: path to milliseconds. */
const created = new Map();
let reads = [];
const read = (path) => docs.get(path);
const db = {
  doc: (path) => {
    assert.equal(path.split('/').length % 2, 0, `document path: ${path}`);
    return { path };
  },
  async runTransaction(fn) {
    const writes = [];
    const out = await fn({
      async get(ref) {
        assert.equal(writes.length, 0, 'every read comes before the first write');
        reads.push(ref.path);
        return { exists: docs.has(ref.path), data: () => read(ref.path), createTime: created.has(ref.path) ? { toMillis: () => created.get(ref.path) } : undefined };
      },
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

function pilot(t, now = NOW, createdMs = NOW - 400 * DAY) {
  mock.timers.enable({ apis: ['Date'], now });
  t.after(() => mock.timers.reset());
  const uid = `fit${serial++}`;
  docs.set(`users/${uid}`, { syncPoints: 0, holosTokens: 0, holobots: [{ name: 'ACE', level: 1, experience: 0 }] });
  created.set(`users/${uid}`, createdMs);
  const run = (callable, data) => callable.run({ auth: { uid, token: {} }, data });
  return {
    phone: (over) => run(syncFitnessActivity, { activityId: `workout_${serial++}`, date: TODAY, distanceMeters: 1000, workoutMinutes: 5, stepsTotal: 1200, sessionIncrement: 1, syncPointsAwarded: 373, holosAwarded: 12, expAwarded: 280, holobotName: 'ACE', ...over }),
    // What useWorkout.ts sends on pause: no id, no session, no claimed amounts.
    pause: (over) => run(syncFitnessActivity, { date: TODAY, distanceMeters: 400, workoutMinutes: 2, stepsTotal: 3000, ...over }),
    watch: (...rows) => run(syncWatchWorkoutRewards, { workouts: rows.map((over) => ({ workoutId: `watch_${serial++}`, date: TODAY, distanceMeters: 1000, elapsedSeconds: 300, stepCount: 1200, syncPointsEarned: 373, holosEarned: 12, expEarned: 280, holobotName: 'ACE', ...over })) }),
    refill: (date) => run(clearWorkoutCooldown, { date }),
    at: (ms) => mock.timers.setTime(ms),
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

test('phone and watch: a day before the account existed counts for the host day; one day of slack covers time zones', async (t) => {
  for (const kind of ['phone', 'watch']) {
    const p = pilot(t, NOW, NOW - 3_600_000);
    const paid = [];
    for (const back of [2, 3, 10, 24, 25]) {
      const reply = await p[kind]({ date: dayKey(NOW - back * DAY) });
      paid.push(kind === 'phone' ? reply.awardedDelta : reply.results[0].syncPoints);
    }
    assert.deepEqual(paid, [373, 373, 373, 373, 0], kind);
    assert.deepEqual(p.dayDocs(), [TODAY], kind);
    // Local time can be a day behind the host's when the account is made.
    await p[kind]({ date: '2026-12-25' });
    assert.deepEqual(p.dayDocs(), ['2026-12-25', TODAY], kind);
    mock.timers.reset();
  }
});

test('phone and watch: an account ten days old keeps the days it can have trained on', async (t) => {
  for (const kind of ['phone', 'watch']) {
    const p = pilot(t, NOW, NOW - 10 * DAY);
    for (const back of [12, 11, 10, 1]) await p[kind]({ date: dayKey(NOW - back * DAY) });
    assert.deepEqual(p.dayDocs(), ['2026-12-15', '2026-12-16', '2026-12-25', TODAY], kind);
    mock.timers.reset();
  }
});

test('an account without a readable creation time keeps the late-sync window', async (t) => {
  const p = pilot(t);
  created.clear();
  await p.watch({ date: dayKey(NOW - 25 * DAY) });
  assert.deepEqual(p.dayDocs(), [dayKey(NOW - 25 * DAY)]);
});

test('Quick Refill: the same day rule as the syncs, and no day document without a profile', async (t) => {
  const p = pilot(t, NOW, NOW - 3_600_000);
  await p.phone({ date: '2026-12-01' });
  assert.notEqual(p.day(TODAY).workoutCooldownEndsAt, null);
  assert.deepEqual(await p.refill('2026-12-01'), { cooldownEndsAt: null, sessionsCompleted: 1 });
  assert.equal(p.day(TODAY).workoutCooldownEndsAt, null);
  assert.deepEqual(p.dayDocs(), [TODAY]);
  await assert.rejects(() => clearWorkoutCooldown.run({ auth: { uid: 'nobody', token: {} }, data: { date: TODAY } }), (error) => error.code === 'not-found');
  assert.equal([...docs.keys()].some((path) => path.startsWith('users/nobody/')), false);
});

test('phone: a retry after midnight is a replay, and reports the new day', async (t) => {
  const p = pilot(t, Date.UTC(2026, 11, 26, 23, 58));
  const done = { activityId: 'late_finish' };
  assert.equal((await p.phone(done)).awardedDelta, 373);
  p.at(Date.UTC(2026, 11, 27, 0, 5));
  const retry = await p.phone({ ...done, date: '2026-12-27' });
  assert.deepEqual([retry.awardedDelta, retry.workoutSessionsCompleted, retry.totalSyncPoints], [0, 0, 373]);
  assert.deepEqual(p.dayDocs(), [TODAY], 'a replay writes nothing');
  assert.equal((await p.phone({ date: '2026-12-27' })).awardedDelta, 373, 'another workout is paid');
});

test('phone: the same in the furthest time zones', async (t) => {
  // UTC+14: the pilot's day turns at 10:00 UTC. UTC-12: at 12:00 UTC.
  for (const [firstMs, first, second] of [[Date.UTC(2026, 11, 26, 9, 58), '2026-12-26', '2026-12-27'], [Date.UTC(2026, 11, 26, 11, 58), '2026-12-25', '2026-12-26']]) {
    const p = pilot(t, firstMs);
    assert.equal((await p.phone({ activityId: 'zone', date: first })).awardedDelta, 373);
    p.at(firstMs + 5 * 60_000);
    assert.equal((await p.phone({ activityId: 'zone', date: second })).awardedDelta, 0, second);
    mock.timers.reset();
  }
});

test('watch: a retry on the next host day is a replay when the host chose the day', async (t) => {
  // Another calendar, the bridge's stand-in, and no date at all: paid on the 26th, sent again on the 27th.
  const p = pilot(t, Date.UTC(2026, 11, 26, 23, 50));
  const rows = [{ workoutId: 'a', date: '2569-12-26' }, { workoutId: 'b', date: '4B2A6B1E-6C0B-4B4B-9F0E-0C1D2E3F4A5B' }, { workoutId: 'c', date: undefined }];
  await p.watch(...rows);
  p.at(Date.UTC(2026, 11, 27, 0, 10));
  const retry = await p.watch(...rows);
  assert.deepEqual(retry.results.map((row) => [row.alreadyProcessed, row.syncPoints]), [[true, 0], [true, 0], [true, 0]]);
  assert.equal(retry.processedCount, 0);
  assert.deepEqual(p.dayDocs(), [TODAY]);
  assert.equal(p.user().syncPoints, 3 * 373);
});

test('phone: a late retry finds the workout on each of the other days', async (t) => {
  const at = (day, hour) => Date.UTC(2026, 11, day, hour);
  for (const [found, firstMs, first, retryMs, second] of [
    ['the day before', at(26, 11), '2026-12-25', at(27, 1), '2026-12-26'],                 // UTC-12, fourteen hours later
    ['the host day', at(26, 5), '2031-01-01', at(26, 6), '2026-12-25'],                    // a wrong clock, set right to UTC-12
    ['the day before the host day', at(26, 12), '2031-01-01', at(27, 12), '2026-12-28'],   // a wrong clock, set right to UTC+14
  ]) {
    const p = pilot(t, firstMs);
    assert.equal((await p.phone({ activityId: 'late', date: first })).awardedDelta, 373, found);
    p.at(retryMs);
    assert.equal((await p.phone({ activityId: 'late', date: second })).awardedDelta, 0, found);
    assert.equal(p.dayDocs().length, 1, found);
    mock.timers.reset();
  }
});

test('phone and watch: an id on the day the device sent is a replay after that day has left the window', async (t) => {
  for (const kind of ['phone', 'watch']) {
    const p = pilot(t);
    const row = { activityId: 'old', workoutId: 'old', date: dayKey(NOW - 25 * DAY) };
    await p[kind](row);
    p.at(NOW + 3 * DAY);
    await p[kind](row);
    assert.equal(p.user().syncPoints, 373, kind);
    assert.deepEqual(p.dayDocs(), [row.date], kind);
    mock.timers.reset();
  }
});

// The phone keeps a finished workout until it is answered, so the second try can come days later.
test('a retry days later finds a workout that the host had put on its own day', async (t) => {
  for (const [name, kind, sent, days] of [
    ['a phone clock years ahead', 'phone', '2031-01-01', 3], ['the same', 'phone', '2031-01-01', 25], ['a watch entry with no day', 'watch', undefined, 24],
  ]) {
    const p = pilot(t);
    const row = { activityId: 'kept', workoutId: 'kept', date: sent };
    await p[kind](row);
    assert.equal(p.user().syncPoints, 373, name);
    p.at(NOW + days * DAY);
    await p[kind]({ ...row, retry: true });
    assert.equal(p.user().syncPoints, 373, `${name}, ${days} days later`);
    assert.deepEqual(p.dayDocs(), [TODAY], name);
    mock.timers.reset();
  }
});

test('phone: a clock two or more days ahead, whose day has become real by the time of the retry', async (t) => {
  for (const ahead of [2, 5, 20]) {
    const p = pilot(t);
    const row = { activityId: 'ahead', date: dayKey(NOW + ahead * DAY) };
    assert.equal((await p.phone(row)).awardedDelta, 373);
    p.at(NOW + ahead * DAY);
    assert.equal((await p.phone({ ...row, retry: true })).awardedDelta, 0, `${ahead} days`);
    assert.equal(p.user().syncPoints, 373);
    mock.timers.reset();
  }
});

test('phone: a workout that arrives late does not lower the steps of its day', async (t) => {
  const p = pilot(t);
  await p.phone({ stepsTotal: 8000 });
  const late = await p.phone({ stepsTotal: 3000 });
  assert.equal(p.day(TODAY).stepsTotal, 8000);
  assert.deepEqual([late.todaySteps, p.user().todaySteps], [8000, 8000], 'the answer and the profile copy too');
  await p.watch({ stepCount: 900 });
  assert.deepEqual([p.day(TODAY).stepsTotal, p.user().todaySteps], [8000, 8000], 'and a watch workout');
  assert.equal(p.day(TODAY).workoutSessionsCompleted, 3);
});

test('phone and watch without a retry mark: the second try is found whatever date it carries', async (t) => {
  for (const [name, kinds, ahead, days, date] of [
    ['a right clock, sent again two days later with that day', ['phone', 'watch'], 0, 2, 2],
    ['a clock five days ahead, whose day has become real', ['phone', 'watch'], 5, 5, 5],
    ['a zone or clock one day ahead, set back within the same host day', ['phone', 'watch'], 1, 0, 0],
  ]) for (const kind of kinds) {
    const p = pilot(t), row = (offset) => ({ activityId: 'plain', workoutId: 'plain', date: dayKey(NOW + offset * DAY) });
    await p[kind](row(ahead));
    p.at(NOW + days * DAY + 60_000);
    await p[kind](row(date));
    assert.equal(p.user().syncPoints, 373, `${kind}: ${name}`);
    mock.timers.reset();
  }
});

test('the replay check reads the whole window for a workout, and no other day for a sync without an id', async (t) => {
  const p = pilot(t);
  reads = [];
  await p.phone();
  assert.equal(reads.length, 28, 'the profile, tomorrow, today and 25 days back');
  reads = [];
  await p.pause();
  assert.deepEqual(reads.map((path) => path.split('/')[3] ?? 'profile').sort(), [TODAY, 'profile']);
});

// SYNC BOOST: "+20% EXP" on phone workouts, by the switch saved in the profile.
const fresh = (t, value) => { mock.timers.reset(); const p = pilot(t); if (value !== undefined) setBoost(p, value); return p; };
const setBoost = (p, value) => { p.user().rewardSystem = { syncBoostEnabled: value }; };
const expOf = (user) => user.holobots[0].experience;
/** What useWorkout.ts asks for: Math.round(km * 280 * multiplier). */
const asked = (metres, multiplier) => Math.round((metres / 1000) * 280 * multiplier);

test('SYNC BOOST on: a phone workout pays exactly what the app shows, 20 % more EXP and nothing else', async (t) => {
  for (const metres of [1000, 1234, 435.9, 2500.7, 0]) {
    const on = fresh(t, true), off = fresh(t, false);
    const a = await on.phone({ distanceMeters: metres, expAwarded: asked(metres, 1.2) }), b = await off.phone({ distanceMeters: metres, expAwarded: asked(metres, 1) });
    assert.equal(expOf(on.user()), asked(metres, 1.2), `${metres} m`);
    assert.equal(on.user().holosTokens, off.user().holosTokens); assert.equal(on.user().syncPoints, off.user().syncPoints); assert.equal(a.awardedDelta, b.awardedDelta);
  }
  assert.equal(asked(1000, 1.2), 336);
});

test('SYNC BOOST: the saved switch decides, never the request', async (t) => {
  for (const value of [undefined, false, 'true', 1, null]) {
    const p = fresh(t, value);
    await p.phone({ expAwarded: 336, syncBoostEnabled: true, rewardSystem: { syncBoostEnabled: true } });
    assert.equal(expOf(p.user()), 280, String(value));
  }
  const p = fresh(t, true);
  await p.phone({ expAwarded: 99_999 });
  assert.equal(expOf(p.user()), 336, 'the raised limit still holds');
});

test('SYNC BOOST: the day keeps its four sessions, the limit of one workout rises by the same fifth, the watch is as before', async (t) => {
  const p = fresh(t, true);
  for (let n = 0; n < 5; n += 1) await p.phone({ expAwarded: 336 });
  assert.equal(expOf(p.user()), 4 * 336);
  for (const [value, limit] of [[true, 14_400], [false, 12_000]]) {
    const far = fresh(t, value); await far.phone({ distanceMeters: 60_000, expAwarded: 99_999 });
    assert.equal(expOf(far.user()), limit);
  }
  const w = fresh(t, true);
  assert.equal((await w.watch({ expEarned: 336 })).results[0].exp, 280);
});
