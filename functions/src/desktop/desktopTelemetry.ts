import { logger } from 'firebase-functions/v2';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { db } from '../admin';
import { TelemetryError, telemetryFailureLog } from './desktopTelemetryDomain';
import { transactTelemetry } from './desktopTelemetryStore';

/**
 * desktop-telemetry-1 (ruling 4, 2026-12-02): HoloCity's own analytics and crash reports. Shipped desktop and phone Unity builds
 * already call this name (DesktopTelemetry.cs; the phone through Lite's relay allowlist) and ignore the reply. Signed-in pilots only;
 * server principals are refused, as presenceHost does. Nothing about the request beyond `auth.uid` and `data` is read (no IP, no
 * headers, no token claims are stored). No client read path exists: rules deny `telemetry/**` and this callable has no read operation.
 * Throttling is a success reply (`throttled: true`), so the client sees no error and never retries.
 * Every failure other than a refused envelope writes one `telemetry_store_failed` error line (its code, name and scrubbed message
 * as `detail`; never the uid or the payload) before the `unavailable` reply: onCall does not log a thrown HttpsError and the client
 * only logs "not sent", so without it a store that fails for everyone would look the same as nobody playing.
 */
export const desktopTelemetry = onCall({ region: 'us-central1', maxInstances: 5, timeoutSeconds: 15 }, async request => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Sign in.');
  if (request.auth.token?.holoServer === true) throw new HttpsError('permission-denied', 'server_not_allowed');
  const uid = request.auth.uid;
  try {
    const { reply, crashLogs } = await transactTelemetry(db, uid, request.data);
    for (const line of crashLogs) logger.warn('telemetry_crash', line);
    return reply;
  } catch (e) {
    if (e instanceof TelemetryError && e.code === 'invalid_request') throw new HttpsError('invalid-argument', 'invalid_request', { rejectionCode: 'invalid_request' });
    logger.error('telemetry_store_failed', telemetryFailureLog(e instanceof TelemetryError && e.cause !== undefined ? e.cause : e, uid));
    throw new HttpsError('unavailable', 'unavailable', { rejectionCode: 'unavailable' });
  }
});
