import { imageSize } from '../../admin/records/rules/image-size';
import type { ShareFlow, ShareType } from './sharing.rules';

/**
 * Shared images (POST /share-images): the picture the app made of an exercise or a result, kept once per student and item, with
 * a public address. No table of its own: a Rails Active Storage file of the student (record type `ShareImage`, record id = the
 * account), its name says which item it is, and its random 28-character key is the code in the link.
 */
export const SHARE_IMAGE_RECORD = 'ShareImage';
/** The previous app kept its picture on the share itself. */
export const RAILS_SHARE_RECORD = 'BxBlockShare::ShareRecord';

/** A file that is being uploaded (`uploading:<item>`) or is to be deleted (`deleting...`): never public (share-image-files.service.ts). */
export const CLEANUP_RECORD = 'ShareImageCleanup';
/** One call to the storage. */
export const STORAGE_TIMEOUT_MS = 20_000;

export const MAX_IMAGE_BYTES = 1024 * 1024;
/** Facebook ignores pictures under 200 px; 3000 allows a 1200 x 630 card at double size. */
export const MIN_SIDE = 200;
export const MAX_SIDE = 3000;
/** New images (not reused ones) of a student in 24 hours. */
export const MAX_NEW_PER_DAY = 50;

export interface ShareItem {
  type: ShareType;
  flow: ShareFlow;
  sessionId: number;
  exerciseId?: number;
}

export const shareImageName = (i: ShareItem) => `share_image:${i.flow}:${i.sessionId}:${i.type === 'RESULT' ? 'result' : i.exerciseId}`;
/** The code of the image of a share_records row `t` (Admin › Shares); the same name as above, in SQL. */
export const SHARE_IMAGE_CODE_SQL = `SELECT b.key FROM active_storage_attachments a JOIN active_storage_blobs b ON b.id = a.blob_id
  WHERE a.record_type = '${SHARE_IMAGE_RECORD}' AND a.record_id = t.account_id
    AND a.name = 'share_image:' || t.flow || ':' || t.session_id || ':' || COALESCE(t.exercise_id::text, 'result') ORDER BY a.id LIMIT 1`;

export interface CheckedImage {
  contentType: 'image/jpeg' | 'image/png';
  extension: 'jpg' | 'png';
  width: number;
  height: number;
}

/** Whether the end of the file is there: an upload cut short is refused. Reads the structure only, not the picture. */
function isComplete(b: Buffer): boolean {
  // JPEG: picture data was started, and the end marker is there (some programs add a few bytes after it).
  if (b[0] === 0xff) return b.includes(Buffer.from([0xff, 0xda])) && b.subarray(-64).lastIndexOf(Buffer.from([0xff, 0xd9])) >= 0;
  // PNG: from chunk to chunk, up to the end chunk, with picture data on the way.
  let data = false;
  for (let at = 8; at + 12 <= b.length; at += b.readUInt32BE(at) + 12) {
    const type = b.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT') data = true;
    if (type === 'IEND') return data;
  }
  return false;
}

/** What the file really is (its bytes, never its name or the type the browser sent), or why it is refused. */
export function checkImage(buffer: Buffer | undefined): CheckedImage | string {
  if (!buffer?.length) return 'Send the image in the field "image"';
  if (buffer.length > MAX_IMAGE_BYTES) return 'The image must be at most 1 MB';
  const size = imageSize(buffer);
  if (!size) return 'The image must be a JPG or PNG';
  const sides = [size.width, size.height];
  if (Math.min(...sides) < MIN_SIDE || Math.max(...sides) > MAX_SIDE) return `Each side of the image must be ${MIN_SIDE} to ${MAX_SIDE} pixels`;
  if (!isComplete(buffer)) return 'The image is not complete: send it again';
  return buffer[0] === 0xff ? { contentType: 'image/jpeg', extension: 'jpg', ...size } : { contentType: 'image/png', extension: 'png', ...size };
}

/** The address people outside reach the API at: API_PUBLIC_URL, else the one of the request (https, except on a local or numeric host). */
export function publicOrigin(setting: string | null, protocol: string, host: string): string {
  if (setting) return setting;
  const local = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?$/i.test(host);
  return `${local ? protocol : 'https'}://${host}`;
}

const TEXTS = {
  ro: { RESULT: 'Rezultatul meu pe Tedix', EXERCISE_IMAGE: 'Un exercițiu de pe Tedix', description: 'Exersează și tu pe Tedix.', open: 'Deschide Tedix', gone: 'Acest link nu mai este disponibil.' },
  en: { RESULT: 'My result on Tedix', EXERCISE_IMAGE: 'An exercise from Tedix', description: 'Practise on Tedix too.', open: 'Open Tedix', gone: 'This link is no longer available.' },
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (lang: string, head: string, body: string) => `<!DOCTYPE html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
${head}
<style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;padding:24px;box-sizing:border-box;font-family:system-ui,sans-serif;background:#f4f6fb;color:#1c2333;text-align:center}img{max-width:min(100%,720px);max-height:70vh;height:auto;border-radius:16px}h1{font-size:22px;margin:0}a{background:#2f5bea;color:#fff;text-decoration:none;font-weight:600;padding:14px 28px;border-radius:12px}</style>
</head><body>${body}</body></html>`;

/** The page a shared link opens; its tags give the picture and title to Facebook, WhatsApp, X... It never names the student. */
export function sharePage(p: { romanian: boolean; type: ShareType; pageUrl: string; imageUrl: string; contentType: string; width: number; height: number; webUrl: string }): string {
  const t = TEXTS[p.romanian ? 'ro' : 'en'];
  const og: [string, string | number][] = [
    ['og:type', 'website'], ['og:site_name', 'Tedix'], ['og:title', t[p.type]], ['og:description', t.description], ['og:url', p.pageUrl], ['og:locale', p.romanian ? 'ro_RO' : 'en_GB'],
    ['og:image', p.imageUrl], ['og:image:type', p.contentType], ['og:image:width', p.width], ['og:image:height', p.height], ['og:image:alt', t[p.type]],
  ];
  const twitter: [string, string][] = [['twitter:card', 'summary_large_image'], ['twitter:title', t[p.type]], ['twitter:description', t.description], ['twitter:image', p.imageUrl]];
  return page(
    p.romanian ? 'ro' : 'en',
    [`<title>${esc(t[p.type])}</title>`, `<meta name="description" content="${esc(t.description)}">`,
      ...og.map(([k, v]) => `<meta property="${k}" content="${esc(String(v))}">`), ...twitter.map(([k, v]) => `<meta name="${k}" content="${esc(v)}">`)].join('\n'),
    `<h1>${esc(t[p.type])}</h1><img src="${esc(new URL(p.imageUrl).pathname)}" width="${p.width}" height="${p.height}" alt="${esc(t[p.type])}"><a href="${esc(p.webUrl)}">${esc(t.open)}</a>`,
  );
}

/** A link that was removed (or never existed): said in both languages, the student is not known any more. */
export const gonePage = (webUrl: string) =>
  page('ro', '<title>Tedix</title>', `<h1>${TEXTS.ro.gone}</h1><p>${TEXTS.en.gone}</p><a href="${esc(webUrl)}">${TEXTS.ro.open}</a>`);
