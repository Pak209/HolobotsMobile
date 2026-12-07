import { Firestore, Timestamp } from 'firebase-admin/firestore';
import {
  admitTelemetry, crashFingerprint, CRASH_TTL_MS, EVENT_TTL_MS, META_TTL_MS, sanitizeCrashItem, sanitizeEventItem, scrubTelemetryText,
  TelemetryCrashItem, TelemetryError, TelemetryEventItem, TelemetryReply, telemetryOff, TELEMETRY_BATCHES, TELEMETRY_COLLECTION,
  TELEMETRY_CRASHES, TELEMETRY_PROFILE_COLLECTION, TELEMETRY_SCHEMA, validateTelemetryEnvelope,
} from './desktopTelemetryDomain';

/** One line per stored crash for a log-based alert: no uid and no message text. */
export type TelemetryCrashLog = { fp: string; build: string; scene: string; platform: string | null };
export type TelemetryOutcome = { reply: TelemetryReply; crashLogs: TelemetryCrashLog[] };

/**
 * Per-instance memo of throttled uids until their window ends, keyed `uid|all` (the hourly cap blocks every call) or `uid|events` /
 * `uid|crash` (a daily cap blocks only its kind, so a pilot over the event cap still reports crashes). A memoised call costs no read.
 */
const throttledUntil = new Map<string, number>();
export const TELEMETRY_MEMO_MAX = 5000;
function rememberThrottled(key: string, untilMs: number, nowMs: number): void {
  if (throttledUntil.size >= TELEMETRY_MEMO_MAX) {
    for (const [k, until] of throttledUntil) if (until <= nowMs) throttledUntil.delete(k);
    while (throttledUntil.size >= TELEMETRY_MEMO_MAX) throttledUntil.delete(throttledUntil.keys().next().value as string);
  }
  throttledUntil.set(key, untilMs);
}
function memoBlocks(key: string, nowMs: number): boolean {
  const until = throttledUntil.get(key);
  if (until === undefined) return false;
  if (until > nowMs) return true;
  throttledUntil.delete(key);
  return false;
}
/** Tests only: forget the throttle memo. */
export function resetTelemetryMemo(): void { throttledUntil.clear(); }
export function telemetryMemoSize(): number { return throttledUntil.size; }

/**
 * desktop-telemetry-1: validate (strict envelope, nothing read or written on a breach), apply the kill switch and the throttle memo,
 * sanitize the items, then one transaction: read `telemetry/{uid}`, admit against the per-uid limits, read the pilot profile
 * `users/{uid}`, and on admission with a profile write the meta doc plus one `telemetryBatches` doc (events) or one `telemetryCrashes`
 * doc per crash. A throttled call writes nothing and is a success reply. A call with no profile (the account was deleted; an ID token
 * still verifies for up to an hour) writes nothing and replies stored 0: reading the profile inside the transaction means a flush that
 * races deleteUserData either commits before the profile goes (and deleteUserData's later `telemetry/{uid}` pass removes it) or sees
 * no profile, so a deleted account's tree is never recreated. Firestore failures surface as `unavailable` with the error as `cause`.
 */
export async function transactTelemetry(db: Firestore, uid: string, raw: unknown, nowMs = Date.now(), env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): Promise<TelemetryOutcome> {
  const envelope = validateTelemetryEnvelope(raw);
  const received = envelope.items.length;
  if (telemetryOff(env)) return { reply: { schemaVersion: TELEMETRY_SCHEMA, stored: 0, dropped: received, off: true }, crashLogs: [] };
  const blockedAll = memoBlocks(`${uid}|all`, nowMs), blockedKind = memoBlocks(`${uid}|${envelope.kind}`, nowMs);
  if (blockedAll || blockedKind) return { reply: { schemaVersion: TELEMETRY_SCHEMA, stored: 0, dropped: received, throttled: true }, crashLogs: [] };
  const build = scrubTelemetryText(envelope.build, uid).slice(0, 64);
  const events: TelemetryEventItem[] = [], crashes: TelemetryCrashItem[] = [];
  if (envelope.kind === 'events') { for (const item of envelope.items) { const clean = sanitizeEventItem(item, uid); if (clean) events.push(clean); } }
  else { for (const item of envelope.items) { const clean = sanitizeCrashItem(item, uid); if (clean) crashes.push(clean); } }
  const stored = envelope.kind === 'events' ? events.length : crashes.length;
  const dropped = received - stored;
  const metaRef = db.collection(TELEMETRY_COLLECTION).doc(uid), profileRef = db.collection(TELEMETRY_PROFILE_COLLECTION).doc(uid);
  type Decided = TelemetryOutcome & { retryAtMs?: number; scope?: string };
  let outcome: Decided;
  try {
    outcome = await db.runTransaction(async tx => {
      const meta = await tx.get(metaRef);
      const admission = admitTelemetry(meta.exists ? meta.data() : undefined, nowMs, envelope.kind, stored);
      if (!admission.admitted)
        return { reply: { schemaVersion: TELEMETRY_SCHEMA, stored: 0, dropped: received, throttled: true }, crashLogs: [], retryAtMs: admission.retryAtMs, scope: admission.scope } as Decided;
      // Read after the throttle decision, so a throttled call still costs one read. No profile, no write (never memoised).
      if (!(await tx.get(profileRef)).exists) return { reply: { schemaVersion: TELEMETRY_SCHEMA, stored: 0, dropped: received }, crashLogs: [] } as Decided;
      tx.set(metaRef, { ...admission.meta, lastBuild: build, lastPlatform: envelope.platform, lastAtMs: nowMs, expireAt: Timestamp.fromMillis(nowMs + META_TTL_MS) });
      const common = { schemaVersion: TELEMETRY_SCHEMA, sessionId: envelope.sessionId, build, platform: envelope.platform, receivedAtMs: nowMs };
      const crashLogs: TelemetryCrashLog[] = [];
      if (envelope.kind === 'events') {
        if (events.length > 0) tx.create(metaRef.collection(TELEMETRY_BATCHES).doc(), { ...common, expireAt: Timestamp.fromMillis(nowMs + EVENT_TTL_MS), dropped, items: events });
      } else {
        for (const crash of crashes) {
          const fp = crashFingerprint(crash.m, crash.s);
          tx.create(metaRef.collection(TELEMETRY_CRASHES).doc(), { ...common, expireAt: Timestamp.fromMillis(nowMs + CRASH_TTL_MS), fp, ...crash });
          crashLogs.push({ fp, build, scene: crash.scene, platform: envelope.platform });
        }
      }
      return { reply: { schemaVersion: TELEMETRY_SCHEMA, stored, dropped }, crashLogs };
    }, { maxAttempts: 10 });
  } catch (e) {
    throw new TelemetryError('unavailable', e);   // the wrapper logs the cause (scrubbed) before it answers unavailable
  }
  // The memo is set only from the committed attempt's decision (a retried transaction can decide differently).
  if (outcome.retryAtMs !== undefined) rememberThrottled(`${uid}|${outcome.scope}`, outcome.retryAtMs, nowMs);
  return { reply: outcome.reply, crashLogs: outcome.crashLogs };
}
