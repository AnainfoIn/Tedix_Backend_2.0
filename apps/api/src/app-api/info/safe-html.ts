/**
 * Cleans the rich text of the app's info pages (About Us, Terms & Conditions) before it is sent to the app, which shows
 * it as HTML. The pages are written in the admin's editor (Quill); this keeps its formatting and safe links, and drops
 * everything else, so a mistake or a compromised admin account can't put a script into the app.
 *
 * Kept: p br strong b em i u s ul ol li span blockquote h1-h4, Quill's alignment / indent / list classes (ql-...), and
 * links with an http, https, mailto or tel address (opened in a new tab, without access to the app).
 * Removed: every other tag (scripts, styles, iframes, images, forms... with their content for the dangerous ones), every
 * other attribute (style, on..., id...), comments.
 */
const ALLOWED = new Set(['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'ul', 'ol', 'li', 'span', 'a', 'blockquote', 'h1', 'h2', 'h3', 'h4']);
const VOID = new Set(['br']);
const SAFE_HREF = /^(https?:\/\/|mailto:|tel:)/i;

const attr = (attrs: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? (m[2] ?? m[3] ?? m[4] ?? '') : null;
};
const escapeAttr = (v: string) => v.replace(/&(?!(amp|lt|gt|quot|#39|#x?[0-9a-f]+);)/gi, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Decodes the entities a browser would decode in an attribute, to judge the real address of a link. */
const decoded = (v: string) =>
  v
    .replace(/&#x([0-9a-f]+);?/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&colon;/gi, ':')
    .replace(/&amp;/gi, '&')
    .replace(/[\u0000- ]/g, '');

/** One cleaning pass. */
function clean(input: string): string {
  return input
    .replace(/<(script|style|iframe|object|embed|noscript|template|textarea|select|svg|math)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (tag, name: string, attrs: string) => {
      const lower = name.toLowerCase();
      if (!ALLOWED.has(lower)) return '';
      if (tag.startsWith('</')) return VOID.has(lower) ? '' : `</${lower}>`;
      let out = '';
      const cls = attr(attrs, 'class');
      const classes = (cls ?? '').split(/\s+/).filter((c) => /^ql-[a-z0-9-]+$/.test(c));
      if (classes.length) out += ` class="${classes.join(' ')}"`;
      if (lower === 'a') {
        const href = attr(attrs, 'href');
        if (href && SAFE_HREF.test(decoded(href))) out += ` href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer"`;
      }
      return `<${lower}${out}>`;
    });
}

export function safeHtml(input: string | null | undefined): string {
  if (!input) return '';
  // Removing a tag can join its two sides into a new one ("<scr<b>ipt>" → "<script>"): clean again until nothing
  // changes, so every tag left is one this function wrote.
  let html = input;
  for (let pass = 0; pass < 10; pass++) {
    const next = clean(html);
    if (next === html) break;
    html = next;
  }
  // Any "<" that does not start a complete tag is text: it must not open one in the app.
  return html.replace(/<(?!\/?[a-z][a-z0-9]*(\s[^<>]*)?>)/gi, '&lt;');
}
