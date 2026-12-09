import { onSchedule } from 'firebase-functions/v2/scheduler';
import { db } from '../admin';
import { CUP_LEASE_SWEEP_SCHEDULE, sweepExpiredCupLeases } from './cupLeaseSweep';

/** C4.2: the project's first scheduled function. Closes expired cup leases with the player's own close calls (cupLeaseSweep.ts).
 * One instance, no retries (the next run picks up anything left), 300 s timeout over the sweep's 240 s soft budget. */
export const arenaCupLeaseSweep = onSchedule({ schedule: CUP_LEASE_SWEEP_SCHEDULE, timeZone: 'Etc/UTC', region: 'us-central1',
  timeoutSeconds: 300, retryCount: 0, maxInstances: 1 }, async () => { await sweepExpiredCupLeases(db); });
