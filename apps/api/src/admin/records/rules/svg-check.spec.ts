import { svgProblem } from './svg-check';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const svg = (inner: string, attrs = 'viewBox="0 0 10 10"') => `<svg ${NS} ${attrs}>${inner}</svg>`;
const check = (s: string) => svgProblem(Buffer.from(s, 'utf8'));

describe('svgProblem', () => {
  it.each([
    ['plain shapes', svg('<g fill="none"><path d="M0 0L5 5"/><circle cx="5" cy="5" r="2"></circle></g>')],
    ['declaration, doctype, comment, BOM', `\ufeff<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<!-- Generator: X -->\n${svg('<path/>')}\n`],
    ['gradients and local references', svg('<defs><linearGradient id="a"><stop offset="0"/></linearGradient></defs><use xlink:href="#b"/><rect fill="url(#a)" style="clip-path:url(\'#c\')"/>')],
    ['styles', svg('<style type="text/css">.a{fill:#fff}\n.b{mask:url(#m)}</style>') ],
    ['styles in CDATA', svg('<style><![CDATA[.a{fill:var(--avatar)}]]></style>')],
    ['an embedded picture', svg('<image href="data:image/png;base64,iVBORw0KGgo="/>')],
    ['editor data', svg('<sodipodi:namedview id="x"/><metadata><rdf:RDF/></metadata><title>A &amp; B</title>')],
    ['content credentials (C2PA)', svg('<path/><metadata><c2pa:manifest>AAAWgmp1bWI=</c2pa:manifest></metadata>', 'viewBox="0 0 1 1" xmlns:c2pa="http://c2pa.org/manifest"')],
    ['single quotes', `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'/>`],
  ])('accepts %s', (_, s) => expect(check(s)).toBeNull());

  it.each([
    ['a script', svg('<script>alert(1)</script>'), /<script> is not allowed/],
    ['a script with a prefix', svg('<svg:script>alert(1)</svg:script>'), /not allowed/],
    ['upper case', svg('<SCRIPT>1</SCRIPT>'), /not allowed/],
    ['HTML inside', svg('<foreignObject><p/></foreignObject>'), /<foreignObject>/],
    ['a link', svg('<a href="#x"/>'), /<a>/],
    ['animation (it can set href)', svg('<animate attributeName="href"/>'), /<animate>/],
    ['set', svg('<set attributeName="onclick"/>'), /<set>/],
    ['an event', svg('<path onload="x()"/>'), /scripts \(onload\)/],
    ['an event on the root', svg('', 'viewBox="0 0 1 1" ONLOAD="x()"'), /scripts/],
    ['a javascript link', svg('<use href="javascript:alert(1)"/>'), /outside/],
    ['an encoded javascript link', svg('<use xlink:href="&#106;avascript:alert(1)"/>'), /outside/],
    ['an outside picture', svg('<image href="https://x.test/a.png"/>'), /outside/],
    ['an SVG as a picture', svg('<image href="data:image/svg+xml;base64,PHN2Zy8+"/>'), /outside/],
    ['data on use', svg('<use href="data:image/png;base64,AA=="/>'), /outside/],
    ['an outside url()', svg('<rect fill="url(https://x.test/#a)"/>'), /outside/],
    ['an encoded url()', svg('<rect style="fill:url&#40;//x.test)"/>'), /outside/],
    ['a web font', svg('<style>@import "https://x.test/f.css";</style>'), /outside/],
    ['a CSS escape', svg('<style>.a{fill:u\\72l(//x)}</style>'), /valid SVG/],
    ['tags in a style', svg('<style><img src="x"/></style>'), /valid SVG/],
    ['tags in a title', svg('<title><path/></title>'), /valid SVG/],
    ['xml:base', svg('', 'viewBox="0 0 1 1" xml:base="https://x.test/"'), /outside/],
    ['an entity', `<!DOCTYPE svg [<!ENTITY x "y">]>${svg('')}`, /valid SVG/],
    ['an unknown entity', svg('<text>&x;</text>'), /valid SVG/],
    ['a stylesheet instruction', `<?xml-stylesheet href="x.css"?>${svg('')}`, /valid SVG/],
    ['CDATA outside a style', svg('<text><![CDATA[<script>]]></text>'), /valid SVG/],
    ['a comment that browsers end early', svg('<!--><path onload=x>-->'), /valid SVG/],
    ['a repeated attribute', svg('<path d="" d=""/>'), /valid SVG/],
    ['an attribute without quotes', svg('<path onload=x()/>'), /valid SVG/],
    ['not closed', `<svg ${NS} viewBox="0 0 1 1"><g></svg>`, /valid SVG/],
    ['cut off', `<svg ${NS} viewBox="0 0 1 1"><path d="M0`, /valid SVG/],
    ['two roots', svg('') + svg(''), /valid SVG/],
    ['text after it', `${svg('')}x`, /valid SVG/],
    ['an HTML page', '<!DOCTYPE html><html><svg/></html>', /valid SVG/],
    ['an empty file', '', /valid SVG/],
    ['no namespace', '<svg viewBox="0 0 1 1"/>', /valid SVG/],
    ['no viewBox', `<svg ${NS} width="1" height="1"/>`, /viewBox/],
  ])('refuses %s', (_, s, problem) => expect(check(s)).toMatch(problem));

  it('refuses what is not UTF-8 text', () => {
    expect(svgProblem(Buffer.from('89504e470d0a1a0a00', 'hex'))).toMatch(/valid SVG/);
    expect(svgProblem(Buffer.from(svg(''), 'utf16le'))).toMatch(/valid SVG/);
  });

  it('a large file and hostile input stay fast', () => {
    const t = Date.now();
    expect(check(svg('<path d="M0 0 1 1 2 2" fill="#fff"/>'.repeat(100_000)))).toBeNull();
    check(`<svg${' a="1"'.repeat(200_000)}`);
    check(`<svg ${' '.repeat(100_000)}`);
    check(svg('<!--' + '-'.repeat(1_000_000)));
    check(svg(`<use href="data:image/png;base64,${' '.repeat(1_000_000)}!"/>`));
    expect(Date.now() - t).toBeLessThan(5000);
  });
});
