import { randomUUID } from 'crypto';
import { expect, test } from '../support/api';

test.describe('Home', { tag: '@home' }, () => {
  test('HOME-01 the curriculum holds the lessons of each unit', async ({ api }) => {
    const student = await api.student('unit');
    const { status, data } = await student.get('/curriculum?gradeId=1');
    expect(status).toBe(200);
    const units = data.subjects[0].masters[0].mains[0].units;
    expect(units.map((u: any) => [u.id, u.lessons.map((l: any) => l.id)])).toEqual([[2, [1, 2]], [1, [3]]]);
  });

  test('HOME-02 the chosen unit is remembered', async ({ api }) => {
    const student = await api.student('unit');
    expect((await student.put('/me/unit', { unitId: 1 })).status).toBe(200);
    expect((await student.get('/me/unit')).data.unit.id).toBe(1);
    expect((await student.put('/me/unit', { unitId: 999 })).status).toBeGreaterThanOrEqual(400);
  });
});

test.describe('Lesson', { tag: '@lesson' }, () => {
  test('LESSON-01 ten right answers complete the lesson and give 100 XP', async ({ api }) => {
    const student = await api.student('lesson');
    const start = await student.post('/lessons/1/sessions');
    expect(start.status).toBe(201);
    const session = await student.play('/lesson-sessions', start.data);
    expect(session.status).toBe('completed');
    expect((await student.get('/me')).data.xp.total).toBeGreaterThanOrEqual(100);
    const lesson = (await student.get('/curriculum?gradeId=1')).data.subjects[0].masters[0].mains[0].units[0].lessons[0];
    expect(lesson.progress.status).toBe('completed');
  });

  test('LESSON-02 the questions do not give away the answers', async ({ api }) => {
    const student = await api.student('leak');
    const { data } = await student.post('/lessons/1/sessions');
    // The solution and the hint of every seeded question.
    expect(JSON.stringify(data)).not.toMatch(/Yes it is|Think|isCorrect|is_correct/);
  });

  test('LESSON-03 the same tap sent twice counts once', async ({ api }) => {
    const student = await api.student('twice');
    const { data } = await student.post('/lessons/1/sessions');
    const { sessionId } = data.session;
    const exercise = data.microLessons[0].exercises[0];
    const requestId = randomUUID();
    const first = await student.answer('/lesson-sessions', sessionId, exercise, true, requestId);
    const again = await student.answer('/lesson-sessions', sessionId, exercise, true, requestId);
    expect([first.status, first.data.xpAwarded, again.status]).toEqual([200, 10, 200]);
    expect((await student.get('/me')).data.xp.total).toBe(10);
  });

  test('LESSON-04 a paused lesson goes on where it stopped', async ({ api }) => {
    const student = await api.student('pause');
    const { data } = await student.post('/lessons/1/sessions');
    const { sessionId } = data.session;
    const step = await student.answer('/lesson-sessions', sessionId, data.microLessons[0].exercises[0], true);
    expect((await student.post(`/lesson-sessions/${sessionId}/pause`)).status).toBe(200);
    const again = await student.post('/lessons/1/sessions');
    expect(again.data.session).toMatchObject({ sessionId, nextExerciseId: step.data.session.nextExerciseId });
  });

  test('LESSON-05 after leaving, answers are refused and the next start is new', async ({ api }) => {
    const student = await api.student('exit');
    const { data } = await student.post('/lessons/1/sessions');
    const { sessionId } = data.session;
    expect((await student.post(`/lesson-sessions/${sessionId}/exit`)).status).toBe(200);
    expect((await student.answer('/lesson-sessions', sessionId, data.microLessons[0].exercises[0], true)).status).toBe(409);
    expect((await student.post('/lessons/1/sessions')).data.session.sessionId).not.toBe(sessionId);
  });

  test('LESSON-06 a lesson that does not exist answers 404', async ({ api }) => {
    expect((await (await api.student('leak')).post('/lessons/999/sessions')).status).toBe(404);
  });
});
