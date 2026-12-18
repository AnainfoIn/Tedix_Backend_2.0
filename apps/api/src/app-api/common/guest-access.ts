import { SetMetadata } from '@nestjs/common';

/** What a guest (3 minutes without an account, app-api/guest) may do on a route; routes without it answer 403 ACCOUNT_REQUIRED. */
export interface GuestAccessOptions {
  /** A start call (opens a session): never after the 3 minutes, not even in the 5-second grace. */
  start?: boolean;
  /** Pause: always allowed, also after the 3 minutes (the activity is kept for after registration). */
  pause?: boolean;
  /** Guest-flow calls (AHA, timer, state): allowed at any time and they never start the 3 minutes. */
  anytime?: boolean;
}
export const GUEST_ACCESS = 'tedix:guest-access';
/**
 * Opens a route (or a controller) to guests. Reads are always allowed; writes while the 3 minutes run (they start them
 * when not started yet), see AppAuthGuard.
 */
export const GuestAccess = (options: GuestAccessOptions = {}) => SetMetadata(GUEST_ACCESS, options);
