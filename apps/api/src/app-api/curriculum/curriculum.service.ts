import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { PLAYABLE_LESSON_SQL } from '../accounts/default-unit.service';
import { AppError } from '../common/app-error';
import { ProfileService } from '../profile/profile.service';

type Row = Record<string, any>;

const MATERIALS = ['cheatsheet_pdf', 'summary_pdf', 'summary_video'];
/** Active Storage record types of each level (images and materials are attached to them, as in Rails). */
const RECORD = {
  grade: 'BxBlockCategories::Category',
  subject: 'BxBlockCategories::SubCategory',
  master: 'BxBlockProfile::Course',
  main: 'BxBlockProfile::Main',
  unit: 'BxBlockProfile::Unit',
  lesson: 'BxBlockProfile::Lesson',
} as const;

const pct = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.round((part * 100) / whole)) : 0);
const key = (v: unknown) => String(v);

/**
 * The curriculum of a grade: subjects > masters > mains > units > lessons, with each lesson's
 * progress and, for the Materials section, each level's files. Same data as Rails
 * BxBlockCurriculum::CurriculumsController#show, with these fixes: the grade by id (Rails used the
 * profile's grade name), every level in position order (Rails left mains and units unordered),
 * progress split into completion and accuracy (Rails counted skipped and solution-viewed exercises as
 * progress), and the lessons that can be played marked.
 */
@Injectable()
export class CurriculumService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly profiles: ProfileService,
  ) {}

  async get(accountId: bigint, gradeIdParam: number | undefined, includeMaterials: boolean) {
    const p = await this.profiles.profile(this.prisma, accountId);
    if (p.country_id == null) throw new AppError(404, 'NOT_FOUND', 'Your profile has no country');
    // The selected unit may be of another grade than the account's: without gradeId, open the grade of
    // the selected unit (where the student left off), else the account grade. The account grade is not changed.
    const current = await this.profiles.currentUnit(accountId);
    const gradeId = gradeIdParam ?? current.unit?.grade?.id ?? p.grade_id;
    if (gradeId == null) throw new AppError(404, 'NOT_FOUND', 'Your profile has no grade');
    const [grade] = await this.prisma.$queryRaw<Row[]>`SELECT id, name, position FROM categories WHERE id = ${gradeId} AND country_id = ${p.country_id}`;
    if (!grade) throw new AppError(404, 'NOT_FOUND', 'Grade not found in your country');

    const subjects = await this.prisma.$queryRaw<Row[]>`
      SELECT s.id, s.name FROM sub_categories s JOIN categories_sub_categories l ON l.sub_category_id = s.id
      WHERE l.category_id = ${gradeId} AND s.country_id = ${p.country_id} ORDER BY s.name, s.id`;
    const subjectIds = subjects.map((s) => BigInt(s.id));
    const masters = await this.prisma.$queryRaw<Row[]>`
      SELECT id, course_name AS name, sub_category_id, position FROM bx_block_profile_courses
      WHERE category_id = ${gradeId} AND sub_category_id = ANY(${subjectIds}::bigint[]) ORDER BY position NULLS LAST, id`;
    const mains = await this.prisma.$queryRaw<Row[]>`
      SELECT id, name, course_id, position FROM bx_block_profile_mains WHERE course_id = ANY(${masters.map((m) => BigInt(m.id))}::bigint[]) ORDER BY position NULLS LAST, id`;
    const units = await this.prisma.$queryRaw<Row[]>`
      SELECT id, name, main_id, position FROM bx_block_profile_units WHERE main_id = ANY(${mains.map((m) => BigInt(m.id))}::bigint[]) ORDER BY position NULLS LAST, id`;
    const lessonIds = await this.prisma.$queryRaw<Row[]>`SELECT id FROM bx_block_profile_lessons WHERE unit_id = ANY(${units.map((u) => BigInt(u.id))}::bigint[])`;
    const lessons = lessonIds.length
      ? await this.prisma.$queryRaw<Row[]>`
          SELECT l.id, l.name, l.unit_id, l.position,
                 (SELECT COUNT(*)::int FROM bx_block_profile_micro_lessons m WHERE m.lesson_id = l.id) AS micro_lessons,
                 ${PLAYABLE_LESSON_SQL} AS playable
          FROM bx_block_profile_lessons l WHERE l.id = ANY(${lessonIds.map((l) => BigInt(l.id))}::bigint[])
          ORDER BY l.position NULLS LAST, l.id`
      : [];

    const [files, progress] = await Promise.all([
      this.files({ grade: [grade], subject: subjects, master: masters, main: mains, unit: units, lesson: lessons }, includeMaterials),
      this.progress(accountId, lessons.map((l) => BigInt(l.id))),
    ]);
    const level = (kind: keyof typeof RECORD, r: Row) => {
      const f = files.get(`${kind}:${r.id}`) ?? {};
      return {
        id: Number(r.id),
        name: r.name,
        ...(r.position !== undefined ? { position: r.position ?? null } : {}),
        image: f.image ?? null,
        ...(includeMaterials ? { materials: { cheatsheetPdf: f.cheatsheet_pdf ?? null, summaryPdf: f.summary_pdf ?? null, summaryVideo: f.summary_video ?? null } } : {}),
      };
    };
    const selectedUnitId = current.unit && current.unit.grade?.id === Number(gradeId) ? current.unit.id : null;
    const selectedUnit = selectedUnitId == null ? null : units.find((u) => Number(u.id) === selectedUnitId);
    const selectedMain = selectedUnit && mains.find((m) => key(m.id) === key(selectedUnit.main_id));
    const selectedMaster = selectedMain && masters.find((m) => key(m.id) === key(selectedMain.course_id));

    return {
      grade: level('grade', grade),
      selected: selectedUnit
        ? { subjectId: Number(selectedMaster?.sub_category_id ?? null) || null, masterId: selectedMaster ? Number(selectedMaster.id) : null, mainId: selectedMain ? Number(selectedMain.id) : null, unitId: selectedUnitId }
        : null,
      subjects: subjects.map((s) => ({
        ...level('subject', s),
        masters: masters
          .filter((m) => key(m.sub_category_id) === key(s.id))
          .map((m) => ({
            ...level('master', m),
            mains: mains
              .filter((mn) => key(mn.course_id) === key(m.id))
              .map((mn) => ({
                ...level('main', mn),
                units: units
                  .filter((u) => key(u.main_id) === key(mn.id))
                  .map((u) => ({
                    ...level('unit', u),
                    backgroundImage: files.get(`unit:${u.id}`)?.background_image ?? null,
                    lessons: lessons
                      .filter((l) => key(l.unit_id) === key(u.id))
                      .map((l) => ({
                        ...level('lesson', l),
                        microLessonCount: l.micro_lessons ?? 0,
                        playable: !!l.playable,
                        progress: progress(Number(l.id), l.micro_lessons ?? 0),
                      })),
                  })),
              })),
          })),
      })),
    };
  }

  /** Signed links of each level's image, a unit's background image and, when asked, its materials (Rails: image + cheatsheet, summary PDF, summary video). */
  private async files(levels: Record<keyof typeof RECORD, Row[]>, includeMaterials: boolean) {
    const names = includeMaterials ? ['image', ...MATERIALS] : ['image'];
    const out = new Map<string, Record<string, string | null>>();
    await Promise.all(
      (Object.keys(levels) as Array<keyof typeof RECORD>).map(async (kind) => {
        const rows = levels[kind];
        if (!rows.length) return;
        const found = await this.storage.filesForMany(RECORD[kind], rows.map((r) => BigInt(r.id)), kind === 'unit' ? [...names, 'background_image'] : names);
        for (const [id, byName] of found) {
          out.set(`${kind}:${id}`, Object.fromEntries(Object.entries(byName).map(([n, f]) => [n, f?.url ?? null])));
        }
      }),
    );
    return out;
  }

  /**
   * Per lesson, from the student's sessions (both backends write the same rows):
   * - opened: micro lessons started / micro lessons (Rails first_progress);
   * - completion: exercises finished in the latest session (any result) / its exercises (Rails current_progress);
   * - accuracy: exercises right on the first attempt in the latest session / its exercises;
   * - status: in_progress while a 2.0 session can be resumed (activeSessionId), completed when one was completed, else not_started.
   */
  private async progress(accountId: bigint, lessonIds: bigint[]) {
    if (!lessonIds.length) {
      return (_lessonId: number, _microLessons: number) => ({ opened: 0, completion: 0, accuracy: 0, status: 'not_started' as 'not_started' | 'in_progress' | 'completed', activeSessionId: null as number | null, lastCompletedAt: null as string | null });
    }
    const [opened, latest, completed] = await Promise.all([
      this.prisma.$queryRaw<Row[]>`
        SELECT lesson_id, COUNT(DISTINCT micro_lesson_id)::int AS n FROM bx_block_educational_gamification_lesson_progresses
        WHERE account_id = ${accountId} AND lesson_id = ANY(${lessonIds}::bigint[]) GROUP BY lesson_id`,
      this.prisma.$queryRaw<Row[]>`
        SELECT DISTINCT ON (s.lesson_id) s.id, s.lesson_id, s.lesson_total_questions AS total,
          (SELECT COUNT(DISTINCT la.question_bank_snapshot->>'id')::int FROM lesson_attempts la WHERE la.lesson_session_id = s.id) AS closed,
          (SELECT COUNT(DISTINCT la.question_bank_snapshot->>'id')::int FROM lesson_attempts la
             WHERE la.lesson_session_id = s.id AND la.status = 0 AND la.is_retry = false) AS first_try
        FROM lesson_sessions s
        WHERE s.account_id = ${accountId} AND s.lesson_id = ANY(${lessonIds}::bigint[]) AND s.lesson_total_questions > 0
        ORDER BY s.lesson_id, s.created_at DESC, s.id DESC`,
      this.prisma.$queryRaw<Row[]>`
        SELECT lesson_id, MAX(completed_at) AS at FROM lesson_sessions
        WHERE account_id = ${accountId} AND lesson_id = ANY(${lessonIds}::bigint[]) AND status = 1 GROUP BY lesson_id`,
    ]);
    const active = await this.activeSessions(accountId, lessonIds);
    const by = (rows: Row[]) => new Map(rows.map((r) => [key(r.lesson_id), r]));
    const [o, l, c] = [by(opened), by(latest), by(completed)];
    return (lessonId: number, microLessons: number) => {
      const s = l.get(key(lessonId));
      const done = c.get(key(lessonId));
      const activeId = active.get(key(lessonId)) ?? null;
      return {
        opened: pct(o.get(key(lessonId))?.n ?? 0, microLessons),
        completion: s ? pct(s.closed, s.total) : 0,
        accuracy: s ? pct(s.first_try, s.total) : 0,
        status: (activeId != null ? 'in_progress' : done ? 'completed' : 'not_started') as 'not_started' | 'in_progress' | 'completed',
        activeSessionId: activeId,
        lastCompletedAt: done?.at ? new Date(done.at).toISOString() : null,
      };
    };
  }

  /** Resumable 2.0 sessions (started, paused or not: lesson sessions never expire), when DB change 007 is present. */
  private async activeSessions(accountId: bigint, lessonIds: bigint[]): Promise<Map<string, number>> {
    const [has] = await this.prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'lesson_sessions' AND column_name = 'flow_version') AS ok`;
    if (!has?.ok) return new Map();
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT DISTINCT ON (lesson_id) lesson_id, id FROM lesson_sessions
      WHERE account_id = ${accountId} AND lesson_id = ANY(${lessonIds}::bigint[]) AND status = 0 AND flow_version = 2
      ORDER BY lesson_id, id DESC`;
    return new Map(rows.map((r) => [key(r.lesson_id), Number(r.id)]));
  }
}
