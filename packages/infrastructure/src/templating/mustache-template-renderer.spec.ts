import { type JsonObject, type RenderOptions, TemplateOutputTooLargeError } from '@notifyx/core';
import Mustache from 'mustache';
import { describe, expect, it } from 'vitest';
import { MustacheTemplateRenderer } from './mustache-template-renderer.js';

const renderer = new MustacheTemplateRenderer();
const HTML: RenderOptions = { format: 'html', maxLength: 10_000 };
const TEXT: RenderOptions = { format: 'text', maxLength: 10_000 };

function html(source: string, variables: JsonObject) {
  return renderer.render(source, variables, HTML);
}

describe('MustacheTemplateRenderer.render', () => {
  it('fills variables, including dotted paths into nested objects', () => {
    const result = html('Hi {{name}}, order {{order.id}} costs {{order.total}}', {
      name: 'Asha',
      order: { id: 'A-42', total: 499 },
    });

    expect(result).toEqual({ text: 'Hi Asha, order A-42 costs 499', missingVariables: [] });
  });

  it('repeats a section per list item, and shows an inverted section only for an empty list', () => {
    const source = '{{#items}}[{{name}} x{{qty}}]{{/items}}{{^items}}No items{{/items}}';

    expect(
      html(source, {
        items: [
          { name: 'Pen', qty: 2 },
          { name: 'Ink', qty: 1 },
        ],
      }).text,
    ).toBe('[Pen x2][Ink x1]');
    expect(html(source, { items: [] }).text).toBe('No items');
  });

  it('prints each item of a list of strings with {{.}}, escaped like any value', () => {
    expect(html('{{#tags}}[{{.}}]{{/tags}}', { tags: ['<b>', 'sale'] }).text).toBe(
      '[&lt;b&gt;][sale]',
    );
  });

  it('HTML-escapes values for an email body, so payload markup arrives as text', () => {
    const result = html('<p>{{comment}}</p>', { comment: '<img src=x onerror=alert(1)> & co' });

    // The template's own markup stays; only the VALUE is escaped.
    expect(result.text).toBe('<p>&lt;img src&#x3D;x onerror&#x3D;alert(1)&gt; &amp; co</p>');
  });

  it('does not escape plain text (subject, SMS, push), where "&amp;" would be shown as is', () => {
    expect(renderer.render('{{show}} at 8', { show: 'Tom & Jerry <live>' }, TEXT).text).toBe(
      'Tom & Jerry <live> at 8',
    );
  });

  describe('missing variables', () => {
    it('reports absent and null values once each, in the order first printed', () => {
      const result = html('{{a}} {{b}} {{a}} {{c.d}} {{e}}', { b: null, e: '' });

      expect(result.missingVariables).toEqual(['a', 'b', 'c.d']);
      // An empty string was SENT: it is the customer's choice, not a hole.
      expect(result.text).toBe('    ');
    });

    it('reports a list or object printed as a value: it needs a section, not {{name}}', () => {
      const result = html('{{items}} {{order}}', { items: ['a', 'b'], order: { id: 1 } });

      expect(result).toEqual({ text: ' ', missingVariables: ['items', 'order'] });
    });

    it('prints numbers and booleans as text', () => {
      expect(html('{{n}} {{yes}} {{no}}', { n: 0, yes: true, no: false }).text).toBe(
        '0 true false',
      );
    });

    it('does not report an absent section: "only if present" is what sections are for', () => {
      expect(html('{{#coupon}}Use {{code}}{{/coupon}}', {}).missingVariables).toEqual([]);
    });

    it('looks outwards from a list item, like Mustache: the payload name fills in', () => {
      const result = html('{{#items}}{{name}} for {{customer}};{{/items}}', {
        customer: 'Asha',
        items: [{ name: 'Pen' }, {}],
      });

      expect(result.text).toBe('Pen for Asha; for Asha;');
      expect(result.missingVariables).toEqual(['name']);
    });
  });

  describe('reads only the payload’s own data (no inherited properties, no calls)', () => {
    it.each([
      ['constructor', '{{constructor}}'],
      ['toString', '{{toString}}'],
      ['__proto__', '{{__proto__}}'],
      ['an array method', '{{items.map}}'],
      ['a string method', '{{name.toUpperCase}}'],
    ])('treats %s as missing instead of calling it', (_case, source) => {
      const result = html(source, { items: [1], name: 'asha' });

      expect(result.text).toBe('');
      expect(result.missingVariables).toHaveLength(1);
    });

    it('does not crash on a section over an inherited method (stock mustache.js throws)', () => {
      expect(html('[{{#items.map}}x{{/items.map}}]', { items: [1] }).text).toBe('[]');
    });

    it('still reads own data, even under names that exist on prototypes', () => {
      expect(
        html('{{constructor}} / {{items.length}}', { constructor: 'Ada', items: [1, 2] }).text,
      ).toBe('Ada / 2');
    });
  });

  describe('output limit', () => {
    it('stops a section that multiplies past the limit', () => {
      const items = Array.from({ length: 1_000 }, () => ({}));

      expect(() =>
        renderer.render(
          '{{#items}}0123456789{{/items}}',
          { items },
          { format: 'text', maxLength: 9_999 },
        ),
      ).toThrow(TemplateOutputTooLargeError);
    });

    it('allows output of exactly the limit', () => {
      const items = Array.from({ length: 1_000 }, () => ({}));

      const result = renderer.render(
        '{{#items}}0123456789{{/items}}',
        { items },
        { format: 'text', maxLength: 10_000 },
      );

      expect(result.text).toHaveLength(10_000);
    });

    it('counts values after escaping, which can grow them', () => {
      // 4 characters escape to 16 (each "<" becomes "&lt;").
      expect(() =>
        renderer.render('{{v}}', { v: '<<<<' }, { format: 'html', maxLength: 15 }),
      ).toThrow(TemplateOutputTooLargeError);
    });
  });

  it("never fills mustache.js's process-wide template cache", () => {
    const source = 'Cache probe {{name}}';
    renderer.syntaxError(source);
    html(source, { name: 'x' });

    // The default writer's key format, read in mustache.js 4.2.0: template + ':' + tags.
    expect(Mustache.templateCache?.get(`${source}:{{:}}`)).toBeUndefined();
  });
});

describe('MustacheTemplateRenderer.syntaxError', () => {
  it.each([
    'Plain text',
    'Hi {{name}}',
    '{{#items}}{{.}}{{/items}}{{^items}}none{{/items}}',
    '{{! a note for authors }}Hi',
    '',
  ])('accepts %j', (source) => {
    expect(renderer.syntaxError(source)).toBeUndefined();
  });

  it.each([
    ['an unclosed section', 'Hi {{#items}}x', 'Unclosed section "items" at 14'],
    ['a section closed but never opened', 'x{{/items}}', 'Unopened section "items" at 1'],
    ['an unclosed tag', 'Hi {{name', 'Unclosed tag at 9'],
  ])('reports %s with mustache.js’s reason', (_case, source, reason) => {
    expect(renderer.syntaxError(source)).toBe(reason);
  });

  it.each([
    ['triple braces', '<p>{{{bio}}}</p>'],
    ['the & form', '<p>{{& bio}}</p>'],
    ['raw output inside a section', '{{#items}}{{{html}}}{{/items}}'],
  ])('refuses unescaped output (%s): every value is escaped', (_case, source) => {
    expect(renderer.syntaxError(source)).toMatch(
      /^Unescaped output of "(bio|html)" is not allowed/,
    );
  });

  it('refuses partials, which would silently print nothing', () => {
    expect(renderer.syntaxError('{{> footer}}')).toBe('Partials are not supported ("footer")');
  });
});
