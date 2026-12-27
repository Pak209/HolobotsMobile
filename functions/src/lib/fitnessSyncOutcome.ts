/**
 * Server-side fitness sync award computation.
 *
 * `computeFitnessSyncOutcome` is the server mirror of the mobile app's
 * `mobile/src/lib/fitnessSync.ts` — the two must stay behaviorally identical
 * so the callable path and the client's offline-fallback transaction write
 * the same documents for the same request. The mobile parity suite
 * (`mobile/src/lib/__tests__/fitnessSyncServerParity.test.ts`) imports this
 * file directly and fails if they drift.
 *
 * `sanitizeFitnessSyncRequest` is server-only: it converts an untrusted
 * client request into one whose claimed rewards are clamped to what the
 * reported activity justifies (see shared/workoutRewardLimits — the ceiling
 * mirrors the session reward formula), enforces the daily session cap, and
 * makes the workout cooldown server-computed instead of client-supplied.
 *
 * Pure module: no firebase imports, safe to import from tests.
 */

import {
  applyHolobotExperience,
  applyWorkoutCareer,
  computeLeaderboardScore,
  getSyncRank,
  normalizeUserHolobot,
} from "./progression";
import { clampWorkoutReward, EXP_PER_KM, MAX_SESSION_DISTANCE_METERS, MAX_SESSION_EXP } from "../shared/workoutRewardLimits";
import type { ReadinessAward } from "./syncReadiness";

export const STEPS_PER_SYNC_POINT = 1000;
export const DAILY_WORKOUT_CAP = 4;
export const WORKOUT_COOLDOWN_MS = 10 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * How many days back a workout keeps its own day. The watch queue has no expiry and is sent as one call of
 * at most 25 workouts (MAX_WORKOUTS_PER_CALL), so a daily pilot's longest sendable queue spans 25 days.
 */
export const FITNESS_LATE_SYNC_DAYS = 25;
/** The furthest time zone ahead of UTC. */
const MAX_ZONE_AHEAD_MS = 14 * 60 * 60 * 1000;

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const dayBefore = (day: string): string => utcDay(Date.parse(`${day}T00:00:00.000Z`) - DAY_MS);

function isRealDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const atMs = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(atMs) && utcDay(atMs) === value;
}

/**
 * The fitness_daily day a request counts for: the device's own day when it is a real one that is current
 * somewhere on Earth, at most FITNESS_LATE_SYNC_DAYS back and not before the account existed, otherwise the
 * host's day. It never refuses, so a wrong device clock or calendar still syncs, inside that day's session cap.
 *
 * `accountCreatedMs`: the creation time Firestore keeps with the users/{uid} document. The syncs read that
 * document anyway, no client can set the time, and no workout syncs without the document. One day of slack covers
 * a pilot whose local day is behind the host's. Without a time only the window applies.
 */
export function resolveFitnessDay(value: unknown, nowMs: number, accountCreatedMs?: number): string {
  if (!isRealDay(value)) {
    return utcDay(nowMs);
  }
  const inWindow =
    value >= utcDay(nowMs - FITNESS_LATE_SYNC_DAYS * DAY_MS) &&
    value <= utcDay(nowMs + MAX_ZONE_AHEAD_MS);
  const accountExisted = accountCreatedMs === undefined || value >= utcDay(accountCreatedMs - DAY_MS);
  return inWindow && accountExisted ? value : utcDay(nowMs);
}

/**
 * The other fitness_daily days that can already hold the id of a workout counted for `day`: a retry can carry
 * the next date (the phone dates each send), or be placed on the next host day. `sent` is the device's own day.
 *
 * A kept workout can be sent again days later. When the host chose the day (`sent` is not `day`), or the phone says it
 * sent this one before (`retry`), the first try may stand on any host day of the window: all are read. The flag only
 * adds reads.
 */
export function fitnessReplayDays(day: string, sent: unknown, nowMs: number, retry = false): string[] {
  const hostDay = utcDay(nowMs);
  const days = new Set([dayBefore(day), hostDay, dayBefore(hostDay), ...(isRealDay(sent) ? [sent] : [])]);
  if (retry || sent !== day) {
    for (let back = 2; back <= FITNESS_LATE_SYNC_DAYS; back += 1) days.add(utcDay(nowMs - back * DAY_MS));
  }
  days.delete(day);
  return [...days];
}

/** True when a fitness_daily document already holds this workout id. Workout ids never repeat between days. */
export function hasProcessedActivity(dailyData: Record<string, unknown> | undefined, activityId: string): boolean {
  const activities = dailyData?.processedActivityIds as Record<string, unknown> | undefined;
  const events = dailyData?.processedWorkoutEvents as Record<string, unknown> | undefined;
  return Boolean(activityId && (activities?.[activityId] || events?.[activityId]));
}

export type SyncFitnessActivityRequest = {
  activityId?: string;
  cooldownEndsAt?: string | null;
  date: string;
  distanceMeters?: number;
  eventId?: string;
  expAwarded?: number;
  holobotName?: string;
  holosAwarded?: number;
  /** This workout was sent before and got no answer. Only widens the search for its id. */
  retry?: boolean;
  sessionIncrement?: number;
  stepsTotal: number;
  syncPointsAwarded?: number;
  workoutMinutes?: number;
};

export type SyncFitnessActivityResponse = {
  awardedDelta: number;
  cooldownEndsAt: string | null;
  totalHolosTokens: number;
  todaySteps: number;
  totalSyncPoints: number;
  workoutSessionsCompleted: number;
  readiness?: ReadinessAward | null;
};

export type FitnessSyncOutcome = {
  alreadyProcessed: boolean;
  dailyUpdates: Record<string, unknown>;
  response: SyncFitnessActivityResponse;
  userUpdates: Record<string, unknown> | null;
};

/** SYNC BOOST, the switch on the training panel: "+20% EXP" on phone workouts. */
export const SYNC_BOOST_EXP_MULTIPLIER = 1.2;

/** The switch as the profile holds it. The request has no say in it. */
export function syncBoostOn(userData: Record<string, unknown>): boolean {
  return (userData.rewardSystem as { syncBoostEnabled?: unknown } | null | undefined)?.syncBoostEnabled === true;
}

/** The most EXP one workout pays with SYNC BOOST: the app's own formula and rounding (useWorkout.ts calculateRewards). */
function boostedExpCeiling(distanceMeters: number | undefined): number {
  const km = Math.min(Math.max(0, Number(distanceMeters) || 0), MAX_SESSION_DISTANCE_METERS) / 1000;
  return Math.round(Math.min(km * EXP_PER_KM, MAX_SESSION_EXP) * SYNC_BOOST_EXP_MULTIPLIER);
}

function toIsoString(value?: { toDate?: () => Date } | string | null): string | null {
  if (!value) {
    return null;
  }

  if (typeof value === "string") {
    return value;
  }

  return value.toDate?.()?.toISOString() ?? null;
}

function calculateAwardDelta(previousStepsSynced: number, incomingStepsTotal: number) {
  const safePrevious = Math.max(0, Math.floor(previousStepsSynced));
  const safeIncoming = Math.max(0, Math.floor(incomingStepsTotal));
  const stepDelta = Math.max(0, safeIncoming - safePrevious);

  return {
    awardedDelta: Math.floor(stepDelta / STEPS_PER_SYNC_POINT),
    stepDelta,
  };
}

/**
 * Convert an untrusted request into a server-trusted one:
 *
 * - claimed rewards count only with a counted session (other syncs pay new steps),
 *   clamped to the session-formula ceiling;
 * - with SYNC BOOST on (`syncBoost`, from the profile) the EXP ceiling is 20 % higher; every other ceiling and the
 *   daily cap stay;
 * - activity metrics (steps/distance/minutes) are bounded to plausible values;
 * - a session completion past the daily cap awards nothing;
 * - the cooldown is computed server-side (client value is ignored).
 */
export function sanitizeFitnessSyncRequest(
  dailyData: Record<string, unknown>,
  request: SyncFitnessActivityRequest,
  now: Date,
  syncBoost = false,
): SyncFitnessActivityRequest {
  const sessionIncrement = Math.min(1, Math.max(0, Math.floor(request.sessionIncrement ?? 0)));
  if (sessionIncrement === 0) {
    request = { ...request, expAwarded: undefined, holosAwarded: undefined, syncPointsAwarded: undefined };
  }
  const previousSessionsCompleted = Math.max(0, Number(dailyData.workoutSessionsCompleted ?? 0));
  const capReached = sessionIncrement > 0 && previousSessionsCompleted >= DAILY_WORKOUT_CAP;

  const clamped = clampWorkoutReward({
    stepCount: request.stepsTotal,
    distanceMeters: request.distanceMeters,
    elapsedSeconds: Math.max(0, Math.round(request.workoutMinutes ?? 0)) * 60,
    syncPointsEarned: request.syncPointsAwarded,
    holosEarned: request.holosAwarded,
    expEarned: request.expAwarded,
  });

  const exp = syncBoost
    ? Math.min(Math.max(0, Math.floor(request.expAwarded ?? 0)), boostedExpCeiling(request.distanceMeters))
    : clamped.exp;

  const nextSessionsCompleted = Math.min(
    DAILY_WORKOUT_CAP,
    previousSessionsCompleted + sessionIncrement,
  );
  const cooldownEndsAt =
    sessionIncrement > 0 && nextSessionsCompleted < DAILY_WORKOUT_CAP
      ? new Date(now.getTime() + WORKOUT_COOLDOWN_MS).toISOString()
      : null;

  return {
    activityId: request.activityId,
    cooldownEndsAt,
    date: request.date,
    distanceMeters: clamped.distanceMeters,
    eventId: request.eventId,
    expAwarded: capReached ? 0 : request.expAwarded === undefined ? undefined : exp,
    holobotName: request.holobotName,
    holosAwarded: capReached ? 0 : request.holosAwarded === undefined ? undefined : clamped.holos,
    // When the cap is reached, force the explicit award to zero so the
    // step-delta fallback cannot re-award either.
    sessionIncrement: capReached ? 0 : sessionIncrement,
    stepsTotal: clamped.steps,
    syncPointsAwarded: capReached
      ? 0
      : request.syncPointsAwarded === undefined
        ? undefined
        : clamped.syncPoints,
    workoutMinutes: Math.round(clamped.elapsedSeconds / 60),
  };
}

/**
 * Server mirror of the mobile `computeFitnessSyncOutcome`. Keep identical.
 */
export function computeFitnessSyncOutcome(
  userData: Record<string, unknown>,
  dailyData: Record<string, unknown>,
  request: SyncFitnessActivityRequest,
): FitnessSyncOutcome {
  const activityId = request.activityId?.trim() || request.eventId?.trim() || "";
  const processedActivityIds =
    (dailyData.processedActivityIds as Record<string, true> | undefined) ?? {};
  const processedWorkoutEvents =
    (dailyData.processedWorkoutEvents as Record<string, true> | undefined) ?? {};

  if (activityId && (processedActivityIds[activityId] || processedWorkoutEvents[activityId])) {
    return {
      alreadyProcessed: true,
      dailyUpdates: {},
      response: {
        awardedDelta: 0,
        cooldownEndsAt:
          request.cooldownEndsAt ??
          toIsoString(dailyData.workoutCooldownEndsAt as { toDate?: () => Date } | string | null) ??
          null,
        totalHolosTokens: Number(userData.holosTokens ?? 0),
        todaySteps: Math.max(0, Math.floor(Number(dailyData.stepsTotal ?? request.stepsTotal ?? 0))),
        totalSyncPoints: Number(userData.syncPoints ?? 0),
        workoutSessionsCompleted: Math.max(0, Number(dailyData.workoutSessionsCompleted ?? 0)),
      },
      userUpdates: null,
    };
  }

  const previousStepsSynced = Number(dailyData.stepsSynced ?? 0);
  const currentHolosTokens = Number(userData.holosTokens ?? 0);
  const currentSyncPoints = Number(userData.syncPoints ?? 0);
  const currentLifetimeSyncPoints = Number(userData.lifetimeSyncPoints ?? 0);
  const currentSeasonSyncPoints = Number(userData.seasonSyncPoints ?? 0);
  const stepAward = calculateAwardDelta(previousStepsSynced, request.stepsTotal);
  const expAwarded = Math.max(0, Math.floor(request.expAwarded ?? 0));
  const holosAwarded = Math.max(0, Math.floor(request.holosAwarded ?? 0));
  const awardedDelta = Math.max(
    0,
    Math.floor(request.syncPointsAwarded ?? stepAward.awardedDelta),
  );

  const nextHolosTokens = currentHolosTokens + holosAwarded;
  const nextSyncPoints = currentSyncPoints + awardedDelta;
  const nextLifetimeSyncPoints = currentLifetimeSyncPoints + awardedDelta;
  const nextSeasonSyncPoints = currentSeasonSyncPoints + awardedDelta;
  const previousSessionsCompleted = Math.max(0, Number(dailyData.workoutSessionsCompleted ?? 0));
  const nextSessionsCompleted = Math.min(
    DAILY_WORKOUT_CAP,
    previousSessionsCompleted + Math.max(0, Math.floor(request.sessionIncrement ?? 0)),
  );
  const currentHolobots: unknown[] = Array.isArray(userData.holobots) ? userData.holobots : [];
  const normalizedTargetName = request.holobotName?.trim().toUpperCase() ?? "";
  const sessionIncrementCount = Math.max(0, Math.floor(request.sessionIncrement ?? 0));
  let nextHolobots = currentHolobots;

  if ((expAwarded > 0 || sessionIncrementCount > 0) && currentHolobots.length > 0) {
    const targetIndex = currentHolobots.findIndex((rawHolobot) => {
      const holobotName =
        rawHolobot &&
        typeof rawHolobot === "object" &&
        typeof (rawHolobot as Record<string, unknown>).name === "string"
          ? ((rawHolobot as Record<string, unknown>).name as string)
          : "";
      return holobotName.trim().toUpperCase() === normalizedTargetName;
    });
    const safeTargetIndex = targetIndex >= 0 ? targetIndex : 0;

    nextHolobots = currentHolobots.map((rawHolobot, index) => {
      if (index !== safeTargetIndex) {
        return rawHolobot;
      }

      let nextHolobot = normalizeUserHolobot(rawHolobot);
      if (expAwarded > 0) {
        nextHolobot = applyHolobotExperience(nextHolobot, expAwarded);
      }
      if (sessionIncrementCount > 0) {
        nextHolobot = applyWorkoutCareer(nextHolobot, {
          date: request.date,
          distanceMeters: request.distanceMeters,
        });
      }
      return nextHolobot;
    });
  }

  const dailyUpdates: Record<string, unknown> = {
    date: request.date,
    distanceMeters: Math.max(0, Math.round(request.distanceMeters ?? 0)),
    source: "manual",
    stepsSynced: Math.max(previousStepsSynced, Math.floor(request.stepsTotal)),
    stepsTotal: Math.max(0, Math.floor(request.stepsTotal)),
    syncPointsAwarded: Number(dailyData.syncPointsAwarded ?? 0) + awardedDelta,
    processedActivityIds: activityId
      ? {
          ...processedActivityIds,
          [activityId]: true,
        }
      : processedActivityIds,
    processedWorkoutEvents: activityId
      ? {
          ...processedWorkoutEvents,
          [activityId]: true,
        }
      : processedWorkoutEvents,
    workoutCooldownEndsAt: request.cooldownEndsAt ?? null,
    workoutMinutes: Math.max(0, Math.round(request.workoutMinutes ?? 0)),
    workoutSessionsCompleted: nextSessionsCompleted,
  };

  const userUpdates: Record<string, unknown> = {
    fitnessSource: "manual",
    holosTokens: nextHolosTokens,
    holobots: nextHolobots,
    leaderboardScore: computeLeaderboardScore({
      holobots: nextHolobots,
      prestigeCount: Number(userData.prestigeCount ?? 0),
      seasonSyncPoints: nextSeasonSyncPoints,
      wins: Number(userData.wins ?? 0),
    }),
    syncPoints: nextSyncPoints,
    lifetimeSyncPoints: nextLifetimeSyncPoints,
    seasonSyncPoints: nextSeasonSyncPoints,
    syncRank: getSyncRank(nextLifetimeSyncPoints),
    todaySteps: Math.max(0, Math.floor(request.stepsTotal)),
  };

  return {
    alreadyProcessed: false,
    dailyUpdates,
    response: {
      awardedDelta,
      cooldownEndsAt: request.cooldownEndsAt ?? null,
      totalHolosTokens: nextHolosTokens,
      todaySteps: Math.max(0, Math.floor(request.stepsTotal)),
      totalSyncPoints: nextSyncPoints,
      workoutSessionsCompleted: nextSessionsCompleted,
    },
    userUpdates,
  };
}
