/**
 * Checks an uploaded SVG strictly. The app may put these pictures into its page, so they may hold drawing only:
 * anything that is not plainly allowed is refused (never "cleaned"), with the reason for the admin.
 */
const ELEMENTS = new Set(
  ('svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath image clipPath mask pattern marker linearGradient radialGradient stop ' +
    'filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG ' +
    'feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence title desc metadata style').split(' '),
);
/** What drawing programs add (c2pa: the signed note on where a picture comes from): ignored by browsers. */
const EDITOR = /^(sodipodi|inkscape|rdf|cc|dc|c2pa):[\w.-]+$/;
const TEXT_ONLY = new Set(['title', 'desc', 'style']);
const PICTURE = /^data:image\/(png|jpe?g|webp);base64,[a-z0-9+/=\s]+$/i;

const DOCTYPE = /<!DOCTYPE\s+svg(\s+PUBLIC\s+"[^"<>[\]]*"\s+"[^"<>[\]]*")?\s*>/iy;
const COMMENT = /<!--(?!-?>)((?:(?!--)[\s\S])*)-->/y;
const CDATA = /<!\[CDATA\[([^<\]]*)\]\]>/y;
const END = /<\/([\w:.-]+)\s*>/y;
const START = /<([a-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/iy;
const TEXT = /[^<]+/y;
const ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[\da-f]{1,6});)/i;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (_, e: string) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? '';
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

const INVALID = 'must be a valid SVG image';
const LINK = 'must not load anything from outside the file (links, web fonts, pictures by address)';

/** Styles and attribute values: `url(#id)` only, nothing that loads or runs. */
function valueProblem(raw: string): string | null {
  const v = decode(raw).replace(/[\u0000-\u0020]+/g, ' ');
  if (/(javascript|vbscript)\s*:|expression\s*\(|-moz-binding|behavior\s*:/i.test(v.replace(/ /g, ''))) return 'must not contain scripts';
  if (/@import/i.test(v)) return LINK;
  for (const m of v.matchAll(/url\s*\(\s*["']?\s*([^"')]*)/gi)) if (!m[1].startsWith('#')) return LINK;
  return null;
}

/** The problem of the file as the end of a sentence ("Avatar overlay ..."), or null when it is fine. */
export function svgProblem(file: Buffer): string | null {
  let s: string;
  try {
    s = new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    return INVALID;
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)) return INVALID;
  s = s.replace(/^\s*<\?xml\s[^<>?]*\?>/, '');
  const open: string[] = [];
  let root = false;
  let at = 0;
  const take = (re: RegExp) => {
    re.lastIndex = at;
    const m = re.exec(s);
    if (m) at = re.lastIndex;
    return m;
  };
  while (at < s.length) {
    let m = take(TEXT);
    if (m) {
      if (!open.length && m[0].trim()) return INVALID;
      if (ENTITY.test(m[0])) return INVALID;
      if (open.at(-1) === 'style') {
        const problem = m[0].includes('\\') ? INVALID : valueProblem(m[0]);
        if (problem) return problem;
      }
      continue;
    }
    if (take(COMMENT)) continue;
    if (!root && take(DOCTYPE)) continue;
    if (open.at(-1) === 'style' && (m = take(CDATA))) {
      const problem = m[1].includes('\\') ? INVALID : valueProblem(m[1]);
      if (problem) return problem;
      continue;
    }
    if ((m = take(END))) {
      if (open.pop() !== m[1]) return INVALID;
      continue;
    }
    m = take(START);
    if (!m) return INVALID;
    const [, name, attributes, closed] = m;
    if (!open.length && (root || name !== 'svg')) return INVALID;
    if (TEXT_ONLY.has(open.at(-1) ?? '')) return INVALID;
    if (!ELEMENTS.has(name) && !EDITOR.test(name)) return `must hold a drawing only: <${name.slice(0, 30)}> is not allowed`;
    const values = new Map<string, string>();
    for (const a of attributes.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const value = a[2] ?? a[3] ?? '';
      if (values.has(a[1]) || ENTITY.test(value)) return INVALID;
      values.set(a[1], value);
      const local = a[1].toLowerCase().split(':').at(-1)!;
      if (local.startsWith('on')) return `must not contain scripts (${a[1].slice(0, 30)})`;
      if (['src', 'base', 'action', 'formaction'].includes(local)) return LINK;
      if (local === 'href') {
        const target = decode(value).trim();
        if (!target.startsWith('#') && !(name === 'image' && PICTURE.test(target))) return LINK;
        continue;
      }
      if (local === 'style' && value.includes('\\')) return INVALID;
      const problem = valueProblem(value);
      if (problem) return problem;
    }
    if (!open.length) {
      root = true;
      if (values.get('xmlns') !== 'http://www.w3.org/2000/svg') return INVALID;
      if (!values.has('viewBox')) return 'must have a viewBox, so that it can be shown at any size';
    }
    if (!closed) open.push(name);
  }
  return root && !open.length ? null : INVALID;
}
