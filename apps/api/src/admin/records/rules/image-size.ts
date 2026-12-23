/** Width and height of a PNG or JPEG from its header, or null when it cannot be read. */
export function imageSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length > 24 && buffer.readUInt32BE(0) === 0x89504e47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) return null;
      const marker = buffer[offset + 1];
      const length = buffer.readUInt16BE(offset + 2);
      // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      }
      offset += 2 + length;
    }
  }
  return null;
}

/** Whether a PNG can have see-through parts: an alpha channel (colour types 4 and 6) or a tRNS chunk before the picture data. */
export function pngHasAlpha(buffer: Buffer): boolean {
  if (buffer.length < 26 || buffer.readUInt32BE(0) !== 0x89504e47) return false;
  if ([4, 6].includes(buffer[25])) return true;
  for (let at = 8; at + 8 <= buffer.length; at += buffer.readUInt32BE(at) + 12) {
    const type = buffer.toString('latin1', at + 4, at + 8);
    if (type === 'tRNS') return true;
    if (type === 'IDAT') return false;
  }
  return false;
}
