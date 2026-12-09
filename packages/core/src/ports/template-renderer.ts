/**
 * Port: fills a template's {{variables}} with a notification's payload.
 *
 * Core decides WHAT is rendered and with which rules (which text is HTML, how long the output may
 * be, what counts as a missing variable: template/render.ts). The adapter decides HOW: it owns
 * the template language. Today that is Mustache (packages/infrastructure); swapping engines means
 * writing a new adapter, and no rule in core changes.
 *
 * The template language must be LOGIC-LESS: variables and sections only, no expressions, no
 * function calls, nothing that runs code. Templates are written by tenants and payloads are sent
 * by their backends, so both are untrusted input to us.
 */
import type { JsonObject } from '../shared/json.js';

/**
 * How values are escaped when inserted.
 * - 'html': for an email body, which a mail client renders as HTML. A payload value such as
 *   "<img src=x onerror=…>" must arrive as visible text, not as markup.
 * - 'text': for subjects, SMS and push, which are shown as plain text. HTML-escaping there would
 *   show "Tom &amp; Jerry" to the reader.
 */
export type TemplateFormat = 'html' | 'text';

export interface RenderOptions {
  readonly format: TemplateFormat;
  /** The longest output allowed, in characters. */
  readonly maxLength: number;
}

export interface RenderedText {
  readonly text: string;
  /**
   * Variables the template printed but the payload had no text for (absent, null, or a list or
   * object, which only a section can use), in the order first met, without repeats. Dotted names
   * as written: "order.id".
   * Only printed variables count: a {{#section}} that is absent is the template's way of saying
   * "only if present", which is not a mistake.
   */
  readonly missingVariables: readonly string[];
}

export interface TemplateRenderer {
  /**
   * Why `source` is not a valid template (for example 'Unclosed section "items" at 12'), or
   * undefined if it is. Returns rather than throws: core turns the answer into its own
   * TemplateSyntaxError, naming the field (subject or body).
   */
  syntaxError(source: string): string | undefined;

  /**
   * Renders a template that passed syntaxError.
   *
   * @throws TemplateOutputTooLargeError once the output passes `options.maxLength`; rendering
   *   stops there instead of building the whole string first.
   */
  render(source: string, variables: JsonObject, options: RenderOptions): RenderedText;
}
