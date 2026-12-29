import { checkImage, gonePage, publicOrigin, shareImageName, sharePage } from './share-images.rules';
import { shareItemSchema } from './share-images.schemas';

const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
};
/** A PNG of this size, with this much picture data. */
const png = (width: number, height: number, bytes = 100) => {
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', size), chunk('IDAT', Buffer.alloc(bytes)), chunk('IEND', Buffer.alloc(0))]);
};
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 2, 118, 4, 176, 3]), Buffer.alloc(9), Buffer.from([0xff, 0xda]), Buffer.alloc(200, 1), Buffer.from([0xff, 0xd9])]);

describe('share images', () => {
  it('reads what the file is from its bytes, with limits on size and sides', () => {
    expect(checkImage(png(1200, 630))).toEqual({ contentType: 'image/png', extension: 'png', width: 1200, height: 630 });
    expect(checkImage(jpg)).toEqual({ contentType: 'image/jpeg', extension: 'jpg', width: 1200, height: 630 });
    for (const bad of [undefined, Buffer.alloc(0), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), png(199, 630), png(1200, 3001), png(1200, 630, 1024 * 1024 + 1)]) {
      expect(typeof checkImage(bad)).toBe('string');
    }
  });

  it('refuses a file that was cut off, and allows a few bytes after the end', () => {
    const whole = png(1200, 630, 5000);
    for (const cut of [jpg.subarray(0, 21), jpg.subarray(0, 150), jpg.subarray(0, -1), whole.subarray(0, 40), whole.subarray(0, 3000), whole.subarray(0, -12)]) {
      expect(checkImage(cut)).toBe('The image is not complete: send it again');
    }
    expect(checkImage(Buffer.concat([jpg, Buffer.alloc(10)]))).toMatchObject({ width: 1200 });
  });

  it('one name per item', () => {
    expect(shareImageName({ type: 'RESULT', flow: 'lesson', sessionId: 7, exerciseId: 3 })).toBe('share_image:lesson:7:result');
    expect(shareImageName({ type: 'EXERCISE_IMAGE', flow: 'lesson', sessionId: 7, exerciseId: 3 })).toBe('share_image:lesson:7:3');
  });

  it('takes the numbers as text, and asks for the exercise of an exercise image', () => {
    expect(shareItemSchema.parse({ type: 'RESULT', flow: 'lesson', sessionId: '7' })).toEqual({ type: 'RESULT', flow: 'lesson', sessionId: 7 });
    for (const bad of [{ type: 'EXERCISE_IMAGE', flow: 'lesson', sessionId: '7' }, { type: 'RESULT', flow: 'lesson', sessionId: '' }, { type: 'RESULT', flow: 'x', sessionId: '7' }]) {
      expect(shareItemSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('the public address: the setting, else the request, https outside a local or numeric host', () => {
    expect(publicOrigin('https://api.tedix.eu', 'http', 'x')).toBe('https://api.tedix.eu');
    expect(publicOrigin(null, 'http', 'api-dev.tedix.eu')).toBe('https://api-dev.tedix.eu');
    expect(publicOrigin(null, 'http', 'localhost:4000')).toBe('http://localhost:4000');
    expect(publicOrigin(null, 'http', '192.168.1.5:4000')).toBe('http://192.168.1.5:4000');
  });

  it('the page: tags in the student\'s language, everything escaped', () => {
    const p = { type: 'RESULT' as const, pageUrl: 'https://a.b/api/v1/s/c"><script>', imageUrl: 'https://a.b/api/v1/s/c.jpg', contentType: 'image/jpeg', width: 1200, height: 630, webUrl: 'https://tedix.eu' };
    const ro = sharePage({ ...p, romanian: true });
    expect(ro).toContain('<meta property="og:title" content="Rezultatul meu pe Tedix">');
    expect(ro).toContain('<meta property="og:image" content="https://a.b/api/v1/s/c.jpg">');
    expect(ro).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(ro).toContain('<meta name="robots" content="noindex">');
    expect(ro).not.toContain('<script');
    expect(sharePage({ ...p, romanian: false })).toContain('<html lang="en">');
    expect(gonePage('https://tedix.eu')).toContain('no longer available');
  });
});
