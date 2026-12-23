import { md5Base64 } from '../../../storage/object-store';
import { registerHooks } from '../hooks';
import { imageSize, pngHasAlpha } from './image-size';
import { svgProblem } from './svg-check';

const MAX = 5 * 1024 * 1024;
const UNREADABLE = 'could not be processed. Please upload a valid image';
const FILES: Array<{ field: string; attachment: string; label: string; types: string[]; problem: (b: Buffer, type: string) => string | null }> = [
  { field: 'image', attachment: 'image', label: 'Listing image', types: ['image/jpeg', 'image/jpg', 'image/png'], problem: (b) => (imageSize(b) ? null : UNREADABLE) },
  {
    field: 'overlayImage',
    attachment: 'overlay_image',
    label: 'Avatar overlay',
    types: ['image/svg+xml', 'image/png'],
    problem: (b, type) => {
      if (type === 'image/svg+xml') return svgProblem(b);
      if (!imageSize(b)) return UNREADABLE;
      return pngHasAlpha(b) ? null : 'must have a transparent background: this PNG has none and would cover the avatar';
    },
  },
];

/** The files of an accessory: readable, an overlay that is a safe SVG or a transparent PNG, and not the picture of another accessory (a likely mix-up). */
registerHooks('avatar_accessories', {
  async validate({ prisma }, { files, current, add }) {
    for (const f of FILES) {
      const file = files[f.field]?.[0];
      // The type and size are the field's own rules: already reported.
      if (!file || !f.types.includes(file.mimetype) || file.size > MAX) continue;
      const problem = f.problem(file.buffer, file.mimetype);
      if (problem) {
        add(f.field, `${f.label} ${problem}`);
        continue;
      }
      const [other] = await prisma.$queryRawUnsafe<{ name: string }[]>(
        `SELECT c.name FROM active_storage_attachments a JOIN active_storage_blobs b ON b.id = a.blob_id JOIN avatar_accessories c ON c.id = a.record_id
         WHERE a.record_type = 'AvatarAccessory' AND a.name = $1 AND b.checksum = $2 AND c.id <> $3 LIMIT 1`,
        f.attachment,
        md5Base64(file.buffer),
        BigInt((current?.id as number | undefined) ?? 0),
      );
      if (other) add(f.field, `${f.label} is already used by "${other.name}"`);
    }
  },
});
