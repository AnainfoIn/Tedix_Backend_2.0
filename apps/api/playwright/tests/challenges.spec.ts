import { expect, test } from '../support/api';

test.describe('Puzzle Mix', { tag: '@mix' }, () => {
  test('MIX-01 five right answers complete the run and give one Shadow', async ({ api }) => {
    const student = await api.student('mix');
    const start = await student.post('/puzzle-mix/sessions', { lessonIds: [1] });
    expect([start.status, start.data.exercises.length]).toEqual([201, 10]);
    const session = await student.play('/puzzle-mix-sessions', start.data);
    expect(session).toMatchObject({ status: 'completed', shadow: { canClaim: true } });
    const claim = `/puzzle-mix-sessions/${session.sessionId}/shadow`;
    expect((await student.post(claim)).data.reward).toBe('shadow');
    expect((await student.post(claim)).code).toBe('SHADOW_ALREADY_UNLOCKED');
  });

  test('MIX-02 no lessons, or more than five, are refused', async ({ api }) => {
    const student = await api.student('mixlimit');
    expect((await student.post('/puzzle-mix/sessions', { lessonIds: [] })).status).toBe(422);
    expect((await student.post('/puzzle-mix/sessions', { lessonIds: [1, 2, 3, 4, 5, 6] })).status).toBe(422);
  });
});

test.describe('Training Arena', { tag: '@training' }, () => {
  test('TRAIN-01 nine right of 15 give no Shadow, ten do', async ({ api }) => {
    const student = await api.student('training');
    const run = async (skipped: number) => {
      const start = await student.post('/training-arena/2/sessions');
      expect([start.status, start.data.exercises.length]).toEqual([201, 15]);
      return student.play('/training-arena-sessions', start.data, skipped);
    };
    const nine = await run(6);
    expect(nine).toMatchObject({ status: 'completed', shadow: { earned: false } });
    expect((await student.post(`/training-arena-sessions/${nine.sessionId}/shadow`)).code).toBe('SHADOW_NOT_EARNED');
    const ten = await run(5);
    expect(ten).toMatchObject({ status: 'completed', shadow: { earned: true } });
    expect((await student.post(`/training-arena-sessions/${ten.sessionId}/shadow`)).data.reward).toBe('shadow');
  });

  test('TRAIN-02 a unit with too few exercises says so and starts nothing', async ({ api }) => {
    const r = await (await api.student('mixlimit')).post('/training-arena/1/sessions');
    expect(r.data).toMatchObject({ session: null, availability: { availability: 'NOT_ENOUGH_EXERCISES' } });
  });
});

test.describe('Weekly Challenge', { tag: '@weekly' }, () => {
  test('WEEK-01 one attempt, and one right week is not a Shadow yet', async ({ api }) => {
    const student = await api.student('weekly');
    expect((await student.get('/weekly-challenges')).data.challenges).toMatchObject([{ id: 1, canStart: true }]);
    const start = await student.post('/weekly-challenges/1/sessions');
    expect(start.status).toBe(201);
    const session = await student.play('/weekly-challenge-sessions', start.data);
    expect(session.status).toBe('completed');
    expect((await student.get('/weekly-challenges')).data.challenges[0].canStart).toBe(false);
    expect((await student.post('/weekly-challenges/1/sessions')).status).not.toBe(201);
    expect((await student.post('/weekly-challenges/shadow')).code).toBe('SHADOW_NOT_EARNED');
  });
});

test.describe('Periodic and Special Arena', { tag: '@arena' }, () => {
  test('ARENA-01 without Premium the Special Arena stays closed and says why', async ({ api }) => {
    const student = await api.student('arena');
    expect((await student.get('/special-arena/access')).data).toMatchObject({ canEnter: false, reason: 'SUBSCRIPTION_REQUIRED' });
    expect((await student.get('/periodic-arena/access')).data.canEnter).toBe(true);
  });

  test('ARENA-02 a competition that does not exist answers 404', async ({ api }) => {
    const student = await api.student('arena');
    for (const kind of ['periodic', 'special']) expect((await student.get(`/${kind}-arena/campaigns/999`)).status).toBe(404);
  });
});

test.describe('TIP competitions', { tag: '@tip' }, () => {
  test('TIP-01 the list answers, and an unknown competition is 404', async ({ api }) => {
    const student = await api.student('arena');
    expect((await student.get('/tip-competitions')).data.competitions).toEqual([]);
    expect((await student.get('/tip-competitions/999')).status).toBe(404);
  });
});
