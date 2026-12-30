import { Prisma } from '@prisma/client';
import { APP_TIME_ZONE } from '../common/time-zone';
import { LEARNING_PREMIUM_XP } from '../app-api/entitlements/entitlements.rules';

/** SQL conditions on an account `a`. Used by every notification, so that who gets one is decided in one place. */

/** Verified, not suspended, not deleted, not a guest. */
export const RECEIVES = Prisma.sql`(a.activated IS TRUE AND COALESCE(a.status, 0) = 0 AND a.is_blacklisted IS NOT TRUE
  AND (a.suspend_until IS NULL OR a.suspend_until < (now() AT TIME ZONE ${Prisma.raw(`'${APP_TIME_ZONE}'`)})::date) AND a.email NOT ILIKE '%@guest.invalid')`;

export const IS_STUDENT = Prisma.sql`EXISTS (SELECT 1 FROM roles r WHERE r.id = a.role_id AND lower(btrim(r.name)) = 'student')`;

/**
 * The Notifications switch in Settings. Never chosen (empty): on. Rails' column is false by default, so an account that was made without the
 * question (the previous app, Google) has "off" stored and cannot be told from one that chose it: it stays off until the student turns it on.
 */
export const SWITCH_ON = Prisma.sql`((SELECT p.daily_notification FROM bx_block_profile_profiles p WHERE p.account_id = a.id ORDER BY p.id LIMIT 1) IS DISTINCT FROM false)`;

/** Learning or Paid Premium (payment_premium follows the grants within a minute). */
export const HAS_PREMIUM = Prisma.sql`(COALESCE(a.total_xp, 0) >= ${LEARNING_PREMIUM_XP} OR a.payment_premium IS TRUE)`;
