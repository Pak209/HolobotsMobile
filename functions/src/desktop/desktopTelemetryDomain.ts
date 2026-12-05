/**
 * desktop-telemetry-1 (ruling 4, 2026-12-02): pure rules for the desktopTelemetry callable. The request is exactly what shipped
 * desktop and phone Unity builds already send (Telemetry/DesktopTelemetry.cs): `{kind, sessionId, build, items}`, plus the optional
 * additive `schemaVersion` and `platform`. The envelope is strict (a breach refuses the call and writes nothing); items are lenient
 * (a bad item or attribute is dropped and counted, never the batch, because the client never retries).
 *
 * This file is the privacy policy in code (public repo): only known keys are copied, every stored string is scrubbed, and nothing
 * about the request (IP, headers, auth claims) is ever read here. Stored: the uid as the document path only, the random per-process
 * sessionId, build, platform, event names and game-id attributes, scrubbed crash text, the server receive time.
 */
import { createHash } from 'node:crypto';

export const TELEMETRY_SCHEMA = 'desktop-telemetry-1';
export const TELEMETRY_META_SCHEMA = 'desktop-telemetry-meta-1';
/** Collection-group names (unique in this project, so TTL policies on `expireAt` touch nothing else). */
export const TELEMETRY_COLLECTION = 'telemetry';
export const TELEMETRY_BATCHES = 'telemetryBatches';
export const TELEMETRY_CRASHES = 'telemetryCrashes';
/**
 * The live-account mark: `users/{uid}`, the pilot profile. createGenesisProfile writes it before either client can send (desktop
 * sign-up awaits it before its first `session_start`; Lite holds Home, and so the 3D city, until it has answered), and
 * deleteUserData removes it before `telemetry/{uid}`. Presence uses the same mark ("profile gone first").
 */
export const TELEMETRY_PROFILE_COLLECTION = 'users';
/** Kill switch: exactly "1" accepts and drops every call (no reads, no writes). Default on (owner ruling 4). */
export const TELEMETRY_OFF_FLAG = 'HOLOCITY_TELEMETRY_OFF';

export const TELEMETRY_LIMITS = Object.freeze({ callsPerHour: 120, eventItemsPerDay: 5000, crashesPerDay: 50 });
export const MAX_EVENT_ITEMS = 50;
export const MAX_CRASH_ITEMS = 10;
/** Sum of JSON.stringify(item).length over a call (the client maximum is about 21 KB for events, 20 KB for crashes). */
export const MAX_ENVELOPE_CHARS = 64_000;
/** Raw JSON.stringify(item).length per item (the client cap is 4000 by Newtonsoft; the margin absorbs escaping differences). */
export const MAX_ITEM_CHARS = 4096;
export const MAX_ATTRIBUTES = 8;
export const MAX_ATTRIBUTE_CHARS = 64;
export const MAX_SECONDS = 31_536_000;
export const MAX_CRASH_MESSAGE = 512;
export const MAX_CRASH_TEXT = 2048;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const EVENT_TTL_MS = 30 * DAY_MS;
export const CRASH_TTL_MS = 90 * DAY_MS;
export const META_TTL_MS = 90 * DAY_MS;

export type TelemetryKind = 'events' | 'crash';
export type TelemetryPlatform = 'desktop' | 'phone';
export type TelemetryEnvelope = { kind: TelemetryKind; sessionId: string; build: string; platform: TelemetryPlatform | null; items: unknown[] };
export type TelemetryAttribute = string | number | boolean;
export type TelemetryEventItem = { n: string; t: number; a?: Record<string, TelemetryAttribute> };
export type TelemetryCrashItem = { m: string; s: string; scene: string; up: number | null; log: string };
export type TelemetryMeta = {
  schemaVersion: typeof TELEMETRY_META_SCHEMA; hour: number; hourCalls: number; day: string; dayItems: number; dayCrashes: number;
};
export type TelemetryReply = { schemaVersion: typeof TELEMETRY_SCHEMA; stored: number; dropped: number; throttled?: true; off?: true };

/** `cause` keeps the underlying failure of an `unavailable` (a Firestore or transaction error) for the wrapper's log line. */
export class TelemetryError extends Error {
  constructor(public code: 'invalid_request' | 'unavailable', cause?: unknown) { super(code, cause === undefined ? undefined : { cause }); }
}
const bad = (): never => { throw new TelemetryError('invalid_request'); };
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const ENVELOPE_KEYS = new Set(['kind', 'sessionId', 'build', 'items', 'schemaVersion', 'platform']);
const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;
const BUILD = /^[\x20-\x7E]{1,64}$/;
const EVENT_NAME = /^[A-Za-z0-9_.:-]{1,40}$/;
/** A leading letter also rules out Firestore's reserved `__x__` field names. */
const ATTRIBUTE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,23}$/;
const SCENE = /^[A-Za-z0-9_ .()-]{0,64}$/;
const jsonLength = (v: unknown): number => { try { return (JSON.stringify(v) ?? '').length; } catch { return Number.POSITIVE_INFINITY; } };

/** Strict envelope; throws `invalid_request` on any breach. `build` is lenient (not printable ASCII ≤64 → "unknown"). */
export function validateTelemetryEnvelope(raw: unknown): TelemetryEnvelope {
  if (!plain(raw)) return bad();
  for (const key of Object.keys(raw)) if (!ENVELOPE_KEYS.has(key)) return bad();
  if ('schemaVersion' in raw && raw.schemaVersion !== TELEMETRY_SCHEMA) return bad();
  if (raw.kind !== 'events' && raw.kind !== 'crash') return bad();
  if (typeof raw.sessionId !== 'string' || !SESSION_ID.test(raw.sessionId)) return bad();
  const items = raw.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > (raw.kind === 'events' ? MAX_EVENT_ITEMS : MAX_CRASH_ITEMS)) return bad();
  let chars = 0;
  for (const item of items) { chars += jsonLength(item); if (chars > MAX_ENVELOPE_CHARS) return bad(); }
  if ('platform' in raw && raw.platform !== 'desktop' && raw.platform !== 'phone') return bad();
  const build = typeof raw.build === 'string' && BUILD.test(raw.build) ? raw.build : 'unknown';
  return { kind: raw.kind, sessionId: raw.sessionId, build, platform: (raw.platform as TelemetryPlatform | undefined) ?? null, items };
}

// ---- PII scrub ------------------------------------------------------------------------------------------------------------
const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const GOOGLE_KEY = /AIza[0-9A-Za-z_-]{35}/g;
/** The lookbehind starts a match only at the start of a run, which keeps the scan linear on long text without an `@`. */
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** iOS / simulator app containers: the whole path up to the per-install UUID (that UUID is a stable device-install id). */
const APP_CONTAINER = /\/Containers\/(?:Data|Bundle|Shared\/AppGroup)\/Application\/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g;
const PATH_CHAR = /[\w./-]/;
/** Each container match plus the path in front of it (walked back over path characters) becomes `<app-container>`; linear. */
function scrubContainers(text: string): string {
  let out = '', last = 0;
  for (const match of text.matchAll(APP_CONTAINER)) {
    let start = match.index!;
    while (start > last && PATH_CHAR.test(text[start - 1])) start--;
    out += text.slice(last, start) + '<app-container>';
    last = match.index! + match[0].length;
  }
  return last === 0 ? text : out + text.slice(last);
}
const MAC_HOME = /\/Users\/[^/\\\s:"'<>]+/g;
const LINUX_HOME = /\/home\/[^/\\\s:"'<>]+/g;
const WINDOWS_HOME = /([A-Za-z]:\\+Users\\+)[^\\/\s:"'<>]+/gi;
const IPV4 = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g;
/** Opaque tokens (refresh tokens and the like). Unity's 32-zero `<000…>` stack frames stay under this length. */
const OPAQUE_TOKEN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{40,}/g;
/** Shortest uid that is replaced literally (real Firebase uids are 28 chars); shorter ids would match ordinary words. */
export const MIN_SCRUBBED_UID = 6;

/** Replaces emails, JWTs, Google API keys, home and app-container paths, IPv4 addresses, the caller's uid and long opaque tokens. */
export function scrubTelemetryText(text: string, uid?: string): string {
  let out = scrubContainers(text.replace(JWT, '<jwt>').replace(GOOGLE_KEY, '<key>').replace(EMAIL, '<email>'))
    .replace(MAC_HOME, '/Users/<user>').replace(LINUX_HOME, '/home/<user>').replace(WINDOWS_HOME, '$1<user>').replace(IPV4, '<ip>');
  if (uid && uid.length >= MIN_SCRUBBED_UID) out = out.split(uid).join('<uid>');
  return out.replace(OPAQUE_TOKEN, '<token>');
}

const CONTROL_ALL = /[\u0000-\u001F\u007F]/g;
const CONTROL_KEEP_NEWLINE_TAB = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

export const MAX_FAILURE_TEXT = 300;
export type TelemetryFailureLog = { code: string | number | null; name: string; detail: string };
const failureText = (v: unknown, max: number, uid?: string): string => scrubTelemetryText(String(v).replace(CONTROL_ALL, ' '), uid).slice(0, max);

/**
 * The fields of the one `telemetry_store_failed` error line the wrapper writes before it answers `unavailable` (a store failure is
 * never silent). Only the error's code, name and message, each scrubbed like stored text (the caller's uid in a document path becomes
 * `<uid>`) and capped. Never the uid, the payload or the items. The message travels as `detail`: the firebase-functions logger
 * writes its own `message` (and `severity`) over the data object's keys, so a key named `message` never reaches Cloud Logging.
 */
export function telemetryFailureLog(error: unknown, uid?: string): TelemetryFailureLog {
  const e = (error !== null && typeof error === 'object' ? error : {}) as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof e.code === 'number' && Number.isFinite(e.code) ? e.code : typeof e.code === 'string' ? failureText(e.code, 64, uid) : null;
  const name = typeof e.name === 'string' ? failureText(e.name, 64, uid) : typeof error;
  const detail = failureText(typeof e.message === 'string' ? e.message : typeof error === 'string' ? error : '', MAX_FAILURE_TEXT, uid);
  return { code, name, detail };
}

/** One event item: only `n`, `t` and the valid `a` entries are copied, so a forged key (receivedAt, build, uid, …) cannot land. */
export function sanitizeEventItem(raw: unknown, uid?: string): TelemetryEventItem | null {
  if (!plain(raw) || jsonLength(raw) > MAX_ITEM_CHARS) return null;
  if (typeof raw.n !== 'string' || !EVENT_NAME.test(raw.n)) return null;
  if (typeof raw.t !== 'number' || !Number.isSafeInteger(raw.t) || raw.t < 0 || raw.t > MAX_SECONDS) return null;
  const item: TelemetryEventItem = { n: raw.n, t: raw.t };
  if (plain(raw.a)) {
    const a: Record<string, TelemetryAttribute> = {};
    let kept = 0;
    for (const [key, value] of Object.entries(raw.a)) {
      if (kept >= MAX_ATTRIBUTES || !ATTRIBUTE_KEY.test(key)) continue;
      let v: TelemetryAttribute | undefined;
      if (typeof value === 'boolean') v = value;
      else if (typeof value === 'number' && Number.isFinite(value)) v = value;
      else if (typeof value === 'string' && value.length <= MAX_ATTRIBUTE_CHARS) v = scrubTelemetryText(value.replace(CONTROL_ALL, ''), uid).slice(0, MAX_ATTRIBUTE_CHARS);
      if (v === undefined) continue;
      a[key] = v; kept++;
    }
    item.a = a;
  }
  return item;
}

const crashText = (v: unknown, max: number, uid?: string): string =>
  typeof v === 'string' ? scrubTelemetryText(v.replace(CONTROL_KEEP_NEWLINE_TAB, ''), uid).slice(0, max) : '';

/** One crash item: `m` is required; `m`, `s` and `log` are stripped, scrubbed and truncated; scene and uptime are checked. */
export function sanitizeCrashItem(raw: unknown, uid?: string): TelemetryCrashItem | null {
  if (!plain(raw) || jsonLength(raw) > MAX_ITEM_CHARS || typeof raw.m !== 'string') return null;
  return {
    m: crashText(raw.m, MAX_CRASH_MESSAGE, uid),
    s: crashText(raw.s, MAX_CRASH_TEXT, uid),
    scene: typeof raw.scene === 'string' && SCENE.test(raw.scene) ? raw.scene : 'unknown',
    up: typeof raw.up === 'number' && Number.isSafeInteger(raw.up) && raw.up >= 0 && raw.up <= MAX_SECONDS ? raw.up : null,
    log: crashText(raw.log, MAX_CRASH_TEXT, uid),
  };
}

/** `0x…` literals and hex runs of 8+ → `h`, digit runs → `#`, so the same crash groups across builds, IL offsets and numbers. */
export function normalizeForFingerprint(text: string): string {
  return text.replace(/0x[0-9A-Fa-f]+/g, 'h').replace(/[0-9A-Fa-f]{8,}/g, 'h').replace(/\d+/g, '#');
}

/** First 16 hex of sha256(norm(m) + "\n" + norm(first 3 non-empty stack lines)). */
export function crashFingerprint(m: string, s: string): string {
  const top = s.split('\n').map(line => line.trim()).filter(line => line.length > 0).slice(0, 3).map(normalizeForFingerprint);
  return createHash('sha256').update(normalizeForFingerprint(m) + '\n' + top.join('\n')).digest('hex').slice(0, 16);
}

// ---- limits ---------------------------------------------------------------------------------------------------------------
export const epochHour = (nowMs: number): number => Math.floor(nowMs / HOUR_MS);
export const utcDay = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);
const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);

/** `scope` says what a throttle blocks until `retryAtMs`: every call (the hourly cap) or only that kind (its daily cap). */
export type Admission = { admitted: true; meta: TelemetryMeta } | { admitted: false; retryAtMs: number; scope: 'all' | TelemetryKind };

/**
 * Pure per-uid limiter: 120 calls per UTC hour, 5,000 event items and 50 crash docs per UTC day. A call that would cross a cap is
 * throttled whole (nothing written). A stored meta doc of an unknown shape counts as fresh (only this server writes it).
 * `n` is the number of items the call would store.
 */
export function admitTelemetry(raw: unknown, nowMs: number, kind: TelemetryKind, n: number, limits = TELEMETRY_LIMITS): Admission {
  const prev = plain(raw) ? raw : {};
  const hour = epochHour(nowMs), day = utcDay(nowMs);
  const hourCalls = prev.hour === hour ? count(prev.hourCalls) : 0;
  const sameDay = prev.day === day;
  const dayItems = sameDay ? count(prev.dayItems) : 0, dayCrashes = sameDay ? count(prev.dayCrashes) : 0;
  const nextHourMs = (hour + 1) * HOUR_MS, nextDayMs = Date.parse(day + 'T00:00:00.000Z') + DAY_MS;
  if (hourCalls + 1 > limits.callsPerHour) return { admitted: false, retryAtMs: nextHourMs, scope: 'all' };
  if (kind === 'events' && dayItems + n > limits.eventItemsPerDay) return { admitted: false, retryAtMs: nextDayMs, scope: 'events' };
  if (kind === 'crash' && dayCrashes + n > limits.crashesPerDay) return { admitted: false, retryAtMs: nextDayMs, scope: 'crash' };
  return {
    admitted: true,
    meta: {
      schemaVersion: TELEMETRY_META_SCHEMA, hour, hourCalls: hourCalls + 1, day,
      dayItems: dayItems + (kind === 'events' ? n : 0), dayCrashes: dayCrashes + (kind === 'crash' ? n : 0),
    },
  };
}

/** Exactly "1" turns telemetry off (the existing exact-"1" flag convention); "true", "0" or unset keep it on. */
export function telemetryOff(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): boolean {
  return env[TELEMETRY_OFF_FLAG] === '1';
}
