import { PrismaService } from '../prisma/prisma.service';

/**
 * Which db/changes the connected database has (see docs/DB_CHANGES.md), so the same code runs
 * before and after a change is applied. A change, once seen, is remembered for the process.
 */
const seen = new Set<string>();

const CHECKS: Record<string, string> = {
  // 001: exercises table (old exercise/question tables became views)
  exercises: `SELECT to_regclass('exercises') IS NOT NULL AS ok`,
  // 003: exercises.position / needs_review
  exerciseOrder: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'exercises' AND column_name = 'position') AS ok`,
  // 005: question_template_links (generateQuestion Part B: templates linked to quizzes)
  templateLinks: `SELECT to_regclass('question_template_links') IS NOT NULL AS ok`,
  // 006: app_auth_tokens (app API sessions, verification and password reset links)
  appAuthTokens: `SELECT to_regclass('app_auth_tokens') IS NOT NULL AS ok`,
  // 007: content_versions + lesson_session_items (app lesson flow: frozen content, backend grading)
  lessonFlow: `SELECT to_regclass('lesson_session_items') IS NOT NULL AS ok`,
  // 008: puzzle_mix_session_items (+ puzzle_mix_sessions.flow_version...): Puzzle Mix with frozen questions; needs 007
  puzzleMix: `SELECT to_regclass('puzzle_mix_session_items') IS NOT NULL AND to_regclass('content_versions') IS NOT NULL AS ok`,
  // 011: paused_at on lesson_sessions and puzzle_mix_sessions (+ Puzzle Mix runs per lesson); needs 007 and 008
  sessionTime: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'puzzle_mix_sessions' AND column_name = 'paused_at') AS ok`,
  // 017: puzzle_mix_session_lessons (+ items.lesson_id, sessions.lesson_set): Puzzle Mix with several lessons, a Shadow per lesson per day; needs 008 and 011
  puzzleMixLessons: `SELECT to_regclass('puzzle_mix_session_lessons') IS NOT NULL AS ok`,
  // 012: arena_session_items (+ arena_sessions.flow_version, paused_at...): Training Arena with frozen questions; needs 007
  trainingArena: `SELECT to_regclass('arena_session_items') IS NOT NULL AND to_regclass('content_versions') IS NOT NULL AS ok`,
  // 010: weekly_challenges.exercise_ids (the exercises picked for a weekly challenge)
  weeklyExercises: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'weekly_challenges' AND column_name = 'exercise_ids') AS ok`,
  // 013: weekly_challenge_session_items (+ weekly_challenge_sessions.flow_version, paused_at...): the Weekly Challenge flow; needs 007 and 010
  weeklyChallengeFlow: `SELECT to_regclass('weekly_challenge_session_items') IS NOT NULL AND to_regclass('content_versions') IS NOT NULL AS ok`,
  // 021: share_records.reward_key (+ request_id, flow, session_id, exercise_id): sharing XP
  shares: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'share_records' AND column_name = 'reward_key') AS ok`,
  // 016: account_shields.xp_multiplier (the multiplier of a Shield activation)
  shieldActivations: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'account_shields' AND column_name = 'xp_multiplier') AS ok`,
  // 014: campaigns.question_plan (+ one 2.0 arena session per student and campaign): Periodic and Special Arena; needs 007 and 012
  // 015: app_auth_tokens.new_email (+ purpose 'email_change'): login email change links; needs 006
  accountEdit: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'app_auth_tokens' AND column_name = 'new_email') AS ok`,
  campaignArenas: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'campaigns' AND column_name = 'question_plan')
    AND to_regclass('arena_session_items') IS NOT NULL AND to_regclass('content_versions') IS NOT NULL AS ok`,
  // 018: arena_sessions.attempt_number, score_xp, score_seconds (+ campaign_leaderboards.league..., campaigns.results_version): 3 attempts, leagues, results built by the API; needs 014
  // 019: app_guest_accounts (+ event point guest_aha_completed): the Guest Flow (3 minutes without an account); needs 006
  guestFlow: `SELECT to_regclass('app_guest_accounts') IS NOT NULL AS ok`,
  arenaAttempts: `SELECT (SELECT COUNT(*) = 3 FROM information_schema.columns WHERE table_schema = current_schema()
    AND (table_name, column_name) IN (('arena_sessions', 'attempt_number'), ('campaign_leaderboards', 'league'), ('campaigns', 'results_version'))) AS ok`,
  // 022: tip_votes (+ tip_competitions.voting_*, tip_submissions.upload_count, reward allocations opened_at) and parent_consents:
  // TIP voting and the parent's consent for physical prizes
  tipVoting: `SELECT to_regclass('tip_votes') IS NOT NULL AND to_regclass('parent_consents') IS NOT NULL AS ok`,
  // 023: event points of the XP rewards (shadow_fallback_xp, campaign_reward_xp, tip_reward_xp, monthly_reward_xp): every
  // reward credited with an XP history row
  xpHistoryEvents: `SELECT COUNT(DISTINCT key) = 4 AS ok FROM bx_block_educational_gamification_event_points
    WHERE key IN ('shadow_fallback_xp', 'campaign_reward_xp', 'tip_reward_xp', 'monthly_reward_xp')`,
  // 024: monthly_reward_allocations.collected_at / accounts_event_point_id: students collect monthly XP prizes; needs 023
  monthlyRewardCollect: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'monthly_reward_allocations' AND column_name = 'collected_at') AS ok`,
  // 025: monthly_reward_runs (+ configs.priority / criteria, allocations.run_id, one reward per student per month): the monthly job; needs 024
  monthlyRewardJob: `SELECT to_regclass('monthly_reward_runs') IS NOT NULL AS ok`,
  // 026: campaign_reward_allocations / tip_competition_reward_allocations.credited_at + accounts_event_point_id: students claim
  // competition XP prizes (Competition Prizes); needs 023
  competitionPrizeClaim: `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'tip_competition_reward_allocations' AND column_name = 'credited_at') AS ok`,
  // 027: avatar_accessories and banana_rewards: Banana Rewards (accessories won after Lessons)
  bananaRewards: `SELECT to_regclass('banana_rewards') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'avatar_accessories' AND column_name = 'overlay_x') AS ok`,
  // 030: premium_grants and billing_audit_log: why and until when a student has Paid Premium
  premiumGrants: `SELECT to_regclass('premium_grants') IS NOT NULL AS ok`,
  // 031: billing_products, billing_prices, billing_sync_runs, billing_events: the Stripe catalogue and Stripe's messages; needs 030
  stripeCatalogue: `SELECT to_regclass('billing_prices') IS NOT NULL AND to_regclass('billing_audit_log') IS NOT NULL AS ok`,
  // 032: billing_customers, billing_checkouts, billing_subscriptions, billing_invoices, billing_test_accounts: buying; needs 030 and 031
  stripePurchases: `SELECT to_regclass('billing_checkouts') IS NOT NULL AND to_regclass('billing_prices') IS NOT NULL AND to_regclass('premium_grants') IS NOT NULL AS ok`,
  // 033: billing_settings and the access phase and grace period of billing_subscriptions; needs 032. Buying needs it too
  paymentProblems: `SELECT to_regclass('billing_settings') IS NOT NULL AS ok`,
  // 034: billing_disputes, and the renewals to switch off of billing_subscriptions; needs 033. Buying needs it too
  disputes: `SELECT to_regclass('billing_disputes') IS NOT NULL AS ok`,
  // 035: billing_price_changes and billing_price_answers: a higher price for subscribers, with their consent; needs 034
  priceChanges: `SELECT to_regclass('billing_price_answers') IS NOT NULL AS ok`,
  // 036: no billing_test_accounts and no billing_prices.audience: every price on sale is for every student, free ones too; needs 032
  plansForEveryone: `SELECT to_regclass('billing_prices') IS NOT NULL AND to_regclass('billing_test_accounts') IS NULL
    AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'billing_prices' AND column_name = 'audience') AS ok`,
  // 037: report_problems / ratings / feedback_records .flow, .session_id (+ exercise_id and status of reports): reports, ratings and feedback of every flow
  studentFeedback: `SELECT (SELECT COUNT(*) = 3 FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'flow'
    AND table_name IN ('bx_block_request_management_report_problems', 'ratings', 'feedback_records')) AS ok`,
  // 038: notifications.kind..., notification_emails, admin_alerts, admin_alert_reads, notification_settings and unified_notifications.message_type.
  // The API's user must also be allowed to write the new tables: many flows add a notification in their own transaction, and none may fail for it.
  notifications: `SELECT CASE WHEN to_regclass('notification_emails') IS NULL OR to_regclass('admin_alerts') IS NULL OR to_regclass('admin_alert_reads') IS NULL OR to_regclass('notification_settings') IS NULL THEN false
    ELSE (SELECT COUNT(*) = 2 FROM information_schema.columns WHERE table_schema = current_schema() AND (table_name, column_name) IN (('notifications', 'dedupe_key'), ('unified_notifications', 'message_type')))
      AND (SELECT bool_and(has_table_privilege(t, 'SELECT') AND has_table_privilege(t, 'INSERT') AND has_table_privilege(t, 'UPDATE') AND has_table_privilege(t, 'DELETE'))
             FROM unnest(ARRAY['notifications', 'unified_notifications', 'notification_emails', 'admin_alerts', 'admin_alert_reads', 'notification_settings']) t)
      AND has_sequence_privilege(pg_get_serial_sequence('notifications', 'id'), 'USAGE') AND has_sequence_privilege('notification_emails_id_seq', 'USAGE') AND has_sequence_privilege('admin_alerts_id_seq', 'USAGE') END AS ok`,
  // 028: shadows.display_pattern / display_line and session_shadow_displays: the Shadow a session shows (display only)
  shadowDisplay: `SELECT to_regclass('session_shadow_displays') IS NOT NULL AS ok`,
};

export type DbChange = keyof typeof CHECKS;

export async function hasDbChange(prisma: Pick<PrismaService, '$queryRawUnsafe'>, change: DbChange): Promise<boolean> {
  if (seen.has(change)) return true;
  const [row] = await prisma.$queryRawUnsafe<{ ok: boolean }[]>(CHECKS[change]);
  if (row?.ok) seen.add(change);
  return !!row?.ok;
}
