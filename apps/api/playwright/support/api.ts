import { APIRequestContext, APIResponse, expect, test as base } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { randomInt, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import type { Student } from './database';
import { MAIL_LOG, testDatabaseUrl } from './environment';

export const PASSWORD = 'secret123';

export interface Answer {
  status: number;
  /** `data` of the answer (null when it failed). */
  data: any;
  /** The error's code, e.g. VALIDATION_FAILED. */
  code?: string;
  errors?: Record<string, string[]>;
  body: any;
}

type Options = { token?: string; body?: object };

/** Calls to the API as one client: its own IP address, so the rate limits of other tests don't reach it. */
export class Api {
  private readonly ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

  constructor(private readonly request: APIRequestContext) {}

  /** A call to the app API (/api/v1). */
  app(method: string, path: string, options: Options = {}): Promise<Answer> {
    return this.call(method, `/api/v1${path}`, options);
  }

  /** A call to the admin API (/admin/api). */
  admin(method: string, path: string, options: Options = {}): Promise<Answer> {
    return this.call(method, `/admin/api${path}`, options);
  }

  async call(method: string, path: string, { token, body }: Options = {}): Promise<Answer> {
    const headers: Record<string, string> = { 'X-Forwarded-For': this.ip };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res: APIResponse = await this.request.fetch(path, { method, headers, data: body });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* no body, or not JSON */
    }
    return { status: res.status(), data: json?.data ?? null, code: json?.code, errors: json?.errors, body: json };
  }

  login(email: string, password = PASSWORD): Promise<Answer> {
    return this.app('POST', '/auth/login', { body: { email, password } });
  }

  /** Signs a student of the seed in. */
  async student(name: Student): Promise<Player> {
    const answer = await this.login(`${name}@tedix.test`);
    expect(answer.status, `login of ${name}: ${answer.code}`).toBe(200);
    return new Player(this, answer.data.accessToken, answer.data.refreshToken);
  }

  async guest(): Promise<Player> {
    const answer = await this.app('POST', '/guest/start', { body: { deviceId: `playwright-${randomUUID()}` } });
    expect(answer.status, `guest start: ${answer.code}`).toBe(200);
    return new Player(this, answer.data.session.accessToken, answer.data.session.refreshToken);
  }

  /** Both sign-up screens; the account then waits for its verification link. */
  async signUp(email: string, extra: object = {}): Promise<Answer> {
    const start = await this.app('POST', '/signup/start', { body: { email, password: 'Tedix2026', passwordConfirmation: 'Tedix2026' } });
    expect(start.status, `sign-up of ${email}: ${start.code}`).toBe(200);
    return this.app('POST', '/signup/complete', {
      body: { signupToken: start.data.signupToken, userName: start.data.suggestedUserName, countryId: 1, gradeId: 1, ...extra },
    });
  }

  async adminToken(): Promise<string> {
    const answer = await this.admin('POST', '/auth/login', { body: { email: 'admin@tedix.test', password: PASSWORD } });
    expect(answer.status).toBe(200);
    return answer.data.token;
  }
}

/** Someone signed in: a student or a guest. */
export class Player {
  constructor(
    private readonly api: Api,
    readonly accessToken: string,
    readonly refreshToken: string,
  ) {}

  /** The account's id (the token's subject). */
  get id(): number {
    return Number(JSON.parse(Buffer.from(this.accessToken.split('.')[1], 'base64url').toString()).sub);
  }
  get(path: string) {
    return this.api.app('GET', path, { token: this.accessToken });
  }
  post(path: string, body: object = {}) {
    return this.api.app('POST', path, { token: this.accessToken, body });
  }
  put(path: string, body: object) {
    return this.api.app('PUT', path, { token: this.accessToken, body });
  }
  patch(path: string, body: object) {
    return this.api.app('PATCH', path, { token: this.accessToken, body });
  }

  /** Answers one exercise of a run. "Yes" is the right answer of every seeded question. */
  answer(sessions: string, sessionId: number, exercise: any, right: boolean, requestId: string = randomUUID()) {
    const key = exercise.content.options.find((o: any) => (o.text === 'Yes') === right).key;
    return this.post(`${sessions}/${sessionId}/exercises/${exercise.exerciseId}/answer`, { requestId, answer: { optionKeys: [key] } });
  }

  /** Plays a run until it ends: right answers, except the first `skipped` questions (a wrong answer, then Skip). Returns the last session. */
  async play(sessions: string, view: any, skipped = 0): Promise<any> {
    const exercises: any[] = view.exercises ?? view.microLessons.flatMap((m: any) => m.exercises);
    let session = view.session;
    for (let i = 0; session.status === 'started' && session.nextExerciseId; i++) {
      const exercise =
        (session.nextPosition && exercises.find((e) => e.position === session.nextPosition)) || exercises.find((e) => e.exerciseId === session.nextExerciseId);
      let step: Answer;
      if (i < skipped) {
        await this.answer(sessions, session.sessionId, exercise, false);
        step = await this.post(`${sessions}/${session.sessionId}/exercises/${exercise.exerciseId}/skip`, { requestId: randomUUID() });
      } else {
        step = await this.answer(sessions, session.sessionId, exercise, true);
      }
      expect(step.status, `question ${i + 1}: ${step.code}`).toBe(200);
      session = step.data.session;
    }
    return session;
  }
}

/** The token of the newest link emailed to an address. */
export async function emailedToken(address: string): Promise<string> {
  let token: string | undefined;
  await expect
    .poll(() => {
      const last = readFileSync(MAIL_LOG, 'utf8').split('Email to ').filter((mail) => mail.startsWith(`${address}: `) && /token=/.test(mail)).pop();
      return (token = last?.match(/token=([^\s&]+)/)?.[1]);
    }, { message: `an email with a link to ${address}` })
    .toBeTruthy();
  return token!;
}

/** `api`: this test's client. `db`: the test database, to move clocks back instead of waiting. */
export const test = base.extend<{ api: Api }, { db: PrismaClient }>({
  api: async ({ request }, use) => use(new Api(request)),
  db: [
    async ({}, use) => {
      const db = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
      await use(db);
      await db.$disconnect();
    },
    { scope: 'worker' },
  ],
});
export { expect };
