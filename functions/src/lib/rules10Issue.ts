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
import type { FightAttrRules, FightPaceRules, FightPhaseRules, FightRulesValues, FightTempoKeys } from "../sim/fight/rules";
import { FightKoRow, neutralKoRow, RULES_SCHEMA_10 } from "../sim/fight/rules";
import type { FightKoLayer } from "../sim/fight/koBrain";
import { DUEL_LESSONS_ALL, DuelLesson, isRules10Id } from "../sim/fight/rules10";
import { RANKS } from "../sim/fight/profiles";
import type { FightProfile } from "../sim/fight/contracts";

export const RULES_10_FLAG = "HOLOCITY_RULES_10";
/** The host switch, default off. */
export function rules10Enabled(env: Record<string, string | undefined> = process.env): boolean { return env[RULES_10_FLAG] === "1"; }
/** True when this ask is to be answered with duel-rules-10 now. */
export function rules10Granted(ask: unknown, env: Record<string, string | undefined> = process.env): boolean {
  return ask === RULES_SCHEMA_10 && rules10Enabled(env);
}
/**
 * Why an issue that asks for duel-rules-10 cannot have it: the app gets that duel or the refusal `live_unavailable` with this reason, never an
 * older live duel or a second choice named beside the ask. Null = it can, or the ask is another one. `live` = this host issues input-log
 * fights now and the request declares them; chase + attrs = the blocks below duel-rules-10. A host asks it before it reads into or writes
 * anything, so today's request on the same press finds the account as it was. An expedition does not: its fights stay on duel-rules-9.
 */
export type Rules10Refusal = "rules_10_off" | "replay_off";
export function rules10Refusal(ask: unknown, host: { live: boolean; chase: boolean; attrs: boolean }, env: Record<string, string | undefined> = process.env): Rules10Refusal | null {
  if (ask !== RULES_SCHEMA_10) return null;
  return !rules10Enabled(env) ? "rules_10_off" : host.live && host.chase && host.attrs ? null : "replay_off";
}

/** The ask for a pilot's first duel as a live one (the rival host's issue only): duel-rules-10 against the calm partner
 * (sim/fight/calmPartner.ts) while that duel is still before him, else the ordinary duel-rules-10 issue. An unknown ask to every other host, and
 * to this one while the switch is off. */
export const CALM_FIRST_DUEL_ASK = "duel-rules-10-calm";
/** The calm partner lasts three times as long as a first-rank rival: a player who only strikes still sees his slow strike first. */
export const RULES10_CALM_HP_PM = 3000;

/** The duel-rules-3 globals a duel-rules-10 issue sets; every other number is the duel-rules-9 live issue's. */
export const RULES10_GLOBALS: Readonly<Partial<FightRulesValues>> = Object.freeze({
  // a parried strike leaves its fighter open 16 ticks longer: long enough for a person's counter
  hpScaleLights: 12, perfectGuardTicks: 7, counterWindowTicks: 24, perfectRecoveryExtraTicks: 16,
  // the tempo: breath comes back sooner and also up close, strikes cost a little less, less time between two strikes. The wind-ups stay.
  regenOutPmPerSec: 300, regenEdgePmPerSec: 220, regenExchangePmPerSec: 110, regenClosePmPerSec: 90, regenDelayTicks: 6,
  costLightPm: 75, costHeavyPm: 170, recoveryLightTicks: 7, recoveryHeavyTicks: 11, blockedRecoveryMinTicks: 15,
  // a hard hit throws the rival further back
  knockbackMm: 1500,
});
/** The tempo switch a duel-rules-10 issue sets: a held GUARD does not end the fighter's own recovery after a hit. */
export const RULES10_TEMPO: Readonly<Pick<FightTempoKeys, "cancelGuard">> = Object.freeze({ cancelGuard: 0 });
/** The dash a duel-rules-10 issue sets: a LIGHT comes out of a ground dash from tick 8; a launched fighter is back on its feet sooner.
 * Sideways both go at 800 of the run (550 in duel-rules-9): a fight that moves round the ring, not on one spot. Back stays at 450: that is all the backpedal clips carry. */
export const RULES10_PACE: Readonly<Partial<FightPaceRules>> = Object.freeze({ strafeFloorPm: 800, dashCancelTick: 8, launchTicks: 16, launchMm: 1400, knockdownTicks: 12, getupTicks: 8 });
/** The FIELD / DUEL shifts of a duel-rules-10 issue: about three in a fight, each from strikes that land (a launch or a SPECIAL alone, a HEAVY and
 * one more hit, four LIGHTs), never from the clock. */
export const RULES10_PHASE: Readonly<Partial<FightPhaseRules>> = Object.freeze({ meterTarget: 4, meterHoming: 2, fieldStallTicks: 100000 });
/** Everybody runs this much faster (per mille). */
export const RULES10_RUN_PM = 1200;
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
  { chinPm: 1300, powerPm: 1000, takePm: 200, tankLossPm: 400, flashProof: 1, hpPm: 1550 },
  { chinPm: 1300, powerPm: 1000, takePm: 600, tankLossPm: 840, flashProof: 1, hpPm: 1480 },
  { chinPm: 1250, powerPm: 1000, takePm: 900, tankLossPm: 1000, flashProof: 1, hpPm: 1420 },
  { ...neutralKoRow(), hpPm: 1200 },
  { ...neutralKoRow(), hpPm: 1150 },
]);
export const RULES10_CPU: readonly Readonly<FightKoRow>[] = Object.freeze([
  { ...neutralKoRow(), chinPm: 750, powerPm: 800 },
  { ...neutralKoRow(), chinPm: 800, powerPm: 900 },
  { ...neutralKoRow(), chinPm: 1050, powerPm: 1000, hpPm: 1100 },
  { ...neutralKoRow(), chinPm: 1150, powerPm: 1100, hpPm: 1150 },
  { ...neutralKoRow(), chinPm: 1200, powerPm: 1100, hpPm: 1150 },
  { ...neutralKoRow(), chinPm: 1350, powerPm: 1080, hpPm: 1200 },
]);
/** The CPU's rates, by rank (basis points), and the breath it takes before it goes for the finish (ticks): a new pilot has time to see that
 * he is rocked and to answer; the last rank goes at once. closeBps: on its way in it dashes instead of walking.
 * habitBps: how surely it answers a string that comes again and again. */
export const RULES10_CPU_RATES: readonly Readonly<FightKoLayer>[] = Object.freeze([
  { finishBps: 1000, guardBps: 4500, slipBps: 300, pressBps: 0, breathTicks: 36, closeBps: 10000, habitBps: 0 },
  { finishBps: 2000, guardBps: 5500, slipBps: 800, pressBps: 3000, breathTicks: 36, closeBps: 10000, habitBps: 3000 },
  { finishBps: 2500, guardBps: 6500, slipBps: 1500, pressBps: 4500, breathTicks: 30, closeBps: 10000, habitBps: 9000 },
  { finishBps: 3000, guardBps: 7500, slipBps: 2200, pressBps: 6000, breathTicks: 15, closeBps: 10000, habitBps: 9500 },
  { finishBps: 8500, guardBps: 8500, slipBps: 3000, pressBps: 7500, breathTicks: 15, closeBps: 10000, habitBps: 10000 },
  { finishBps: 9500, guardBps: 9000, slipBps: 3800, pressBps: 8500, breathTicks: 0, closeBps: 10000, habitBps: 10000 },
]);

/** How the CPU's own style (its issued profile) is driven by rank, per mille of the style's number: it goes in more often, strings more, looks for a
 * slow strike more in the middle ranks and hides it at the top. All ranks: it dashes in more, guards a little less, needs less breath to
 * go in and breaks off only when spent. Between two exchanges he goes round the player as fast as he can, whatever his style. */
export const RULES10_DRIVE: readonly Readonly<{ aggressionPmPerSec: number; chainMeanMilli: number; heavyRatioPm: number }>[] = Object.freeze([
  { aggressionPmPerSec: 1100, chainMeanMilli: 1000, heavyRatioPm: 1000 },
  { aggressionPmPerSec: 1400, chainMeanMilli: 1000, heavyRatioPm: 1300 },
  { aggressionPmPerSec: 1500, chainMeanMilli: 1100, heavyRatioPm: 1500 },
  { aggressionPmPerSec: 1600, chainMeanMilli: 1200, heavyRatioPm: 1500 },
  { aggressionPmPerSec: 1750, chainMeanMilli: 1300, heavyRatioPm: 700 },
  { aggressionPmPerSec: 1160, chainMeanMilli: 1300, heavyRatioPm: 350 },   // 1450 before he circled: the faster feet made him harder
]);
const DRIVE_BURST_PM = 1500, DRIVE_ENGAGE_PM = 600, DRIVE_BREAK_AT_PM = 250, DRIVE_GUARD_PM = 850, DRIVE_CIRCLE_PM = 1000;
export function rules10Profile(profile: FightProfile, rank: string): FightProfile {
  const d = RULES10_DRIVE[rankIndex(rank)], of = (v: number, pm: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor((v * pm) / 1000)));
  return { ...profile, aggressionPmPerSec: of(profile.aggressionPmPerSec, d.aggressionPmPerSec, 0, 1000), chainMeanMilli: of(profile.chainMeanMilli, d.chainMeanMilli, 1000, 6000),
    heavyRatioPm: of(profile.heavyRatioPm, d.heavyRatioPm, 0, 1000), burstInPm: of(profile.burstInPm, DRIVE_BURST_PM, 0, 1000),
    engageMinStaminaPm: of(profile.engageMinStaminaPm, DRIVE_ENGAGE_PM, 300, 1000), breakAtStaminaPm: DRIVE_BREAK_AT_PM,
    guardRatePm: of(profile.guardRatePm, DRIVE_GUARD_PM, 0, 1000), circleBiasPm: DRIVE_CIRCLE_PM };
}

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
