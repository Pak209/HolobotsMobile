import { HttpsError, onCall } from "firebase-functions/v2/https";

import { db } from "../admin";
import { buildEnergyRefillUpdates } from "../lib/mintingEconomy";

/** Server-authoritative energy-refill consumption. */
export const useEnergyRefill = onCall(
  async (request): Promise<{ dailyEnergy: number; energyRefills: number }> => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError("unauthenticated", "You must be signed in to use refills.");
    }

    const userRef = db.doc(`users/${uid}`);

    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(userRef);
      if (!snapshot.exists) {
        throw new HttpsError("not-found", "User profile not found.");
      }

      // A second tap or a repeated call must not eat a second refill: a full account keeps it (the desktop rule, lib/desktopItems.ts canUse).
      const profile = snapshot.data() ?? {};
      if (Number(profile.dailyEnergy || 0) >= (Number(profile.maxDailyEnergy || 100) || 100)) {
        throw new HttpsError("failed-precondition", "Energy is already full.");
      }

      const updates = buildEnergyRefillUpdates(profile);
      if (!updates) {
        throw new HttpsError("failed-precondition", "No Energy Refills available.");
      }

      transaction.set(userRef, updates, { merge: true });

      return {
        dailyEnergy: Number(updates.dailyEnergy),
        energyRefills: Number(updates.energyRefills),
      };
    });
  },
);
