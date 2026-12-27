import { FieldValue } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";

import { db } from "../admin";
import { requireAppCheck } from "../lib/appCheckGate";
import { DAILY_WORKOUT_CAP, resolveFitnessDay } from "../lib/fitnessSyncOutcome";

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

type ClearCooldownResponse = {
  cooldownEndsAt: null;
  sessionsCompleted: number;
};

/**
 * Server-authoritative Quick Refill: clears the workout cooldown on the
 * daily fitness doc. Free by design (matches the legacy client mechanic);
 * refuses once the daily session cap is reached, so it cannot be used to
 * push past the cap.
 */
export const clearWorkoutCooldown = onCall(async (request): Promise<ClearCooldownResponse> => {
  requireAppCheck(request, "fitness");
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "You must be signed in to use Quick Refill.");
  }

  const date = (request.data as { date?: unknown } | undefined)?.date;
  if (typeof date !== "string" || !DATE_KEY_PATTERN.test(date)) {
    throw new HttpsError("invalid-argument", "A yyyy-mm-dd date is required.");
  }

  return db.runTransaction(async (transaction) => {
    const userSnapshot = await transaction.get(db.doc(`users/${uid}`));
    if (!userSnapshot.exists) {
      throw new HttpsError("not-found", "User profile not found.");
    }

    const day = resolveFitnessDay(date, Date.now(), userSnapshot.createTime?.toMillis());
    const dailyRef = db.doc(`users/${uid}/fitness_daily/${day}`);
    const snapshot = await transaction.get(dailyRef);
    const dailyData = snapshot.data() ?? {};
    const sessionsCompleted = Math.min(
      DAILY_WORKOUT_CAP,
      Math.max(0, Number(dailyData.workoutSessionsCompleted ?? 0)),
    );

    if (sessionsCompleted >= DAILY_WORKOUT_CAP) {
      throw new HttpsError("failed-precondition", "Daily workout limit reached.");
    }

    transaction.set(
      dailyRef,
      {
        lastSampleAt: FieldValue.serverTimestamp(),
        workoutCooldownEndsAt: null,
      },
      { merge: true },
    );

    return { cooldownEndsAt: null, sessionsCompleted };
  });
});
