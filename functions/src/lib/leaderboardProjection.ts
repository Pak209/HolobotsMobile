/**
 * The public /leaderboard/{uid} projection of a users/{uid} document: written by
 * the mirrorLeaderboardEntry trigger and scripts/backfill-leaderboard.mjs.
 *
 * Pure module: no firebase imports, safe to import from tests.
 */
import { computeLeaderboardScore } from "./progression";

export type LeaderboardEntry = {
  username: string;
  leaderboardScore: number;
  wins: number;
  prestigeCount: number;
  highestHolobotLevel: number;
  syncRank: string;
  genesisBadge: boolean;
};

const EMAIL_TOKEN = /\S*@\S*/g;
/** A name without its address-like tokens (any token with an "@"), spaces collapsed; "" when nothing else is left. */
export function withoutAddresses(name: string): string {
  return name.replace(EMAIL_TOKEN, " ").replace(/\s+/g, " ").trim();
}
/** Whole words that no public name may hold. A short start, in English only. */
const BLOCKED_WORDS = new Set(["fuck", "fucker", "fucking", "shit", "cunt", "bitch", "whore", "slut", "rape", "rapist", "porn", "nazi", "hitler"]);
const LOOKALIKES: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };
const ACCENTS = new RegExp("\\p{M}", "gu");
/** Whole words only, so Scunthorpe and grape stay. Also reads f.u.c.k, Sh1t and stretched letters. */
export function hasBlockedWord(name: string): boolean {
  const plain = name.normalize("NFKD").replace(ACCENTS, "").toLowerCase().replace(/[013457@$!]/g, (sign) => LOOKALIKES[sign]);
  const words = plain.split(/[^a-z]+/).filter(Boolean);
  if (words.length > 2 && words.every((word) => word.length === 1)) words.push(words.join(""));
  return words.some((word) => [word, word.replace(/s$/, ""), word.replace(/(.)\1+/g, "$1")].some((form) => BLOCKED_WORDS.has(form)));
}
/** What other pilots may read of a name: no address, no blocked word. "" when nothing may be shown. */
export function showableName(name: string): string {
  const shown = withoutAddresses(name);
  return hasBlockedWord(shown) ? "" : shown;
}
/** leaderboard-no-email-1 (QA retest 2026-11-12): the public board shows a display name only, never an email. Any token with
 * an "@" is dropped ("LIVEPILOT1 live-1@pilot.test" -> "LIVEPILOT1"); nothing left reads "Unnamed pilot". No username keeps
 * the old pilot_<uid8> fallback. */
export function publicPilotName(raw: unknown, uid: string): string {
  const name = typeof raw === "string" ? raw : raw == null ? "" : String(raw);
  if (!name.trim()) return `pilot_${uid.slice(0, 8)}`;
  return showableName(name) || "Unnamed pilot";
}

export function projectLeaderboardEntry(uid: string, data: Record<string, unknown>): LeaderboardEntry {
  const holobots = Array.isArray(data.holobots) ? (data.holobots as Array<Record<string, unknown>>) : [];
  const highestHolobotLevel = holobots.reduce(
    (highest, holobot) => Math.max(highest, Number(holobot?.level || 0)),
    0,
  );

  return {
    username: publicPilotName(data.username, uid),
    // holobots-write-lockdown-1: recomputed from the server-owned inputs instead of
    // trusting the stored users/{uid}.leaderboardScore (client-writable until this
    // lane, so a legacy tampered value would otherwise keep ranking).
    leaderboardScore: computeLeaderboardScore({
      holobots,
      prestigeCount: Number(data.prestigeCount || 0),
      seasonSyncPoints: Number(data.seasonSyncPoints || 0),
      wins: Number(data.wins || 0),
    }),
    wins: Number(data.wins || 0),
    prestigeCount: Number(data.prestigeCount || 0),
    highestHolobotLevel,
    syncRank: String(data.syncRank || "Rookie"),
    genesisBadge: Boolean(data.genesisBadge),
  };
}
