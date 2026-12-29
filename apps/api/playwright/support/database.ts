import { PrismaClient } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { statements } from '../../test/support/sql';

const DB_DIR = join(__dirname, '..', '..', '..', '..', 'db');
const NOW = "(now() AT TIME ZONE 'UTC')";

/** bcrypt of "secret123". */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';

/** Deletes everything in the database, then creates the tables, the db/changes and the data below. */
export async function prepareDatabase(url: string): Promise<void> {
  const prisma = new PrismaClient({ datasourceUrl: url });
  const run = (sql: string) => prisma.$executeRawUnsafe(sql);
  const insert = async (sql: string) => Number((await prisma.$queryRawUnsafe<{ id: bigint }[]>(`${sql} RETURNING id`))[0].id);
  try {
    await run('DROP SCHEMA public CASCADE');
    await run('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(DB_DIR, 'rails-full-schema.sql'), 'utf8'))) await run(s);
    await run('CREATE UNIQUE INDEX IF NOT EXISTS index_accounts_on_email ON accounts (email)');
    await seed(run, insert);
    for (const change of readdirSync(join(DB_DIR, 'changes')).filter((d) => /^\d{3}-/.test(d)).sort()) {
      const sql = readFileSync(join(DB_DIR, 'changes', change, 'up.sql'), 'utf8');
      await prisma.$transaction(statements(sql).map((s) => prisma.$executeRawUnsafe(s)));
    }
    // One live weekly challenge, with the first question of lesson 1 (its columns come from the changes).
    await run(`INSERT INTO weekly_challenges (id, title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
      SELECT 1, 'Playwright week', 1, 1, 1, 1, 1, 2, 1, ${NOW} - interval '1 minute', ${NOW} + interval '6 days', 1, ARRAY[MIN(id)]::bigint[], ${NOW}, ${NOW}
      FROM bx_block_assessmenttest_assessments WHERE lesson_id = 1`);
  } finally {
    await prisma.$disconnect();
  }
}

type Run = (sql: string) => Promise<number>;

/**
 * Romania, grade 9, Matematica, Algebra: unit 2 (lessons 1 and 2) comes first, then unit 1 (lesson 3). Each lesson has ten
 * questions, answered "Yes". Accounts: admin@tedix.test and the students of STUDENTS, password "secret123".
 */
async function seed(run: Run, insert: Run) {
  await run(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${NOW}, ${NOW}), (2, 'Student', ${NOW}, ${NOW}), (3, 'Teacher', ${NOW}, ${NOW})`);
  await run(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at)
    VALUES (1, 'Romanian', 'ROU', 'x', ${NOW}, ${NOW}), (2, 'English', 'GBR', 'x', ${NOW}, ${NOW})`);
  await run(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${NOW}, ${NOW})`);
  await run(`INSERT INTO account_block_cities (id, name, country_id, created_at, updated_at) VALUES (1, 'Cluj-Napoca', 1, ${NOW}, ${NOW})`);
  await run(`INSERT INTO account_block_schools (id, name, city_id, created_at, updated_at) VALUES (1, 'Liceul 1', 1, ${NOW}, ${NOW})`);
  await run(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, '9', 1, ${NOW}, ${NOW})`);
  await run(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Matematica', 1, ${NOW}, ${NOW})`);
  await run('INSERT INTO categories_sub_categories (category_id, sub_category_id) VALUES (1, 1)');
  await run(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Algebra', 1, 1, 1, ${NOW}, ${NOW})`);
  await run(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, '1 Multimi', 1, 1, 1, 1, ${NOW}, ${NOW})`);
  await run(`INSERT INTO bx_block_profile_units (id, name, position, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at)
    VALUES (1, '2 Propozitii', 2, 1, 1, 1, 1, 1, ${NOW}, ${NOW}), (2, '1 Multimea numerelor reale', 1, 1, 1, 1, 1, 1, ${NOW}, ${NOW})`);

  for (const [lesson, unit] of [[1, 2], [2, 2], [3, 1]]) {
    await run(`INSERT INTO bx_block_profile_lessons (id, name, position, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
      VALUES (${lesson}, 'Lesson ${lesson}', ${lesson}, ${unit}, 1, 1, 1, 1, 1, now(), now(), ${NOW}, ${NOW})`);
    await run(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
      VALUES (${lesson}, 'Micro ${lesson}', ${lesson}, 1, 1, 1, 1, ${unit}, 1, 1, ${NOW}, ${NOW})`);
    for (let i = 1; i <= 10; i++) {
      const exercise = await insert(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
        VALUES ('L${lesson}E${i}', ${lesson}, ${lesson}, 2, 1, 1, 1, 1, ${unit}, 1, ${NOW}, ${NOW})`);
      const question = await insert(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
        VALUES (${exercise}, 'L${lesson}E${i}?', 'Yes it is', 'Think', 2, 'regular', ${NOW}, ${NOW})`);
      const group = await insert(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${question}, ${NOW}, ${NOW})`);
      await run(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
        VALUES (${group}, 'Yes', true, 1, ${NOW}, ${NOW}), (${group}, 'No', false, 2, ${NOW}, ${NOW})`);
    }
  }
  await run(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
    (0, 'lesson_question_correct_first_attempt', 'Lesson correct', 10, ${NOW}, ${NOW}), (0, 'lesson_question_correct_after_retry', 'Lesson after retry', 5, ${NOW}, ${NOW}),
    (0, 'competition_question_correct_first_attempt', 'Correct', 10, ${NOW}, ${NOW}), (0, 'competition_question_correct_after_retry', 'Correct after retry', 5, ${NOW}, ${NOW})`);

  await run(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'S', 'c', 1, 1, 0, true, ${NOW}, ${NOW})`);
  await run(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Speed', 1, ${NOW}, ${NOW})`);
  for (let i = 1; i <= 5; i++) await run(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (${i}, 1, 'Shadow ${i}', 't', 'c', ${NOW}, ${NOW})`);

  await run(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('admin@tedix.test', '${HASH}', 1, ${NOW}, ${NOW})`);
  for (const name of STUDENTS) {
    const id = await insert(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
      VALUES ('${name}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${NOW}, ${NOW})`);
    await run(`INSERT INTO bx_block_profile_profiles (account_id, user_name, first_name, last_name, city, school, category_id, country_id, created_at, updated_at)
      VALUES (${id}, '${name}', 'Maria', 'Popescu', 'Cluj-Napoca', 'Liceul 1', 1, 1, ${NOW}, ${NOW})`);
  }
}

/** One student for each test that changes something, so tests can run at the same time. */
export const STUDENTS = [
  'login', 'limited', 'refresh', 'logout', 'reset', 'intruder', 'owner', 'access', 'unit', 'lesson', 'leak', 'twice', 'pause', 'exit',
  'mix', 'mixlimit', 'training', 'weekly', 'arena', 'editor', 'wrongpass', 'newpass', 'leaver', 'parent', 'contact', 'payer', 'suspended',
] as const;
export type Student = (typeof STUDENTS)[number];
