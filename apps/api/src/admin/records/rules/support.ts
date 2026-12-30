import { registerHooks } from '../hooks';

/** A report of the 2.0 app that becomes Resolved: its student hears that it helped, once per exercise or summary. */
registerHooks('report_problems', {
  async afterSave({ prisma, notifications }, id, data, before) {
    if (data.status !== 'resolved' || !before || before.status === 'resolved' || !(await notifications.ready())) return;
    const [r] = await prisma.$queryRawUnsafe<{ user_id: bigint | null; exercise_id: bigint | null; lesson_id: bigint | null; lesson: string | null; flow: string | null }[]>(
      `SELECT r.user_id, r.exercise_id, r.lesson_id, r.flow, l.name AS lesson FROM bx_block_request_management_report_problems r LEFT JOIN bx_block_profile_lessons l ON l.id = r.lesson_id WHERE r.id = $1`,
      id,
    );
    if (!r?.user_id || !r.flow) return;
    const about = r.exercise_id ? `exercise:${r.exercise_id}` : `lesson:${r.lesson_id}`;
    await notifications.addSafely([{ accountId: r.user_id, kind: 'report_resolved', key: `report_resolved:${about}:${r.user_id}`, data: { exerciseId: r.exercise_id ? Number(r.exercise_id) : null, lesson: r.lesson } }]);
  },
});
