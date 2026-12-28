import { HttpsError, onCall } from "firebase-functions/v2/https";

import { db } from "../admin";
import {
  buildPartPurchaseUpdatesRaw,
  getMarketplacePartOffer,
} from "../lib/economy";
import { CUP_NAMES, partLockedBehind, partTierOpen } from "../lib/cupRewards";
import { PART_TIER_REFUSALS, refusalError, REFUSALS } from "../lib/marketplaceRefusals";
import { readStoryFlags, StoryError } from "../story/storyFlags";
import { onboardingAfterEvent } from "../lib/onboarding";
import { openTap } from "./tapReceipts";

type PurchasePartResponse = {
  holosTokens: number;
  part: { name: string; rarity: string; slot: string };
  price: number;
};

/** cup-prize-1: the part's tier must be open (storyFlags.tournamentsWon); checked first, so a locked part is never charged. */
export function requirePartTierOpen(profile: Record<string, unknown>, price: number): void {
  let cupsWon: number;
  try {
    cupsWon = readStoryFlags(profile.storyFlags).tournamentsWon;
  } catch (error) {
    if (error instanceof StoryError) throw refusalError(PART_TIER_REFUSALS.accountUnavailable);
    throw error;
  }
  if (partTierOpen(price, cupsWon)) return;
  const cup = partLockedBehind(price, cupsWon);
  throw refusalError(cup ? PART_TIER_REFUSALS.partLocked(CUP_NAMES[cup]) : PART_TIER_REFUSALS.accountUnavailable);
}

/** Server-authoritative marketplace part purchase (Holos -> equipment part). */
export const purchaseMarketplacePart = onCall(async (request): Promise<PurchasePartResponse> => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "You must be signed in to make purchases.");
  }

  const partId = (request.data as { partId?: unknown } | undefined)?.partId;
  if (typeof partId !== "string" || !partId.trim()) {
    throw refusalError(REFUSALS.partIdRequired);
  }

  if (!getMarketplacePartOffer(partId)) {
    throw refusalError(REFUSALS.unknownPart);
  }

  const userRef = db.doc(`users/${uid}`);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    if (!snapshot.exists) {
      throw refusalError(REFUSALS.profileMissing);
    }

    const tap = await openTap<PurchasePartResponse>(transaction, uid, request.data, `part:${partId}`);
    if (tap.earlier) return tap.earlier;

    requirePartTierOpen(snapshot.data() ?? {}, getMarketplacePartOffer(partId)!.price);
    const result = buildPartPurchaseUpdatesRaw(snapshot.data() ?? {}, partId);
    if (!result) {
      throw refusalError(REFUSALS.notEnoughHolos);
    }

    // onboarding-host-1 (#72.3–#72.5): the first vendor purchase completes the market beat.
    transaction.set(userRef, { ...result.updates, ...onboardingAfterEvent(snapshot.data() ?? {}, "vendor_purchase", Date.now()) }, { merge: true });

    return tap.keep({
      holosTokens: Number(result.updates.holosTokens),
      part: result.part,
      price: result.price,
    });
  });
});
