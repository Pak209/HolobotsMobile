/**
 * The numbers of a part on its vendor-3 listing. Five more `details` strings on every listing of kind "part": boostAttack,
 * boostDefense, boostSpeed, boostSpecial and boostHealth, from lib/partStats.ts partBoostsFor for the very part the purchase
 * grants (economy.ts getMarketplacePartOffer), the one table the fights read. The duel has no SPECIAL stat yet (partStats.ts),
 * so boostSpecial names the part's number and not an effect in a fight. Decimal strings, as `healFraction` on the healing
 * listings. "0" is said too, so a client can tell "adds nothing" from "not told". No price, stock, tier or balance number
 * changes, and every other listing is the same object as before.
 *
 * Applied in vendorStore.readVendorCatalog, not in buildCatalog: desktop-items-2 (lib/desktopItems.ts) is built from buildCatalog
 * and its stored receipts stay as they are. Pure module.
 */
import { getMarketplacePartOffer } from '../lib/economy';
import { FightPartSlot, PART_SLOTS, partBoostsFor } from '../lib/partStats';

type PartListing = { listingId: string; kind: string; details: object };

/** The five strings for one listing id, or null for an id or a slot the part table does not know (then nothing is added). */
export function partBoostDetails(listingId: string): Record<string, string> | null {
  const offer = getMarketplacePartOffer(listingId);
  if (!offer || !PART_SLOTS.some((slot) => slot === offer.slot)) return null;
  const b = partBoostsFor(offer.slot as FightPartSlot, { name: offer.name, rarity: offer.rarity });
  return { boostAttack: String(b.attack), boostDefense: String(b.defense), boostSpeed: String(b.speed), boostSpecial: String(b.special), boostHealth: String(b.hp) };
}

/** The catalog reply with the five strings on its part listings. A catalog without a part listing is returned itself, unchanged. */
export function withPartBoosts<T extends { listings: readonly PartListing[] }>(catalog: T): T {
  if (!catalog.listings.some((l) => l.kind === 'part')) return catalog;
  const listings = catalog.listings.map((l) => {
    const boosts = l.kind === 'part' ? partBoostDetails(l.listingId) : null;
    return boosts ? { ...l, details: { ...l.details, ...boosts } } : l;
  });
  return { ...catalog, listings };
}
