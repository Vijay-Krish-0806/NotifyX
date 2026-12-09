/**
 * TemplateRenderer (a core port) on mustache.js 4.2.0, the "logic-less" template language:
 *
 *   {{name}}                    a value, escaped
 *   {{#items}} … {{/items}}     repeat for each item of a list, or show once if the value is
 *                               present; hidden if absent, false or an empty list
 *   {{^items}} … {{/items}}     show only if absent, false or empty ("You have no orders")
 *   {{! a comment }}
 *
 * There are no expressions, helpers or function calls in the language. But "logic-less" in the
 * language is not enough on its own, so this adapter closes three gaps that mustache.js leaves
 * open (all read in its 4.2.0 source):
 *
 * 1. LOOKUPS READ ONLY THE PAYLOAD'S OWN DATA. mustache.js finds names with the `in` operator,
 *    which also sees inherited properties, and it CALLS any function it finds. Probed on 4.2.0
 *    with a plain payload: "{{constructor}}" calls Object and prints "[object Object]",
 *    "{{toString}}" calls Object.prototype.toString, and "{{items.map}}" calls
 *    Array.prototype.map, which throws a TypeError, so one template could make every send fail.
 *    (It does not reach Function: "{{constructor.constructor}}" stops because mustache.js only
 *    descends into objects, and Object is a function. No code ran in our probes; the point is
 *    that a template should not be able to call ANY built-in.) OwnPropertyContext below follows
 *    only the payload's own properties and never calls anything: a payload is JSON, so a
 *    template can only ever print data.
 * 2. NO RAW OUTPUT. {{{name}}} and {{& name}} insert a value without escaping. In an email body
 *    that is how an end user's "<script>" or a phishing link ends up live in an inbox. They are
 *    refused when the template is saved; every value is always escaped.
 * 3. NO UNBOUNDED WORK. A section repeats its text per list item, so a 100 KB section over a
 *    10 000-item list would build a 1 GB string. CountingWriter stops at the limit core sets.
 *    mustache.js's default writer also caches every template it ever parsed, forever; a preview
 *    on each keystroke would fill memory. This adapter never uses the default writer: each call
 *    makes its own short-lived Writer, so its cache is garbage collected with it.
 *
 * Partials ({{> header}}) are refused too: we never supply any, so one would silently print
 * nothing.
 */
import {
  type JsonObject,
  type RenderedText,
  type RenderOptions,
  TemplateOutputTooLargeError,
  type TemplateRenderer,
} from '@notifyx/core';
import Mustache from 'mustache';

/** Token kinds, as mustache.js's parser emits them ([kind, name, start, end, children?, …]). */
const SECTION = '#';
const INVERTED = '^';
const PARTIAL = '>';
const UNESCAPED = '&';

type Token = string[];

export class MustacheTemplateRenderer implements TemplateRenderer {
  syntaxError(source: string): string | undefined {
    let tokens: Token[];
    try {
      tokens = new Mustache.Writer().parse(source) as Token[];
    } catch (error) {
      // mustache.js reports grammar errors as plain Errors: 'Unclosed section "items" at 12'.
      return error instanceof Error ? error.message : String(error);
    }
    return forbiddenTag(tokens);
  }

  render(source: string, variables: JsonObject, options: RenderOptions): RenderedText {
    const writer = new CountingWriter(options);
    const text = writer.render(source, new OwnPropertyContext(variables));
    return { text, missingVariables: [...writer.missing] };
  }
}

/** The first tag this adapter does not allow, anywhere in the template, as a reason. */
function forbiddenTag(tokens: readonly Token[]): string | undefined {
  for (const token of tokens) {
    const [kind, name = ''] = token;
    if (kind === UNESCAPED) {
      return `Unescaped output of "${name}" is not allowed: use {{${name}}}, which escapes it`;
    }
    if (kind === PARTIAL) return `Partials are not supported ("${name}")`;
    if (kind === SECTION || kind === INVERTED) {
      // A section token keeps its inner tokens at index 4.
      const reason = forbiddenTag(token[4] as unknown as Token[]);
      if (reason !== undefined) return reason;
    }
  }
  return undefined;
}

/**
 * Name lookup that sees only the payload's own properties, and never calls a function (gap 1
 * above). Same search order as mustache.js: the innermost section's item first, then outwards
 * to the payload, so inside {{#items}}, {{name}} is the item's name if it has one.
 */
class OwnPropertyContext extends Mustache.Context {
  // mustache.js creates the context for each section item through push(); overriding it keeps
  // every nested context an OwnPropertyContext.
  override push(view: unknown): OwnPropertyContext {
    return new OwnPropertyContext(view, this);
  }

  override lookup(name: string): unknown {
    // "{{.}}" is the current item itself, e.g. each string in {{#tags}}{{.}}{{/tags}}.
    if (name === '.') return this.view;
    const found = ownPath(this.view, name.split('.'));
    if (found.hit) return found.value;
    // Not here: ask the enclosing context (an OwnPropertyContext too, see push), up to the
    // payload, whose parent is undefined.
    return this.parent?.lookup(name);
  }
}

/**
 * The text for a value, or undefined if it has none. A list or object has none: mustache.js
 * would print "[object Object]" or "a,b", which is never what the author meant (a list needs
 * {{#items}}…{{/items}}). Counting it as missing makes the mistake visible in the preview and,
 * from step 4, stops the send, instead of mailing the hole to a customer.
 */
function printable(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function ownPath(view: unknown, path: readonly string[]): { hit: boolean; value?: unknown } {
  let value = view;
  for (const segment of path) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, segment)) {
      return { hit: false };
    }
    value = (value as Record<string, unknown>)[segment];
  }
  return { hit: true, value };
}

/**
 * A Writer that escapes for the requested format, records missing variables, and counts its
 * output (gap 3). mustache.js builds the result from exactly two kinds of leaves, template text
 * (rawValue) and values (escapedValue); sections only concatenate leaves. So counting the leaves
 * counts the whole output, and the throw stops a runaway section at the limit.
 */
class CountingWriter extends Mustache.Writer {
  readonly missing = new Set<string>();
  private length = 0;

  constructor(private readonly options: RenderOptions) {
    super();
  }

  override rawValue(token: Token): string {
    return this.counted(token[1] ?? '');
  }

  override escapedValue(token: Token, context: Mustache.Context): string {
    const name = token[1] ?? '';
    const text = printable(context.lookup(name));
    if (text === undefined) {
      this.missing.add(name);
      return '';
    }
    return this.counted(this.options.format === 'html' ? Mustache.escape(text) : text);
  }

  override unescapedValue(): string {
    // syntaxError refuses {{{ }}} and {{& }}; reaching this means unchecked text was rendered.
    throw new Error('Unescaped output reached the renderer; the template was not checked');
  }

  private counted(text: string): string {
    this.length += text.length;
    if (this.length > this.options.maxLength) {
      throw new TemplateOutputTooLargeError(this.options.maxLength);
    }
    return text;
  }
}
