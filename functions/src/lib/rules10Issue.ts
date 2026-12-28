/**
 * duel-rules-10 issue plumbing ("read, breathe, knock out"): what the hosts add to a duel-rules-9 issue, as data.
 *  - the ask `fightRules: 'duel-rules-10'` implies the -9 / -8 / -7 / -6 asks (lib/rules9Issue), so every host accepts it; it is answered
 *    with duel-rules-10 only while HOLOCITY_RULES_10 is exactly "1", else with exactly the issue a duel-rules-9 ask gets;
 *  - the ko block at its defaults with one row per fighter = the Holobot's style x the lesson column of the CPU's rank;
 *  - the CPU's rates by rank, the teaching beat, the account's lesson bits.
 * Health is one unit for everybody (RULES10_GLOBALS.hpScaleLights clean lights): the rank tables that stretch a fight to a length are not
 * applied. Rank lives in the rows and in the CPU.
 *
 * Pure module: no firebase imports.
 */
import type { FightAttrRules, FightPaceRules, FightRulesValues, FightTempoKeys } from "../sim/fight/rules";
import { FightKoRow, neutralKoRow, RULES_SCHEMA_10 } from "../sim/fight/rules";
import type { FightKoLayer } from "../sim/fight/koBrain";
import { DUEL_LESSONS_ALL, DuelLesson, isRules10Id } from "../sim/fight/rules10";
import { RANKS } from "../sim/fight/profiles";

export const RULES_10_FLAG = "HOLOCITY_RULES_10";
/** The host switch, default off. */
export function rules10Enabled(env: Record<string, string | undefined> = process.env): boolean { return env[RULES_10_FLAG] === "1"; }
/** True when this ask is to be answered with duel-rules-10 now. */
export function rules10Granted(ask: unknown, env: Record<string, string | undefined> = process.env): boolean {
  return ask === RULES_SCHEMA_10 && rules10Enabled(env);
}

/** The duel-rules-3 globals a duel-rules-10 issue sets; every other number is the duel-rules-9 live issue's. */
export const RULES10_GLOBALS: Readonly<Pick<FightRulesValues, "hpScaleLights" | "perfectGuardTicks" | "counterWindowTicks" | "perfectRecoveryExtraTicks">> =
  // a parried strike leaves its fighter open 16 ticks longer: long enough for a person's counter
  Object.freeze({ hpScaleLights: 12, perfectGuardTicks: 7, counterWindowTicks: 24, perfectRecoveryExtraTicks: 16 });
/** The tempo switch a duel-rules-10 issue sets: a held GUARD does not end the fighter's own recovery after a hit. */
export const RULES10_TEMPO: Readonly<Pick<FightTempoKeys, "cancelGuard">> = Object.freeze({ cancelGuard: 0 });
/** The dash a duel-rules-10 issue sets: a LIGHT comes out of a ground dash from tick 8. */
export const RULES10_PACE: Readonly<Pick<FightPaceRules, "dashCancelTick">> = Object.freeze({ dashCancelTick: 8 });
/** The full SPECIAL of a duel-rules-10 issue winds up as long as any other (15 ticks): a rocked fighter can see it coming. */
export const RULES10_ATTRS: Readonly<Pick<FightAttrRules, "finisherTempoCutTicks">> = Object.freeze({ finisherTempoCutTicks: 0 });

/** Style by Holobot (per mille): the shock it can take, the shock it deals. A beast or an unknown id is neutral. */
export const RULES10_STYLE: Readonly<Record<string, { chinPm: number; powerPm: number }>> = Object.freeze({
  ace: { chinPm: 1000, powerPm: 1000 }, wolf: { chinPm: 950, powerPm: 1050 }, gama: { chinPm: 1150, powerPm: 950 }, hare: { chinPm: 850, powerPm: 950 },
  ken: { chinPm: 1000, powerPm: 1100 }, kuma: { chinPm: 1200, powerPm: 1100 }, kurai: { chinPm: 900, powerPm: 1100 }, era: { chinPm: 900, powerPm: 1000 },
  shadow: { chinPm: 850, powerPm: 1200 }, tora: { chinPm: 950, powerPm: 1150 }, tsuin: { chinPm: 1000, powerPm: 950 }, wake: { chinPm: 1200, powerPm: 1050 },
  jusan: { chinPm: 1050, powerPm: 1050 },
});

/** The lesson curve, by CPU rank (Rookie .. Legendary): the early ranks forgive, the last two do not. `you` = the player's rows. */
export const RULES10_YOU: readonly Readonly<FightKoRow>[] = Object.freeze([
  { chinPm: 1400, powerPm: 1000, takePm: 0, tankLossPm: 250, flashProof: 1, hpPm: 1350 },
  { chinPm: 1300, powerPm: 1000, takePm: 200, tankLossPm: 400, flashProof: 1, hpPm: 1350 },
  { chinPm: 1300, powerPm: 1000, takePm: 400, tankLossPm: 600, flashProof: 1, hpPm: 1200 },
  { chinPm: 1250, powerPm: 1000, takePm: 600, tankLossPm: 800, flashProof: 1, hpPm: 1100 },
  neutralKoRow(),
  neutralKoRow(),
]);
export const RULES10_CPU: readonly Readonly<FightKoRow>[] = Object.freeze([
  { ...neutralKoRow(), chinPm: 750, powerPm: 800 },
  { ...neutralKoRow(), chinPm: 800, powerPm: 900 },
  { ...neutralKoRow(), chinPm: 1050, powerPm: 1000, hpPm: 1100 },
  { ...neutralKoRow(), chinPm: 1150, powerPm: 1100, hpPm: 1150 },
  { ...neutralKoRow(), chinPm: 1200, powerPm: 1100, hpPm: 1150 },
  { ...neutralKoRow(), chinPm: 1350, powerPm: 1350, hpPm: 1200 },
]);
/** The CPU's rates, by rank (basis points), and the breath it takes before it goes for the finish (ticks): a new pilot has time to see that
 * he is rocked and to answer; the last two ranks go at once. */
export const RULES10_CPU_RATES: readonly Readonly<FightKoLayer>[] = Object.freeze([
  { finishBps: 1000, guardBps: 4500, slipBps: 300, pressBps: 0, breathTicks: 36 },
  { finishBps: 2000, guardBps: 5500, slipBps: 800, pressBps: 3000, breathTicks: 36 },
  { finishBps: 2500, guardBps: 6500, slipBps: 1500, pressBps: 4500, breathTicks: 30 },
  { finishBps: 3000, guardBps: 7500, slipBps: 2200, pressBps: 6000, breathTicks: 15 },
  { finishBps: 8500, guardBps: 8500, slipBps: 3000, pressBps: 7500, breathTicks: 0 },
  { finishBps: 9500, guardBps: 9000, slipBps: 3800, pressBps: 8500, breathTicks: 0 },
]);

/** The rank's column; an unknown rank reads as the first. */
const rankIndex = (rank: string): number => Math.max(0, (RANKS as readonly string[]).findIndex((r) => r.toLowerCase() === rank.toLowerCase()));

/** One row per fighter. `lessons` false = two players' Holobots: style only, every lesson column neutral. */
export function rules10Rows(fighters: readonly { side: number; holobotId: string }[], rank: string, lessons = true): FightKoRow[] {
  const i = rankIndex(rank);
  return fighters.map(({ side, holobotId }) => {
    const lesson = !lessons ? neutralKoRow() : side === 0 ? RULES10_YOU[i] : RULES10_CPU[i];
    const style = Object.hasOwn(RULES10_STYLE, holobotId) ? RULES10_STYLE[holobotId] : neutralKoRow();
    return { ...lesson, chinPm: Math.floor((style.chinPm * lesson.chinPm) / 1000), powerPm: Math.floor((style.powerPm * lesson.powerPm) / 1000) };
  });
}

/** The CPU block's rules-10 fields. The teaching beat runs against a first-rank CPU until the account has guarded late once. */
export function rules10Cpu(rank: string, lessonBits: number, lessons = true): { ko: FightKoLayer; lesson: 0 | 1 } {
  const i = rankIndex(rank);
  return { ko: { ...RULES10_CPU_RATES[i] }, lesson: lessons && i === 0 && (lessonBits & DuelLesson.Guard) === 0 ? 1 : 0 };
}

/** users/{uid}.duelLessons: the lessons shown so far (DuelLesson bits). Not in the Firestore rules' client-writable keys: server only. */
export const DUEL_LESSONS_FIELD = "duelLessons";
/** Missing or malformed = none shown yet. */
export function duelLessonsOf(profile: Record<string, unknown>): number {
  const raw = profile[DUEL_LESSONS_FIELD];
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 && raw <= DUEL_LESSONS_ALL ? raw : 0;
}
/** The profile update after a verified fight that showed `bits`; empty when nothing is new (always on an older rules version). */
export function duelLessonUpdates(profile: Record<string, unknown>, bits: number | undefined): Record<string, number> {
  const had = duelLessonsOf(profile), all = had | ((bits ?? 0) & DUEL_LESSONS_ALL);
  return all === had ? {} : { [DUEL_LESSONS_FIELD]: all };
}

/** What a host adds to buildFightReplayIssue for a granted duel-rules-10 ask. */
export function rules10Input(profile: Record<string, unknown>): { knockout: true; lessonBits: number } {
  return { knockout: true, lessonBits: duelLessonsOf(profile) };
}

/** How soon after its start a verified live win may settle: duel-rules-10 has no shortest win (a knockout may come at any moment); every
 * older version keeps the host's floor. `rulesId` is the stored issue's, never the client's. */
export function liveWinFloorMs(rulesId: string, floorMs: number): number { return isRules10Id(rulesId) ? 0 : floorMs; }
