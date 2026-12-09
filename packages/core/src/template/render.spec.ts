import { describe, expect, it } from 'vitest';
import { Channel } from '../delivery/channel.js';
import type { RenderOptions, TemplateRenderer } from '../ports/template-renderer.js';
import { MAX_RENDERED_BODY_LENGTH, MAX_RENDERED_SUBJECT_LENGTH, renderMessage } from './render.js';
import { TemplateSubjectRequiredError, TemplateSyntaxError } from './template-errors.js';

/**
 * A tiny stand-in for the Mustache adapter: replaces {{name}} and records what it was asked.
 * These tests check core's decisions (which format, which limit, how missing variables are
 * merged); the real template language is tested with the adapter.
 */
function recordingRenderer() {
  const calls: { source: string; options: RenderOptions }[] = [];
  const renderer: TemplateRenderer = {
    syntaxError: (source) => (source.includes('{{#') ? 'Unclosed section' : undefined),
    render: (source, variables, options) => {
      calls.push({ source, options });
      const missingVariables: string[] = [];
      const text = source.replace(/\{\{(\w+)\}\}/g, (_tag, name: string) => {
        const value = variables[name];
        if (value === undefined || value === null) {
          missingVariables.push(name);
          return '';
        }
        return typeof value === 'string' ? value : JSON.stringify(value);
      });
      return { text, missingVariables };
    },
  };
  return { renderer, calls };
}

describe('renderMessage', () => {
  it('fills subject and body with the payload', () => {
    const { renderer } = recordingRenderer();

    const message = renderMessage(
      renderer,
      Channel.EMAIL,
      { subject: 'Order {{orderId}} shipped', body: 'Hi {{name}}' },
      { orderId: 'A-42', name: 'Asha' },
    );

    expect(message).toEqual({
      subject: 'Order A-42 shipped',
      body: 'Hi Asha',
      missingVariables: [],
    });
  });

  it('renders only an email body as HTML; subjects and other channels are plain text', () => {
    const email = recordingRenderer();
    renderMessage(email.renderer, Channel.EMAIL, { subject: 'S', body: 'B' }, {});
    expect(email.calls.map((call) => call.options)).toEqual([
      { format: 'text', maxLength: MAX_RENDERED_SUBJECT_LENGTH },
      { format: 'html', maxLength: MAX_RENDERED_BODY_LENGTH },
    ]);

    for (const channel of [Channel.SMS, Channel.PUSH, Channel.IN_APP]) {
      const other = recordingRenderer();
      renderMessage(other.renderer, channel, { subject: null, body: 'B' }, {});
      expect(other.calls.map((call) => call.options.format)).toEqual(['text']);
    }
  });

  it('lists each missing variable once, subject first (reports; does not refuse)', () => {
    const { renderer } = recordingRenderer();

    const message = renderMessage(
      renderer,
      Channel.EMAIL,
      { subject: 'Order {{orderId}}', body: '{{name}}, order {{orderId}} is {{status}}' },
      { status: 'late' },
    );

    expect(message.missingVariables).toEqual(['orderId', 'name']);
    expect(message.body).toBe(', order  is late');
  });

  it('checks the content rules before rendering, so unchecked text is never rendered', () => {
    const { renderer, calls } = recordingRenderer();

    expect(() => renderMessage(renderer, Channel.EMAIL, { subject: null, body: 'Hi' }, {})).toThrow(
      TemplateSubjectRequiredError,
    );
    expect(() =>
      renderMessage(renderer, Channel.SMS, { subject: null, body: '{{#items}}' }, {}),
    ).toThrow(TemplateSyntaxError);
    expect(calls).toEqual([]);
  });
});
