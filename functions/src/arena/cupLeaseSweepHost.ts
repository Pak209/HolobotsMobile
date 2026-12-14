import { onSchedule } from 'firebase-functions/v2/scheduler';
import { db } from '../admin';
import { CUP_LEASE_SWEEP_SCHEDULE, CUP_LEASE_SWEEP_TIMEOUT_SECONDS, sweepExpiredCupLeases } from './cupLeaseSweep';

/** C4.2: the project's first scheduled function. Closes expired cup leases with the player's own close calls (cupLeaseSweep.ts);
 * CUP_LEASE_SWEEP_WRITES switches the closes on (the first deploy was report-only; C4.2 turned them on). One instance, no retries (the next run picks up
 * anything left), and a 300 s timeout over the sweep's 240 s soft budget. */
export const arenaCupLeaseSweep = onSchedule({ schedule: CUP_LEASE_SWEEP_SCHEDULE, timeZone: 'Etc/UTC', region: 'us-central1',
  timeoutSeconds: CUP_LEASE_SWEEP_TIMEOUT_SECONDS, retryCount: 0, maxInstances: 1 }, async () => { await sweepExpiredCupLeases(db); });
