import { HttpsError, onCall } from "firebase-functions/v2/https";

import { db } from "../admin";
import {
  buildSyncStatUpgrade,
  isSyncUpgradeRefusal,
  normalizeSyncStats,
  SYNC_STAT_KEYS,
  type SyncStatKey,
} from "../lib/progressionEconomy";
import { requireShownValue } from "../lib/shownValue";
import { openTap } from "../economy/tapReceipts";

const REFUSAL_MESSAGES: Record<string, string> = {
  "insufficient-points": "Not enough Sync Points.",
  "stat-maxed": "This Sync Stat is already maxed.",
  "total-cap": "This Holobot has reached the total Sync cap.",
  "unknown-holobot": "Holobot not found.",
};

/** Server-authoritative sync-stat upgrade (cost table + caps enforced). */
export const upgradeSyncStat = onCall(async (request): Promise<{ cost: number }> => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "You must be signed in to upgrade Sync Stats.");
  }

  const data = (request.data ?? {}) as { holobotName?: unknown; stat?: unknown; expectedValue?: unknown };
  const holobotName = typeof data.holobotName === "string" ? data.holobotName : "";
  const stat = data.stat;

  if (!holobotName.trim() || !SYNC_STAT_KEYS.includes(stat as SyncStatKey)) {
    throw new HttpsError("invalid-argument", "A holobot name and a valid sync stat are required.");
  }

  const userRef = db.doc(`users/${uid}`);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    if (!snapshot.exists) {
      throw new HttpsError("not-found", "User profile not found.");
    }

    const tap = await openTap<{ cost: number }>(transaction, uid, request.data, `sync_stat:${holobotName.trim().toUpperCase()}:${String(stat)}`);
    if (tap.earlier) return tap.earlier;
    const profile = snapshot.data() ?? {};
    const owned: Array<{ name?: unknown; syncStats?: unknown }> = Array.isArray(profile.holobots) ? profile.holobots : [];
    const target = owned.find((bot) => String(bot?.name ?? "").trim().toUpperCase() === holobotName.trim().toUpperCase());
    if (target) requireShownValue(data.expectedValue, normalizeSyncStats(target.syncStats)[stat as SyncStatKey]);
    const result = buildSyncStatUpgrade(profile, holobotName, stat as SyncStatKey);

    if (isSyncUpgradeRefusal(result)) {
      throw new HttpsError("failed-precondition", REFUSAL_MESSAGES[result.reason]);
    }

    transaction.set(userRef, result.updates, { merge: true });

    return tap.keep({ cost: result.cost });
  });
});
