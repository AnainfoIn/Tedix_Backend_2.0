/**
 * End-to-end tests of Shadow display (the Shadow a Weekly Challenge session shows) against a real Postgres: the admin's patterns, the
 * pick, every pattern's timing, and that it has nothing to do with unlocking Shadows. Needs TEST_DATABASE_URL pointing at a
 * throwaway database: its tables are recreated.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import { RecordsService } from '../src/admin/records/records.service';
import { AppModule } from '../src/app.module';
import { RateLimiterService } from '../src/app-api/common/rate-limiter.service';
import { setupApp } from '../src/setup-app';

const DB = process.env.TEST_DATABASE_URL;
const describeDb = DB ? describe : describe.skip;
const ROOT = join(__dirname, '..', '..', '..');
/** bcrypt of "secret123". */
const HASH = '$2a$04$aEX3E3SpgSkH/LW7CJH.puiX6W7gGQNNJ0Z3i/qm49cfgsfih/mUO';

/** Splits a SQL file into statements, keeping $$ ... $$ blocks whole; BEGIN / COMMIT / SET LOCAL dropped. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let inDollar = false;
  for (const line of sql.replace(/^\s*--.*$/gm, '').split('\n')) {
    current += `${line}\n`;
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inDollar = !inDollar;
    if (!inDollar && line.trim().endsWith(';')) {
      const s = current.trim().replace(/;$/, '').trim();
      if (s && !/^(BEGIN|COMMIT|SET LOCAL)/i.test(s)) out.push(s);
      current = '';
    }
  }
  return out;
}

jest.setTimeout(60_000);

/** A readable PNG with an alpha channel (`alpha` 6) or without (2). */
const png = (alpha: 2 | 6 = 6, n = 0) => {
  const b = Buffer.from('89504e470d0a1a0a0000000d49484452000000fa0000003208020000004f4f5d5c0000000049454e44ae426082', 'hex');
  b[25] = alpha;
  return Buffer.concat([b, Buffer.from(String(n))]);
};
/** As in the real catalogue: ids, names and the unlocking order (NoGo-AL first). */
const SHADOWS: Array<[number, number, string]> = [[1, 1, 'NoGo-AL'], [34, 2, 'Mr. Doubt'], [35, 2, 'DoNada'], [36, 2, 'Perfect'], [37, 3, 'Pingster'], [38, 3, 'SirChatALot'], [39, 3, 'BullieBullie'], [40, 4, 'LazyRay']];
const FIVE: Record<string, [number, string]> = {
  SET_INTENTION: [1, 'And what for?'],
  CONFIRM_ANSWER: [34, 'You sure?'],
  START_OR_LATER: [35, "Chill, there's still time\u2026"],
  DISTRACTION: [37, 'Ping! Ping! New message!'],
  AFTER_MISTAKE: [39, 'Hehe, wrong!'],
};

describeDb('Shadow display (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const ex: number[] = [];
  const x = (sql: string, ...v: unknown[]) => prisma.$executeRawUnsafe(sql, ...v);
  const q = <T = any>(sql: string, ...v: unknown[]) => prisma.$queryRawUnsafe<T[]>(sql, ...v);
  const now = "(now() AT TIME ZONE 'UTC')";
  const http = () => request(app.getHttpServer());
  const send = (who: string, method: 'get' | 'post', url: string, body?: object) => {
    const r = http()[method](`${who === 'boss' ? '/admin/api' : '/api/v1'}${url}`).set('Authorization', `Bearer ${tokens[who]}`);
    return body ? r.send(body) : r;
  };
  /** An edit of a Shadow, as the admin panel sends it. */
  const edit = (id: number, fields: Record<string, string>, file?: Buffer, type = 'image/png') => {
    let r = http().put(`/admin/api/shadows/${id}`).set('Authorization', `Bearer ${tokens.boss}`);
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return file ? r.attach('silhouette', file, { filename: 's.png', contentType: type }) : r;
  };
  const challenge = async (title: string, exercises = [ex[0]]) => {
    const [r] = await q(`INSERT INTO weekly_challenges (title, country_id, category_id, sub_category_id, course_id, main_id, unit_id, lesson_id, week_start_date, week_end_date, status, exercise_ids, created_at, updated_at)
      VALUES ('${title}', 1, 1, 1, 1, 1, 1, 1, ${now} - interval '1 minute', ${now} + interval '6 days', 1, ARRAY[${exercises}]::bigint[], ${now}, ${now}) RETURNING id`);
    return Number(r.id);
  };
  const listed = async (who: string, id: number) => (await send(who, 'get', '/weekly-challenges').expect(200)).body.data.challenges.find((c: any) => c.id === id);
  const start = async (who: string, id: number) => {
    const r = await send(who, 'post', `/weekly-challenges/${id}/sessions`);
    expect([r.status < 300, r.body.code]).toEqual([true, undefined]);
    return r.body.data;
  };
  const get = async (who: string, view: any) => (await send(who, 'get', `/weekly-challenge-sessions/${view.session.sessionId}`).expect(200)).body.data;
  const answer = async (who: string, view: any, right: boolean, n = 0) => {
    const e = view.exercises[n];
    const optionKeys = [e.content.options.find((o: any) => (o.text === 'Yes') === right).key];
    const r = await send(who, 'post', `/weekly-challenge-sessions/${view.session.sessionId}/exercises/${e.exerciseId}/answer`, { requestId: randomUUID(), answer: { optionKeys } });
    expect([r.status, r.body.data?.result]).toEqual([200, right ? 'correct' : 'wrong']);
    return r.body.data;
  };
  const unlocked = (who: string) => q(`SELECT shadow_id::int AS id FROM account_shadows WHERE account_id = ${ids[who]} ORDER BY id`).then((r) => r.map((s) => s.id));
  /** Only these Shadows can show themselves for now. */
  const only = async (...shadows: number[]) => {
    await x(`UPDATE active_storage_attachments SET name = 'hidden' WHERE name = 'silhouette'`);
    await x(`UPDATE active_storage_attachments SET name = 'silhouette' WHERE name = 'hidden' AND record_id = ANY($1::bigint[])`, shadows);
  };
  const all = Object.values(FIVE).map(([id]) => id);

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_JWT_SECRET = 'test-secret-test-secret-test-secret';
    process.env.APP_JWT_SECRET = 'app-test-secret-app-test-secret-app-test-secret';
    process.env.APP_WEB_URL = 'https://app.tedix.test/';
    process.env.MAIL_TRANSPORT = 'memory';
    process.env.STORAGE_SERVICE = 'memory';
    process.env.WEEKLY_SHADOW_RULE_FROM = '2000-01-03T18:30:00Z';
    prisma = new PrismaClient({ datasourceUrl: DB });
    await x('DROP SCHEMA public CASCADE');
    await x('CREATE SCHEMA public');
    for (const s of statements(readFileSync(join(ROOT, 'db', 'rails-full-schema.sql'), 'utf8'))) await x(s);
    await x('CREATE UNIQUE INDEX IF NOT EXISTS index_accounts_on_email ON accounts (email)');
    await x(`INSERT INTO account_block_countries (id, name, alpha2, alpha3, country_code, created_at, updated_at) VALUES (1, 'Romania', 'RO', 'ROU', '40', ${now}, ${now})`);
    await x(`INSERT INTO bx_block_language_options_languages (id, name, language_code, emoji_flag, created_at, updated_at) VALUES (1, 'Romanian', 'ROU', 'x', ${now}, ${now})`);
    await x(`INSERT INTO categories (id, name, country_id, created_at, updated_at) VALUES (1, '9', 1, ${now}, ${now})`);
    await x(`INSERT INTO sub_categories (id, name, country_id, created_at, updated_at) VALUES (1, 'Matematica', 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_courses (id, course_name, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, 'Algebra', 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_mains (id, name, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, '1 Multimi', 1, 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_units (id, name, main_id, course_id, category_id, sub_category_id, country_id, created_at, updated_at) VALUES (1, '1 Numere', 1, 1, 1, 1, 1, ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_lessons (id, name, position, unit_id, course_id, category_id, sub_category_id, main_id, country_id, start_date, end_date, created_at, updated_at)
             VALUES (1, 'Lesson', 1, 1, 1, 1, 1, 1, 1, now(), now(), ${now}, ${now})`);
    await x(`INSERT INTO bx_block_profile_micro_lessons (id, name, lesson_id, course_id, category_id, sub_category_id, main_id, unit_id, micro_lesson_type, country_id, created_at, updated_at)
             VALUES (1, 'Micro', 1, 1, 1, 1, 1, 1, 1, 1, ${now}, ${now})`);
    for (const e of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const [a] = await q(`INSERT INTO bx_block_assessmenttest_assessments (name, lesson_id, micro_lesson_id, category_type, category_id, sub_category_id, course_id, main_id, unit_id, country_id, created_at, updated_at)
        VALUES ('E${e}', 1, 1, 2, 1, 1, 1, 1, 1, 1, ${now}, ${now}) RETURNING id`);
      ex.push(Number(a.id));
      const [qb] = await q(`INSERT INTO bx_block_assessmenttest_questionbanks (assessment_id, question, solution, hint, question_type, questionbank_type, created_at, updated_at)
        VALUES (${a.id}, 'E${e}?', 'Yes it is', 'Think', 2, 'regular', ${now}, ${now}) RETURNING id`);
      const [g] = await q(`INSERT INTO answer_option_groups (questionbank_id, created_at, updated_at) VALUES (${qb.id}, ${now}, ${now}) RETURNING id`);
      await x(`INSERT INTO bx_block_assessmenttest_answer_options (answer_option_group_id, option, is_correct, sequence_number, created_at, updated_at)
               VALUES (${g.id}, 'Yes', true, 1, ${now}, ${now}), (${g.id}, 'No', false, 2, ${now}, ${now})`);
    }
    await x(`INSERT INTO bx_block_educational_gamification_event_points (category_type, key, description, xp, created_at, updated_at) VALUES
      (0, 'competition_question_correct_first_attempt', 'Correct', 10, ${now}, ${now}), (0, 'competition_question_correct_after_retry', 'Correct after retry', 5, ${now}, ${now})`);
    await x(`INSERT INTO shields (id, name, content, xp_multiplier, duration_value, duration_unit, active, created_at, updated_at) VALUES (1, 'FOCUS', 'c', 2, 3, 'days', true, '2026-01-01', ${now}), (2, 'INDEPENDENT', 'c', 2, 3, 'days', true, '2026-01-02', ${now})`);
    await x(`INSERT INTO shadow_categories (id, shield_id, name, position, created_at, updated_at) VALUES (1, 1, 'Goal', 1, ${now}, ${now}), (2, 1, 'Inner weakness', 2, ${now}, ${now}), (3, 1, 'Outer noise', 3, ${now}, ${now}), (4, 2, 'Independence', 1, ${now}, ${now})`);
    for (const [id, category, name] of SHADOWS) await x(`INSERT INTO shadows (id, shadow_category_id, name, tagline, content, created_at, updated_at) VALUES (${id}, ${category}, '${name}', 'tag', 'content', timestamp '2026-01-01' + interval '${id} hours', ${now})`);
    await x(`INSERT INTO active_storage_blobs (key, filename, byte_size, checksum, service_name, created_at) SELECT 'colour' || id, id || '.png', 1, 'x', 'minio', ${now} FROM shadows`);
    await x(`INSERT INTO active_storage_attachments (name, record_type, record_id, blob_id, created_at) SELECT 'image', 'BxBlockEducationalGamification::Shadow', s.id, b.id, ${now} FROM shadows s JOIN active_storage_blobs b ON b.key = 'colour' || s.id`);
    await x(`INSERT INTO roles (id, name, created_at, updated_at) VALUES (1, 'Admin', ${now}, ${now}), (2, 'Student', ${now}, ${now})`);
    await x(`INSERT INTO admin_users (email, encrypted_password, role_id, created_at, updated_at) VALUES ('boss@tedix.test', '${HASH}', 1, ${now}, ${now})`);
    for (const who of ['ana', 'bea', 'cai', 'dan', 'eva', 'fay', 'gil', 'hal']) {
      const [a] = await q(`INSERT INTO accounts (email, password_digest, activated, type, role_id, app_language_id, status, total_xp, created_at, updated_at)
        VALUES ('${who}@tedix.test', '${HASH}', true, 'EmailAccount', 2, 1, 0, 0, ${now}, ${now}) RETURNING id`);
      ids[who] = Number(a.id);
      await x(`INSERT INTO bx_block_profile_profiles (account_id, user_name, category_id, country_id, created_at, updated_at) VALUES (${a.id}, '${who}', 1, 1, ${now}, ${now})`);
    }
    const dir = join(ROOT, 'db', 'changes');
    for (const change of readdirSync(dir).filter((d) => /^\d{3}-/.test(d)).sort()) {
      if (change.startsWith('028')) continue; // the first test runs without it
      await prisma.$transaction(statements(readFileSync(join(dir, change, 'up.sql'), 'utf8')).map((s) => prisma.$executeRawUnsafe(s)));
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, { serveAdmin: false });
    await app.init();
    for (const who of Object.keys(ids)) tokens[who] = (await http().post('/api/v1/auth/login').send({ email: `${who}@tedix.test`, password: 'secret123' }).expect(200)).body.data.accessToken;
    tokens.boss = (await http().post('/admin/api/auth/login').send({ email: 'boss@tedix.test', password: 'secret123' })).body.data.token;
  }, 180_000);

  beforeEach(() => (app.get(RateLimiterService) as unknown as { buckets: Map<string, unknown> }).buckets.clear());
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    delete process.env.STORAGE_SERVICE;
    delete process.env.WEEKLY_SHADOW_RULE_FROM;
  });

  let early: any;
  it('before change 028: the Weekly Challenge and the Shadows admin work as ever; a pattern is refused with the reason', async () => {
    const id = await challenge('Early');
    expect((await listed('ana', id)).shadowDisplay).toBeNull();
    early = await start('ana', id);
    expect(early.shadowDisplay).toBeNull();
    expect((await send('boss', 'get', '/shadows').expect(200)).body.total).toBe(8);
    expect((await edit(36, { tagline: 'Nearly' })).status).toBe(200);
    const refused = await edit(36, { displayPattern: 'DISTRACTION', displayLine: 'Hey' });
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([422, expect.stringMatching(/change 028/)]);
  });

  it('change 028 gives the five Shadows of the design their pattern and line; without silhouettes nothing is shown yet', async () => {
    const sql = readFileSync(join(ROOT, 'db', 'changes', '028-shadow-display', 'up.sql'), 'utf8');
    await prisma.$transaction(statements(sql).map((s) => prisma.$executeRawUnsafe(s)));
    // The admin reads the columns once: a restart in real life.
    (app.get(RecordsService) as unknown as { columns: unknown }).columns = undefined;
    const rows = await q('SELECT id::int AS id, display_pattern AS p, display_line AS l FROM shadows ORDER BY id');
    expect(Object.fromEntries(rows.filter((r) => r.p).map((r) => [r.p, [r.id, r.l]]))).toEqual(FIVE);
    expect(rows.filter((r) => !r.p).map((r) => r.id)).toEqual([36, 38, 40]);
    expect((await get('ana', early)).shadowDisplay).toBeNull(); // a session started before
    const id = await challenge('No silhouettes');
    expect([(await listed('bea', id)).shadowDisplay, (await start('bea', id)).shadowDisplay]).toEqual([null, null]);
  });

  it('admin: optional; a pattern needs its line and a transparent PNG silhouette; it can be taken away again', async () => {
    const fields = async (r: request.Test) => {
      const res = await r;
      return [res.status, Object.keys(res.body.errors ?? {}).sort()];
    };
    expect(await fields(edit(40, { displayPattern: 'DISTRACTION' }))).toEqual([422, ['displayLine', 'silhouette']]);
    expect(await fields(edit(40, { displayPattern: 'DISTRACTION', displayLine: 'Later...' }))).toEqual([422, ['silhouette']]);
    expect(await fields(edit(40, { displayPattern: 'NOPE', displayLine: 'Later...' }, png()))).toEqual([422, ['displayPattern']]);
    expect(await fields(edit(40, { displayPattern: 'DISTRACTION', displayLine: 'x'.repeat(61) }, png()))).toEqual([422, ['displayLine']]);
    for (const bad of [png(2), Buffer.from('nope')]) expect(await fields(edit(40, { displayPattern: 'DISTRACTION', displayLine: 'Later...' }, bad))).toEqual([422, ['silhouette']]);
    expect(await fields(edit(40, { displayPattern: 'DISTRACTION', displayLine: 'Later...' }, png(), 'image/jpeg'))).toEqual([422, ['silhouette']]);
    const saved = await edit(40, { displayPattern: 'DISTRACTION', displayLine: ' Later...  ' }, png());
    expect([saved.status, saved.body.data.displayPattern, saved.body.data.displayLine, !!saved.body.data.silhouette]).toEqual([200, 'DISTRACTION', 'Later...', true]);
    // Neither may go while the pattern stays; other edits do not ask for them again; a new silhouette keeps the old one.
    expect(await fields(edit(40, { displayLine: '' }))).toEqual([422, ['displayLine']]);
    expect(await fields(edit(40, { removeSilhouette: 'true' }))).toEqual([422, ['silhouette']]);
    expect((await edit(40, { tagline: 'Be proactive' })).status).toBe(200);
    expect((await edit(40, {}, png(6, 2))).body.data.previousSilhouettes).toHaveLength(1);
    const cleared = await edit(40, { displayPattern: '', displayLine: '', removeSilhouette: 'true' });
    expect([cleared.status, cleared.body.data.displayPattern, cleared.body.data.silhouette]).toEqual([200, null, null]);
    // The catalogue stays protected.
    expect((await edit(40, { shadowCategoryId: '1' })).status).toBe(422);
    // The five of the design only miss their silhouette.
    for (const id of all) expect((await edit(id, {}, png(6, id))).status).toBe(200);
  });

  it('one Shadow per student and challenge: the same in the list, at the start, after a refresh and on resume', async () => {
    const id = await challenge('Stable', ex);
    const seen = new Set<number>();
    for (const who of ['ana', 'bea', 'cai', 'dan', 'eva', 'fay', 'gil', 'hal']) {
      const shown = (await listed(who, id)).shadowDisplay;
      expect([all.includes(shown.shadowId), shown.pending, shown.exerciseId]).toEqual([true, true, null]);
      expect(shown.silhouetteUrl).toEqual(expect.any(String));
      expect(shown.silhouetteUrl).not.toMatch(/colour/); // never the picture of a Shadow not unlocked
      expect((await listed(who, id)).shadowDisplay).toEqual(shown);
      seen.add(shown.shadowId);
      const view = await start(who, id);
      expect([view.shadowDisplay.shadowId, view.shadowDisplay.pattern, view.shadowDisplay.line]).toEqual([shown.shadowId, shown.pattern, shown.line]);
      expect(view.shadowDisplay.exerciseId === null || ex.includes(view.shadowDisplay.exerciseId)).toBe(true);
      for (const again of [await get(who, view), await start(who, id), (await send(who, 'get', '/weekly-challenge-sessions/current')).body.data]) expect(again.shadowDisplay).toEqual(view.shadowDisplay);
      expect((await listed(who, id)).shadowDisplay).toEqual(view.shadowDisplay);
    }
    expect(seen.size).toBeGreaterThan(1);
    expect(await q('SELECT COUNT(*)::int AS n FROM account_shadows')).toEqual([{ n: 0 }]);
  });

  it('an admin changing the Shadow does not change a session in progress; the next one follows', async () => {
    await only(34);
    const id = await challenge('Frozen');
    const view = await start('ana', id);
    expect(view.shadowDisplay).toMatchObject({ shadowId: 34, pattern: 'CONFIRM_ANSWER', line: 'You sure?', exerciseId: ex[0] });
    await edit(34, { displayPattern: 'AFTER_MISTAKE', displayLine: 'Told you' }).expect(200);
    expect((await get('ana', view)).shadowDisplay).toEqual(view.shadowDisplay);
    expect((await listed('bea', id)).shadowDisplay).toMatchObject({ shadowId: 34, pattern: 'AFTER_MISTAKE', line: 'Told you' });
    await edit(34, { displayPattern: 'CONFIRM_ANSWER', displayLine: 'You sure?' }).expect(200);
    // Its Shield switched off: not offered any more, still there for who started.
    await x('UPDATE shields SET active = false WHERE id = 1');
    expect([(await listed('bea', id)).shadowDisplay, (await get('ana', view)).shadowDisplay?.shadowId]).toEqual([null, 34]);
    await x('UPDATE shields SET active = true WHERE id = 1');
  });

  it('each pattern: its moment, timing and buttons, and pending only until its moment has passed', async () => {
    const expected: Record<string, object> = {
      SET_INTENTION: { moment: 'BEFORE_START', delayMs: 0, durationMs: null, pausesTimer: false },
      START_OR_LATER: { moment: 'BEFORE_START', delayMs: 0, durationMs: null, pausesTimer: false },
      DISTRACTION: { moment: 'ON_QUESTION', delayMs: 1800, durationMs: 4500, pausesTimer: false },
      CONFIRM_ANSWER: { moment: 'BEFORE_SUBMIT', delayMs: 0, durationMs: null, pausesTimer: true },
      AFTER_MISTAKE: { moment: 'AFTER_MISTAKE', delayMs: 900, durationMs: null, pausesTimer: false },
    };
    for (const [pattern, [shadowId, line]] of Object.entries(FIVE)) {
      await only(shadowId);
      const id = await challenge(pattern, ex);
      expect((await listed('cai', id)).shadowDisplay).toMatchObject({ shadowId, pattern, line, pending: true, exerciseId: null, ...expected[pattern] });
      const view = await start('cai', id);
      const before = pattern === 'SET_INTENTION' || pattern === 'START_OR_LATER';
      const one = pattern === 'DISTRACTION' || pattern === 'CONFIRM_ANSWER';
      expect([pattern, view.shadowDisplay.pending, view.shadowDisplay.exerciseId === null]).toEqual([pattern, !before, !one]);
      if (before) continue;
      // Up to its question it is still ahead; a wrong answer there (or any first mistake) is its moment.
      const at = one ? view.exercises.findIndex((e: any) => e.exerciseId === view.shadowDisplay.exerciseId) : 0;
      for (let n = 0; n < at; n++) await answer('cai', view, true, n);
      expect((await get('cai', view)).shadowDisplay.pending).toBe(true);
      await answer('cai', view, false, at);
      expect([pattern, (await get('cai', view)).shadowDisplay.pending]).toEqual([pattern, false]);
    }
  });

  it('stopping the timer for the doubt uses pause and start: the time on screen is not counted, the answer is taken as ever', async () => {
    await only(34);
    const id = await challenge('Doubt');
    const view = await start('dan', id);
    const url = `/weekly-challenge-sessions/${view.session.sessionId}`;
    expect((await send('dan', 'post', `${url}/pause`).expect(200)).body.data.paused).toBe(true);
    await x(`UPDATE weekly_challenge_sessions SET last_activity_at = last_activity_at - interval '100 seconds', paused_at = paused_at - interval '100 seconds' WHERE id = ${view.session.sessionId}`);
    const back = await start('dan', id);
    expect([back.session.resumed, back.session.remainingSeconds > 290, back.shadowDisplay.pending]).toEqual([true, true, true]);
    expect((await answer('dan', back, true)).session.status).toBe('completed');
    // Over: nothing to show any more.
    expect([(await get('dan', view)).shadowDisplay, (await listed('dan', id)).shadowDisplay]).toEqual([null, null]);
  });

  it('separate from unlocking: the student meets one Shadow and unlocks the next of the sequence, whichever was shown', async () => {
    const back = (id: number, days: number) => x(`UPDATE weekly_challenges SET week_start_date = week_start_date - interval '${days} days', week_end_date = week_end_date - interval '${days} days' WHERE id = ${id}`);
    await x('UPDATE weekly_challenges SET status = 0'); // only the challenges of this test count for its student
    let week = 60;
    const twoCorrect = async (shown: number) => {
      await only(shown);
      for (let n = 0; n < 2; n++) {
        const id = await challenge(`Week ${week}`);
        const view = await start('eva', id);
        expect(view.shadowDisplay.shadowId).toBe(shown);
        await answer('eva', view, true);
        await back(id, (week -= 7) + 7);
      }
      return (await send('eva', 'post', '/weekly-challenges/shadow').expect(200)).body.data;
    };
    // BullieBullie shown: NoGo-AL, the first of the sequence, is unlocked. Then NoGo-AL (already unlocked) shown: Mr. Doubt.
    expect(await twoCorrect(39)).toMatchObject({ reward: 'shadow', shadow: { id: 1, name: 'NoGo-AL' } });
    expect(await unlocked('eva')).toEqual([1]);
    expect(await twoCorrect(1)).toMatchObject({ reward: 'shadow', shadow: { id: 34, name: 'Mr. Doubt' } });
    // No Shadow shown at all: the sequence goes on.
    await only();
    const id = [await challenge('A'), await challenge('B')];
    for (const [n, c] of id.entries()) {
      const view = await start('eva', c);
      expect(view.shadowDisplay).toBeNull();
      await answer('eva', view, true);
      await back(c, 14 - n * 7);
    }
    expect((await send('eva', 'post', '/weekly-challenges/shadow').expect(200)).body.data.shadow.name).toBe('DoNada');
    expect((await send('eva', 'post', '/weekly-challenges/shadow')).body.code).toBe('SHADOW_NOT_EARNED');
    expect(await unlocked('eva')).toEqual([1, 34, 35]);
  });

  it('two starts at once store one; a failure shows no Shadow and never stops the challenge', async () => {
    await only(...all);
    const id = await challenge('Race');
    const both = await Promise.all([start('fay', id), start('fay', id)]);
    expect(both[0].shadowDisplay).toEqual(both[1].shadowDisplay);
    expect(await q(`SELECT COUNT(*)::int AS n FROM session_shadow_displays WHERE session_id = ${both[0].session.sessionId}`)).toEqual([{ n: 1 }]);
    await x('ALTER TABLE session_shadow_displays ADD CONSTRAINT test_broken CHECK (false) NOT VALID');
    try {
      const view = await start('gil', id);
      expect([view.session.status, view.shadowDisplay]).toEqual(['started', null]);
      expect((await answer('gil', view, true)).session.status).toBe('completed');
    } finally {
      await x('ALTER TABLE session_shadow_displays DROP CONSTRAINT test_broken');
    }
  });

  it('only the Weekly Challenge shows one for now: Puzzle Mix answers as before', async () => {
    const run = await send('hal', 'post', '/puzzle-mix/1/sessions');
    expect([run.status, 'shadowDisplay' in run.body.data]).toEqual([201, false]);
  });

  it('the database: a pattern needs a line; the undo leaves what students unlocked', async () => {
    await expect(x(`UPDATE shadows SET display_pattern = 'DISTRACTION' WHERE id = 36`)).rejects.toThrow(/shadows_display_needs_line/);
    const down = statements(readFileSync(join(ROOT, 'db', 'changes', '028-shadow-display', 'down.sql'), 'utf8'));
    await prisma.$transaction(down.map((s) => prisma.$executeRawUnsafe(s)));
    expect(await unlocked('eva')).toEqual([1, 34, 35]);
    expect(await q(`SELECT COUNT(*)::int AS n FROM active_storage_attachments WHERE record_type LIKE '%Shadow' AND name = 'image'`)).toEqual([{ n: 8 }]);
  });
});
