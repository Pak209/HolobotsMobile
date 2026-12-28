// The edge fights of duel-rules-10 as data (see scripts/write-rules10-edge-vectors.mjs).
import { F } from './fight-replay-helpers.mjs';
import { createRequire } from 'node:module';
import { readVector } from './rules10-vectors.mjs';
const issued = createRequire(import.meta.url)('../../lib/lib/rules10Issue.js');

const { Press } = F, G = 1, L = [1, 0, Press.Light], H = [1, 0, Press.Heavy], wait = (n) => [n, 0, 0], guard = (n) => [n, G, 0];
const dash = (x) => ({ press: Press.Dash, step: [x, 0] });
const STAND = { gap: 1400 }, ROCK = { ...STAND, chinPm: 1 };   // chin 1: any clean hit rocks
export const EDGES = [
  { name: 'w01-jab-guard-jab', about: "GUARD tapped in one's own recovery does not end it", set: STAND,
    sides: [[L, wait(6), guard(1), wait(2), L], [wait(7), guard(60)]] },
  { name: 'w02-slip-by-distance', about: 'a late dodge back that also leaves the reach is a SLIP', set: { gap: 4600 }, sides: [[H], [wait(10), { press: Press.Step }]] },
  { name: 'w02b-no-slip-from-afar', about: 'the same dodge from a strike that would never have reached is no SLIP', set: { gap: 6000 }, sides: [[H], [wait(10), { press: Press.Step }]] },
  { name: 'w03-guard-broken-while-rocked', about: 'a guard that breaks while rocked staggers, it is not the finish', set: { ...ROCK, sta1: 90 }, sides: [[L, wait(14), H], [wait(22), guard(20)]] },
  { name: 'w04-drum-guard-in-stun', about: 'GUARD drummed in a stun is a block, not a PARRY', set: STAND, sides: [[L, wait(14), L], [wait(8), guard(1), wait(3), guard(1), wait(3), guard(20)]] },
  { name: 'w05-hurt-entry', about: 'a third of the health and a row that adds health: both in proportion', set: { ...STAND, hurt0: true, hpPm0: 1350 }, sides: [[L], [L]] },
  { name: 'w06-both-rocked', about: 'both rocked in one tick, both HEAVY presses refused, both rocks run out together', set: ROCK, sides: [[L, wait(8), H], [L, wait(8), H]] },
  { name: 'w07-both-out', about: 'both out in one tick: a draw', set: { ...STAND, hp0: 1, hp1: 1 }, sides: [[L], [L]] },
  { name: 'w08a-swap-on-contact', about: 'a swap on the contact tick: the strike meets the shield', set: { ...ROCK, bench1: true }, sides: [[L], [wait(6), { deploy: 1 }]] },
  { name: 'w08b-swap-one-tick-late', about: 'a swap one tick later is refused: rocked', set: { ...ROCK, bench1: true }, sides: [[L], [wait(7), { deploy: 1 }]] },
  { name: 'w09a-guard-at-14', about: 'the guard was down for 14 ticks: a block', set: STAND, sides: [[wait(12), L], [wait(14), guard(20)]] },
  { name: 'w09b-guard-at-15', about: 'the guard was down for 15 ticks: a PARRY', set: STAND, sides: [[wait(12), L], [wait(15), guard(20)]] },
  { name: 'w10-empty-log', about: 'nobody presses anything, seven metres apart: the end by time', set: { gap: 7000 }, sides: [[], []] },
  { name: 'w11-finish-at-the-wall', about: 'HEAVY inside CLOSE at a rocked rival is the finish, not the shove', set: { at: [4500, 5700], chinPm: 1 }, sides: [[L, wait(14), H], []] },
  { name: 'w12-homing-dash-after-a-hit', about: 'DASH without a direction at a staggered rival is the forward dash', set: STAND,
    sides: [[L, wait(6), ...Array.from({ length: 30 }, () => ({ press: Press.Dash }))], [wait(7), guard(60)]] },
  { name: 'w13-strong-light', about: 'a LIGHT so strong that it is a hard hit pushes like one and stuns like a LIGHT', set: { ...STAND, attack0: 2 }, sides: [[L], [wait(7), guard(40)]] },
  { name: 'w14-after-a-broken-guard', about: 'a guard breaks while rocked, then dash and HEAVY: he is free after six ticks and slips the HEAVY', set: { ...ROCK, sta1: 90 },
    sides: [[L, wait(14), H, wait(15), dash(127), wait(7), H], [wait(22), guard(10), wait(18), { press: Press.Step }]] },
  { name: 'w15-getting-up', about: 'launched by a counter HEAVY; the HEAVY that waits for him to get up passes through, he guards from his first free tick', set: { ...STAND, row1: { chinPm: 1200, hpPm: 1150 } },
    sides: [[wait(4), H, wait(32), H], [wait(5), H, wait(15), guard(60)]] },
  { name: 'w16-dive-at-a-rocked-rival', about: 'a dive at a rocked rival comes down over fifteen ticks', set: { ...ROCK, gap: 3000 }, sides: [[L, wait(14), { press: Press.Jump }, wait(4), H], []] },
  { name: 'w17-homing-dash-in-reach', about: 'a homing dash started in reach lands after six ticks', set: STAND, sides: [[{ press: Press.Dash }], [wait(2), guard(20)]] },
  { name: 'w18-jump-while-rocked', about: 'JUMP while rocked is refused', set: ROCK, sides: [[L], [wait(19), { press: Press.Jump }]] },
  { name: 'w19-heavy-dash-heavy', about: 'two HEAVY hits rock an equal', set: { gap: 3000 }, sides: [[H, wait(15), dash(127), wait(7), H], [wait(16), guard(60)]] },
  { name: 'w20-swap-while-open', about: 'a swap in the recovery of one\'s own blocked HEAVY is refused; free again it is allowed', set: { ...STAND, bench1: true },
    sides: [[guard(30)], [H, wait(16), { deploy: 1 }, wait(16), { deploy: 1 }]] },
];

const KEYS = ['moveX', 'moveZ', 'guard', 'press', 'stepX', 'stepZ', 'specialTier', 'deploy', 'target'];
const run = (r) => (Array.isArray(r) ? [r[0], 0, 0, r[1], r[2], 0, 0, 0, 255, 255] : [1, 0, 0, 0, r.press ?? 0, r.step?.[0] ?? 0, r.step?.[1] ?? 0, 0, r.deploy ?? 255, 255]);
/** The vector (without `expect`) of an edge. */
export function edgeVector({ name, about, set, sides }) {
  const v00 = readVector('v00-idle.json'), doc = structuredClone(v00.rulesDoc9), ace = doc.fighters[0];
  // the numbers a rules-10 issue sets (lib/rules10Issue), always the current ones
  Object.assign(doc.rules, issued.RULES10_GLOBALS); Object.assign(doc.tempo, issued.RULES10_TEMPO); Object.assign(doc.pace, issued.RULES10_PACE); Object.assign(doc.phase, issued.RULES10_PHASE);
  ace.runMmPerSec = Math.floor(ace.runMmPerSec * issued.RULES10_RUN_PM / 1000); Object.assign(doc.attrs, issued.RULES10_ATTRS);
  const half = Math.trunc(set.gap / 2), xs = set.at ?? [-half, set.gap - half];
  const fighter = (id, side, extra = {}) => ({ ...ace, id, side, startXMm: xs[side], ...extra });
  doc.fighters = [
    fighter('ace', 0, { ...(set.hurt0 ? { hp: Math.trunc(ace.maxHp / 3) } : {}), ...(set.hp0 ? { hp: set.hp0 } : {}), ...(set.attack0 ? { attack: ace.attack * set.attack0 } : {}) }),
    fighter('cpu-ace', 1, { ...(set.hp1 ? { hp: set.hp1 } : {}), ...(set.sta1 ? { startStaminaPm: set.sta1 } : {}) }),
    ...(set.bench1 ? [fighter('cpu-wolf', 1)] : []),
  ];
  const rows = doc.fighters.map(() => F.neutralKoRow());
  if (set.hpPm0) rows[0].hpPm = set.hpPm0;
  Object.assign(rows[1], set.row1);
  return { name, about, rulesId: 'duel-rules-10', seed: '47'.repeat(32), rulesDoc9: doc, issue10: v00.issue10, ko: { ...v00.ko, ...(set.chinPm ? { chinPm: set.chinPm } : {}) }, rows,
    inputKeys: KEYS, inputs: sides.map((s) => s.map(run)) };
}
