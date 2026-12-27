// duel-rules-10 test vectors (scripts/fixtures/duel-rules-10/v*.json): a whole fight as data (the rules document, the ko block and its
// rows, the seed, both sides' inputs), so a core replays one without a brain. The digest is SHA-256 over int32 little-endian: tick,
// winner, ended, koBy, then per roster member in rules array order hp, maxHp, sta, x, z, action, guard, sync, ko and KO_FIGHTER_FIELDS.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { F } from './fight-replay-helpers.mjs';
const { RULES10_CPU_RATES } = createRequire(import.meta.url)('../../lib/lib/rules10Issue.js');

const DIR = new URL('../fixtures/duel-rules-10/', import.meta.url);
const KEYS = ['moveX', 'moveZ', 'guard', 'press', 'stepX', 'stepZ', 'specialTier', 'deploy', 'target'];
const KO_BY = ['', 'damage', 'finish', 'flash'];
export const vectorNames = () => readdirSync(DIR).filter((f) => /^[vw]\d\d[a-z]?-.*\.json$/.test(f)).sort();
export const readVector = (file) => JSON.parse(readFileSync(new URL(file, DIR), 'utf8'));

const members = (core) => { const at = [0, 0]; return core.rules.fighters.map((d) => core.roster[d.side][at[d.side]++]); };
export function digest(core) {
  const xs = [core.tick, core.winner, core.ended ? 1 : 0, core.koBy];
  for (const m of members(core)) for (const k of ['hp', 'maxHp', 'sta', 'x', 'z', 'action', 'guard', 'sync', 'ko', ...F.KO_FIGHTER_FIELDS]) xs.push(Number(m[k]));
  const b = Buffer.alloc(xs.length * 4);
  xs.forEach((x, i) => b.writeInt32LE(x | 0, i * 4));
  return createHash('sha256').update(b).digest('hex');
}
const expand = (runs) => runs.flatMap(([n, ...r]) => Array.from({ length: n }, () => Object.fromEntries(KEYS.map((k, i) => [k, k === 'guard' ? r[i] === 1 : r[i]]))));

/** The rules of a vector as the core takes them. */
export function vectorRules(v) {
  const doc = F.rulesDocFromJson(v.rulesDoc9);
  return { ...doc, rules: { ...doc.rules, ...v.issue10 }, tempo: { ...doc.tempo, ko: { ...v.ko, rows: v.rows } } };
}
/** Replays a vector from its data alone; the shape is the vector's `expect`. */
export function replayVector(v, { hashAt } = {}) {
  const { rules, chase, attrs, tempo } = vectorRules(v), logs = v.inputs.map(expand), marks = [], K = F.EventKind;
  const events = { rocked: 0, rockEnd: [0, 0, 0, 0], slip: 0, koBlow: [0, 0, 0], deny15: 0, deny16: 0, swaps: 0, forcedSwaps: 0 };
  const side = (s) => ({ inputs: { read: (t) => logs[s][t] ?? F.idleInput() } });
  const res = F.runFight(rules, v.seed, side(0), side(1), { chase, attrs, tempo, hashAt, onTick: (t, _i, c) => { if (t % 60 === 0) marks.push([t, digest(c)]); } });
  for (const e of res.events) {
    if (e.kind === K.Rocked) events.rocked++;
    else if (e.kind === K.RockEnd) events.rockEnd[e.value]++;
    else if (e.kind === K.Slip) events.slip++;
    else if (e.kind === K.KoBlow) events.koBlow[e.value]++;
    else if (e.kind === K.Denied && e.value === F.Deny.Rocked) events.deny15++;
    else if (e.kind === K.Denied && e.value === F.Deny.RockedSwap) events.deny16++;
    else if (e.kind === K.Swap) events.swaps++;
    else if (e.kind === K.ForcedSwap) events.forcedSwaps++;
  }
  const fighters = members(res.core).map((m) => ({ id: m.def.id, side: m.def.side, hp: m.hp, maxHp: m.maxHp, sta: m.sta, staMax: m.staMax, shock: m.shock, rocks: m.rocks, chinMulPm: m.chinMulPm, ko: m.ko }));
  return { result: res, out: { endTick: res.endTick, winner: res.winner, reason: res.reason, koBy: KO_BY[res.core.koBy], fighters, events, digest: digest(res.core), marks } };
}

/** One side driven by the rules-10 CPU at `rank`, as a plain list of inputs (the recorded side never draws). */
export function koPlayer(issue, id, rank) {
  const { rules, chase, attrs, tempo } = F.rulesDocFromJson(issue.rules), rec = [], brain = (c) => new F.KoCoreBrain(c);
  F.runFight(rules, issue.seed, { brain: brain({ ko: RULES10_CPU_RATES[F.RANKS.indexOf(rank)], lesson: 0 }), profile: F.issuedProfile(F.brainProfile(id)), skill: F.issuedSkill(rank) },
    { brain: brain({ ko: issue.cpu.ko, lesson: issue.cpu.lesson }), profile: issue.cpu.profile, skill: issue.cpu.rank },
    { recordEvents: false, chase, attrs, tempo, onTick: (_t, i) => rec.push(F.toRecord(i[0])) });
  return { read: (t) => F.toInput(rec[t] ?? F.idleRecord()) };
}
