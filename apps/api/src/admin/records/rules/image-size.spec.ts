import { pngHasAlpha } from './image-size';

const chunk = (type: string, data = Buffer.alloc(0)) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
};
const png = (colourType: number, ...chunks: Buffer[]) => {
  const header = Buffer.alloc(13);
  header[9] = colourType;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...chunks, chunk('IDAT'), chunk('IEND')]);
};

it('pngHasAlpha: an alpha channel or a tRNS chunk; broken files end with no', () => {
  expect([0, 2, 3, 4, 6].map((t) => pngHasAlpha(png(t)))).toEqual([false, false, false, true, true]);
  expect([pngHasAlpha(png(3, chunk('PLTE', Buffer.alloc(3)), chunk('tRNS', Buffer.alloc(1)))), pngHasAlpha(png(3, chunk('PLTE', Buffer.alloc(3))))]).toEqual([true, false]);
  expect([pngHasAlpha(Buffer.from('nope')), pngHasAlpha(png(2).subarray(0, 40)), pngHasAlpha(Buffer.alloc(100))]).toEqual([false, false, false]);
});
