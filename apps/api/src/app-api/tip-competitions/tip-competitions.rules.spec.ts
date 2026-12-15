import { HOOKS } from '../../admin/records/hooks';
import '../../admin/records/rules';
import { mediaOf, othersVisible, remainingSeconds, submitBlockedReason, tipStateOf } from './tip-competitions.rules';

const now = new Date('2026-12-14T10:00:00Z');
const past = new Date('2026-12-10T10:00:00Z');
const soon = new Date('2026-12-14T10:05:00Z');
const later = new Date('2026-12-20T10:00:00Z');
const c = (status: number, startDate: Date, endDate: Date, rewardsFinalized = false) => ({ status, startDate, endDate, rewardsFinalized });

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(20)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)]);

describe('TIP competition rules (student side)', () => {
  it('shows only published or closed competitions that have started', () => {
    expect(tipStateOf(c(0, past, later), now)).toBe('hidden');
    expect(tipStateOf(c(1, later, later), now)).toBe('hidden'); // scheduled
    expect(tipStateOf(c(1, past, later), now)).toBe('live');
    expect(tipStateOf(c(1, past, past), now)).toBe('in_review'); // ended, not closed yet
    expect(tipStateOf(c(2, past, later), now)).toBe('in_review'); // ended early (Rails kept the planned end)
    expect(tipStateOf(c(2, past, past, true), now)).toBe('results');
    expect(tipStateOf(c(2, later, later), now)).toBe('hidden'); // closed before it ever started
  });

  it('counts the seconds left only while live', () => {
    expect(remainingSeconds(c(1, past, soon), now)).toBe(300);
    expect(remainingSeconds(c(2, past, later), now)).toBe(0);
    expect(remainingSeconds(c(1, past, past), now)).toBe(0);
  });

  it('accepts entries only while live: start ≤ now < end, published', () => {
    expect(submitBlockedReason(c(1, past, later), now)).toBeNull();
    expect(submitBlockedReason(c(1, now, later), now)).toBeNull();
    expect(submitBlockedReason(c(1, past, now), now)).toBe('ended');
    expect(submitBlockedReason(c(1, later, later), now)).toBe('not_started');
    expect(submitBlockedReason(c(0, past, later), now)).toBe('not_started');
    expect(submitBlockedReason(c(2, past, later), now)).toBe('closed');
  });

  it('shows the other entries after submitting, or once submissions are over', () => {
    expect(othersVisible('live', false)).toBe(false);
    expect(othersVisible('live', true)).toBe(true);
    expect(othersVisible('in_review', false)).toBe(true);
    expect(othersVisible('results', false)).toBe(true);
  });

  it('checks the file by type, size and first bytes', () => {
    const f = (mimetype: string, buffer: Buffer, size = buffer.length) => ({ mimetype, buffer, size });
    expect(mediaOf(f('image/jpeg', JPEG))).toEqual({ kind: 'image' });
    expect(mediaOf(f('image/png', PNG))).toEqual({ kind: 'image' });
    expect(mediaOf(f('video/mp4', MP4))).toEqual({ kind: 'video' });
    expect(mediaOf(f('video/quicktime', MP4))).toEqual({ kind: 'video' });
    expect(mediaOf(f('video/webm', WEBM))).toEqual({ kind: 'video' });
    expect(mediaOf(undefined).error).toMatch(/Add an image or a video/);
    expect(mediaOf(f('image/png', JPEG.subarray(0, 0), 0)).error).toMatch(/Add an image/);
    expect(mediaOf(f('image/jpeg', MP4)).error).toMatch(/not a valid JPEG or PNG/); // renamed file
    expect(mediaOf(f('video/mp4', JPEG)).error).toMatch(/not a valid MP4/);
    expect(mediaOf(f('application/pdf', JPEG)).error).toMatch(/Upload an image/);
    expect(mediaOf(f('image/gif', JPEG)).error).toMatch(/Upload an image/);
    expect(mediaOf(f('image/jpeg', JPEG, 5 * 1024 * 1024 + 1)).error).toMatch(/at most 5 MB/);
    expect(mediaOf(f('video/mp4', MP4, 50 * 1024 * 1024 + 1)).error).toMatch(/at most 50 MB/);
  });
});

describe('TIP competition admin edits', () => {
  const validate = async (current: Record<string, unknown>, input: Record<string, unknown>, files: Record<string, unknown[]> = {}) => {
    const errors: Record<string, string[]> = {};
    const values = { ...current, ...input };
    const prisma = { $queryRawUnsafe: async () => [] } as never;
    await HOOKS.tip_competitions.validate!({ prisma }, { data: {}, values, input, files: files as never, current, add: (f, m) => (errors[f] ??= []).push(m) });
    return errors;
  };
  const base = { id: 1, title: 'Best trick', description: 'Show it', contentType: 0, contentText: '<p>x</p>', status: 1 };
  const future = (d: number) => new Date(Date.now() + d * 3600_000).toISOString();

  it('freezes a live competition: no end date, description or status change (End now instead)', async () => {
    const live = { ...base, startDate: future(-1), endDate: future(48) };
    expect((await validate(live, { endDate: future(72) })).endDate?.[0]).toMatch(/live: use "End now"/);
    expect((await validate(live, { description: 'New text' })).description?.[0]).toMatch(/cannot be changed once the TIP competition is live/);
    expect((await validate(live, { status: 2 })).status?.[0]).toMatch(/End now/);
    expect((await validate(live, {}, { contentFile: [{}] })).contentFile?.[0]).toMatch(/Content file cannot be changed/);
    // Sending the same values is fine (the form sends unchanged fields).
    expect(await validate(live, { title: 'Best trick', endDate: live.endDate })).toEqual({});
  });

  it('freezes a closed or ended one, and leaves a scheduled one editable', async () => {
    const closed = { ...base, status: 2, startDate: future(-48), endDate: future(-1) };
    expect((await validate(closed, { description: 'x' })).description?.[0]).toMatch(/has ended/);
    const ended = { ...base, status: 1, startDate: future(-48), endDate: future(-1) };
    expect((await validate(ended, { title: 'Other' })).title?.[0]).toMatch(/Name cannot be changed once the TIP competition has ended/);
    const scheduled = { ...base, startDate: future(24), endDate: future(48) };
    expect(await validate(scheduled, { description: 'Updated', endDate: future(72) })).toEqual({});
  });
});
