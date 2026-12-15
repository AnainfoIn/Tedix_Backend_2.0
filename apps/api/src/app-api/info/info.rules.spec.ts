import { cleanMessage, cleanName } from './contact.service';
import { safeHtml } from './safe-html';

describe('info page HTML', () => {
  it('keeps the editor formatting and safe links', () => {
    const html = '<p class="ql-align-center">Hi <strong>you</strong> <em>all</em></p><ul><li>one</li></ul><p><a href="https://tedix.eu/x?a=1&amp;b=2">site</a> <a href="mailto:hello@tedix.eu">mail</a><br></p>';
    expect(safeHtml(html)).toBe(
      '<p class="ql-align-center">Hi <strong>you</strong> <em>all</em></p><ul><li>one</li></ul><p><a href="https://tedix.eu/x?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">site</a> <a href="mailto:hello@tedix.eu" target="_blank" rel="noopener noreferrer">mail</a><br></p>',
    );
  });

  it('removes scripts, event handlers, styles, iframes, images and unsafe links', () => {
    const html =
      '<p onclick="steal()" style="color:red" id="x">A</p><script>alert(1)</script><iframe src="https://evil"></iframe>' +
      '<img src=x onerror=alert(1)><a href="javascript:alert(1)">b</a><a href="&#106;avascript:alert(1)">c</a><a href=" data:text/html,x">d</a><!-- c --><style>p{}</style>';
    expect(safeHtml(html)).toBe('<p>A</p><a>b</a><a>c</a><a>d</a>');
  });

  it('keeps text and entities, neutralises a broken tag at the end', () => {
    expect(safeHtml('<p>5 &lt; 6 &amp; ok</p>')).toBe('<p>5 &lt; 6 &amp; ok</p>');
    expect(safeHtml('<p>x</p><img src=x onerror=alert(1)')).toBe('<p>x</p>&lt;img src=x onerror=alert(1)');
    expect(safeHtml(null)).toBe('');
  });

  it('can not be tricked into building a tag from the pieces of removed ones', () => {
    // Every tag left must be one the cleaner writes: an allowed name, a ql- class, a safe link.
    const SAFE_TAG = /^<\/?(p|br|strong|b|em|i|u|s|ul|ol|li|span|a|blockquote|h1|h2|h3|h4)( class="ql-[a-z0-9 -]+")?( href="[^"<>]*" target="_blank" rel="noopener noreferrer")?>$/;
    const attacks = [
      '<scr<b>ipt>alert(1)</scr<b>ipt>',
      '<<script>script>alert(1)<</script>/script>',
      '<<b>script>alert(1)<<b>/script>',
      '<a o<i>nclick="x()" href="https://x.eu">l</a>',
      '<a href="java<b>script:alert(1)">x</a>',
      '<img<p>src=x onerror=alert(1)>',
      '<p <b>onmouseover=alert(1)>x</p>',
      '<ifr<p>ame src=https://evil></iframe>',
    ];
    for (const attack of attacks) {
      const out = safeHtml(attack);
      for (const tag of out.match(/<[^>]*>/g) ?? []) expect(tag).toMatch(SAFE_TAG);
      expect(out).not.toMatch(/<(script|img|iframe)/i);
      expect(out).not.toMatch(/href="\s*javascript/i);
    }
    expect(safeHtml('a < b and c<d')).toBe('a &lt; b and c&lt;d');
  });
});

describe('contact message', () => {
  it('stores plain text: line breaks kept, control characters and extra blank lines removed', () => {
    expect(cleanMessage('  Hello\r\n\r\n\r\n\r\nI lost\u0000 my XP ‮ok\t \n')).toBe('Hello\n\nI lost my XP ok');
    expect(cleanMessage('<b>hi</b> there')).toBe('<b>hi</b> there'); // stored as typed; never shown as HTML
  });

  it('refuses a message with nothing readable', () => {
    expect(cleanMessage('   ')).toBeNull();
    expect(cleanMessage('!!!! ???? ....')).toBeNull();
    expect(cleanMessage('​​')).toBeNull();
  });

  it('names: 2-60 characters, letters first, no tags or links', () => {
    expect(cleanName('  Ana   Maria-Șerban ')).toBe('Ana Maria-Șerban');
    expect(cleanName("O'Neil 2")).toBe("O'Neil 2");
    expect(cleanName('A')).toBeNull();
    expect(cleanName('<b>Ana</b>')).toBeNull();
    expect(cleanName('Ana http://x.y')).toBeNull();
    expect(cleanName('a'.repeat(61))).toBeNull();
  });
});
