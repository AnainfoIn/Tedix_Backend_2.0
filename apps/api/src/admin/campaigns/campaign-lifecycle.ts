import { hasDbChange } from '../../common/db-changes';
import { campaignPlanOf, storedPlanOf } from '../../app-api/campaign-arena/campaign-plan';
import { closeCampaignSessions } from '../../app-api/campaign-arena/campaign-arena.sessions';
import { CAMPAIGN_STATUS } from '../../app-api/campaign-arena/campaign-arena.rules';
import type { HookContext, ValidateArgs } from '../records/hooks';
import { idsOf } from './campaign-plan.service';
import { randomInt } from 'crypto';

/**
 * Periodic / Special Arena campaign rules on top of the shared competition lifecycle (records/rules/lifecycle.ts):
 * - the lessons: every selected lesson needs Challenge exercises, and together they must make the 20 questions (Challenge
 *   exercises, Templates for the rest, never past a Template's range). Checked whenever the lessons change and when it is
 *   published; refused with the reason otherwise (drafts included: an invalid selection is never saved).
 * - the questions are frozen (campaigns.question_plan, change 014) each time they are checked, so every student gets the same
 *   20; once the campaign is live the lessons are locked (lifecycle), so the plan no longer changes.
 * - closing a live campaign early: it ends NOW. The end date is set to now (UTC, by the database clock) and the status stays Published, so the Rails
 *   auto-close job (every 5 minutes) closes it the Rails way: leaderboard, winners and reward distribution, which Rails only
 *   runs from its own callbacks. The 2.0 sessions in progress end at once (afterCampaignSave), with their answers kept.
 *   A published campaign that has not started yet is simply closed (no one played it).
 */
const time = (v: unknown) => (v instanceof Date ? v : v ? new Date(String(v)) : null);

/**
 * Sponsors added to a campaign (create, or new ones on edit) must be shown in the app now: Active and inside their
 * contract today (India time, as the app checks it). Sponsors already on the campaign are kept as they are.
 */
export async function validateCampaignSponsors(ctx: HookContext, { values, current, input, add }: ValidateArgs): Promise<void> {
  if (!('sponsorIds' in input) || input.sponsorIds === undefined) return;
  const before = new Set(((current?.sponsorIds as unknown[]) ?? []).map(String));
  const added = idsOf(values.sponsorIds).filter((id) => !before.has(String(id)));
  if (!added.length) return;
  const rows = await ctx.prisma.$queryRawUnsafe<Array<{ id: bigint; name: string; ok: boolean }>>(
    `SELECT id, name, (status = true AND from_date_of_contract <= d AND to_date_of_contract >= d) AS ok
     FROM sponsors, (SELECT ((now() AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date AS d) t WHERE id = ANY($1::bigint[])`,
    added.map(String),
  );
  const bad = rows.filter((r) => !r.ok).map((r) => `“${r.name}”`);
  if (bad.length) add('sponsorIds', `Only active sponsors whose contract covers today can be added: ${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} inactive or outside the contract`);
}

export async function validateCampaignPlan(ctx: HookContext, { data, values, current, input, add }: ValidateArgs): Promise<void> {
  const lessonsSent = 'lessonIds' in input && input.lessonIds !== undefined;
  const status = Number(values.status);
  const publishing = status === CAMPAIGN_STATUS.published && (current === null || Number(current.status) !== CAMPAIGN_STATUS.published);
  if (!lessonsSent && !publishing) return;
  const ids = idsOf(values.lessonIds);
  if (!ids.length) return; // "Lessons are required" is the form's
  const seed = randomInt(1, 2 ** 31 - 1);
  const plan = await campaignPlanOf(ctx.prisma, ids, seed);
  if (!plan.ok) {
    add(lessonsSent ? 'lessonIds' : 'status', `${publishing && !lessonsSent ? 'It cannot be published: ' : ''}${plan.problems.join(' ')}`);
    return;
  }
  if (await hasDbChange(ctx.prisma, 'campaignArenas')) {
    data.question_plan = JSON.stringify(storedPlanOf(plan, seed));
    data.question_plan_at = new Date();
  }
}

/** Closing (status Closed) a live campaign: rewritten to "ends now" (see above). Run after the lifecycle checks passed. */
export function closeEarly({ data, current, input }: Pick<ValidateArgs, 'data' | 'current' | 'input'>): void {
  if (!current || !('status' in input)) return;
  if (Number(current.status) !== CAMPAIGN_STATUS.published || Number(input.status) !== CAMPAIGN_STATUS.closed) return;
  const now = new Date();
  const from = time(current.fromDate);
  const to = time(current.toDate);
  if (!from || from > now || !to || to <= now) return; // not started: closed as is; already ended: Rails closes it
  data.status = CAMPAIGN_STATUS.published;
  ENDING_NOW.add(data);
}

/**
 * Writes being turned into "ends now": the end date is then set in SQL (afterCampaignSave), by the database clock in UTC as
 * Rails stores it, not as a JS date (which the records writer casts through the session TimeZone).
 */
const ENDING_NOW = new WeakSet<object>();

/** A campaign that ended or closed just now: its 2.0 sessions in progress end at once (campaign_closed). */
export async function afterCampaignSave({ prisma }: HookContext, id: bigint, data: Record<string, unknown>, before: Record<string, unknown> | null): Promise<void> {
  if (!before) return;
  const endingNow = ENDING_NOW.has(data);
  const closedNow = Number(data.status) === CAMPAIGN_STATUS.closed && Number(before.status) !== CAMPAIGN_STATUS.closed;
  if (!closedNow && !endingNow) return;
  await prisma.$transaction(async (tx) => {
    if (endingNow) {
      await tx.$executeRaw`UPDATE campaigns SET to_date = (now() AT TIME ZONE 'UTC'), updated_at = (now() AT TIME ZONE 'UTC') WHERE id = ${id} AND to_date > (now() AT TIME ZONE 'UTC')`;
    }
    if (await hasDbChange(prisma, 'campaignArenas')) await closeCampaignSessions(tx, id);
  });
}
