import { HttpsError, onCall } from "firebase-functions/v2/https";

import { db } from "../admin";
import {
  buildPackGrantUpdatesRaw,
  buildPackRewards,
  GACHA_PACKS,
  dailyMissionCounterUpdates,
  type GachaGrantedItem,
  type GachaPackId,
} from "../lib/economy";
import { openTap } from "./tapReceipts";

type OpenGachaPackResponse = {
  gachaTickets: number;
  items: GachaGrantedItem[];
  /** This is the answer an earlier try with the same requestId already got. */
  alreadyProcessed?: true;
};

/**
 * Server-authoritative gacha: the server rolls the loot, deducts tickets,
 * and grants every revealed item in one transaction. The client only
 * animates the returned reveal.
 */
export const openGachaPack = onCall(async (request): Promise<OpenGachaPackResponse> => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "You must be signed in to open packs.");
  }

  const packId = (request.data as { packId?: unknown } | undefined)?.packId;
  const pack = GACHA_PACKS.find((candidate) => candidate.id === packId);
  if (!pack) {
    throw new HttpsError("invalid-argument", "Unknown gacha pack.");
  }

  const userRef = db.doc(`users/${uid}`);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    if (!snapshot.exists) {
      throw new HttpsError("not-found", "User profile not found.");
    }

    // Before the ticket count: the first try may have spent the last ticket.
    const tap = await openTap<OpenGachaPackResponse>(transaction, uid, request.data, `pack:${pack.id}`);
    if (tap.earlier) return tap.earlier;

    const userData = snapshot.data() ?? {};
    const tickets = Number(userData.gachaTickets || 0);
    if (tickets < pack.price) {
      throw new HttpsError("failed-precondition", "Not enough Gacha Tickets.");
    }

    const now = new Date();
    const items = buildPackRewards(pack.id as GachaPackId);
    const grantUpdates = buildPackGrantUpdatesRaw(userData, items);
    const packHistory = Array.isArray(userData.packHistory)
      ? (userData.packHistory as Array<Record<string, unknown>>)
      : [];
    const nextTickets = tickets - pack.price;

    transaction.set(
      userRef,
      {
        ...grantUpdates,
        gachaTickets: nextTickets,
        packHistory: [
          {
            id: `gacha_${pack.id}_${now.getTime()}`,
            items: items.map((item) => ({ name: item.label, rarity: item.rarity })),
            openedAt: now.toISOString(),
            packId: pack.id,
          },
          ...packHistory,
        ].slice(0, 50),
        // S2: the server-only daily-mission ledger + the rewardSystem display mirror.
        ...dailyMissionCounterUpdates(userData, "boosterPacksToday", now),
      },
      { merge: true },
    );

    return tap.keep({ gachaTickets: nextTickets, items });
  });
});
