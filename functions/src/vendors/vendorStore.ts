import { Firestore } from 'firebase-admin/firestore';
import { readWardrobeState } from '../lib/wardrobe';
import { onboardingAfterEvent } from '../lib/onboarding';
import { buildBuddyUnitPurchase, buildCatalog, BuddyPurchaseReply, validateBuddyPurchase, validateCatalogCommand, VendorError } from '../lib/vendors';
import { withPartBoosts } from './partBoostDetails';

/** DECISIONS #47/#48 read: users/{uid} (+ wardrobes/{uid} for the boutique); never writes. */
export async function readVendorCatalog(db: Firestore, uid: string, raw: unknown, nowMs: number = Date.now()) {
  const command = validateCatalogCommand(raw);
  const user = await db.doc(`users/${uid}`).get();
  if (!user.exists) throw new VendorError('unavailable');
  if (command.vendorId !== 'boutique') return withPartBoosts(buildCatalog(user.data()!, command.vendorId, nowMs, [], user.createTime?.toMillis()));
  // Boutique owned flags come from the server-only wardrobe; a malformed wardrobe fails closed.
  const wardrobe = await db.doc(`wardrobes/${uid}`).get();
  let entitlements: string[];
  try {
    entitlements = readWardrobeState(wardrobe.exists ? wardrobe.data() : undefined).entitlements;
  } catch {
    throw new VendorError('unavailable');
  }
  return buildCatalog(user.data()!, command.vendorId, nowMs, entitlements);
}

/**
 * Medium / Heavy Buddy Unit purchase. The Holos spend and the tier increment are one update in one
 * transaction with the receipt at vendorPurchases/{uid}/receipts/{requestId} (server-only, outside the
 * client-writable users/{uid} subcollections). A retry of the same requestId replays the stored reply
 * (alreadyProcessed: true) and never buys twice; the same requestId for another tier is sequence_conflict.
 * "Not enough Holos." writes nothing (no receipt), so the same request can succeed later.
 */
export async function transactBuddyUnitPurchase(db: Firestore, uid: string, raw: unknown): Promise<BuddyPurchaseReply> {
  const command = validateBuddyPurchase(raw);
  const userRef = db.doc(`users/${uid}`);
  const receiptRef = db.doc(`vendorPurchases/${uid}/receipts/${command.requestId}`);
  return db.runTransaction(async tx => {
    const user = await tx.get(userRef);
    if (!user.exists) throw new VendorError('unavailable');
    const receipt = await tx.get(receiptRef);
    if (receipt.exists) {
      const stored = receipt.data() as { tierId: string; reply: BuddyPurchaseReply };
      if (stored.tierId !== command.tierId) throw new VendorError('sequence_conflict');
      return { ...stored.reply, alreadyProcessed: true };
    }
    const r = buildBuddyUnitPurchase(user.data()!, command);
    // onboarding-host-1 (#72.3–#72.5): the first vendor purchase completes the market beat.
    tx.update(userRef, { ...r.updates, ...onboardingAfterEvent(user.data()!, 'vendor_purchase', Date.now()) });
    tx.create(receiptRef, { tierId: command.tierId, reply: r.reply });
    return r.reply;
  });
}
