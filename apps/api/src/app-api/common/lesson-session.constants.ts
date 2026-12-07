import { Prisma } from '@prisma/client';

/**
 * A started lesson session with no activity for this long is closed as expired; starting the lesson
 * again begins a new one. Shared by the lesson flow and the curriculum (activeSessionId).
 */
export const SESSION_IDLE_HOURS = 24;

/**
 * SQL for "the moment before which a started session counts as idle" (UTC, like the Rails timestamps).
 * `::int` is required: Prisma sends JS numbers as bigint and make_interval() only accepts integer
 * arguments ("function make_interval(hours => bigint) does not exist").
 */
export const SESSION_IDLE_CUTOFF_SQL = Prisma.sql`((now() AT TIME ZONE 'UTC') - make_interval(hours => ${SESSION_IDLE_HOURS}::int))`;
