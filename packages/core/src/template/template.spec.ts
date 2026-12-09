import { describe, expect, it } from 'vitest';
import { Channel } from '../delivery/channel.js';
import type { TemplateRenderer } from '../ports/template-renderer.js';
import { toOrganizationId, toTemplateId, toTemplateVersionId } from '../shared/ids.js';
import { newTemplate, reviseTemplate, type NewTemplateInput, type Template } from './template.js';
import {
  TemplateSubjectNotAllowedError,
  TemplateSubjectRequiredError,
  TemplateSyntaxError,
  TemplateVersionConflictError,
} from './template-errors.js';

/**
 * Stands in for the Mustache adapter: these tests are about WHEN core asks for a syntax check and
 * what it does with the answer, not about Mustache's grammar (tested in the adapter).
 */
const renderer: TemplateRenderer = {
  syntaxError: (source) =>
    source.includes('BROKEN') ? 'Unclosed section "items" at 0' : undefined,
  render: () => {
    throw new Error('not used by these tests');
  },
};

const CREATED = new Date('2026-12-08T10:00:00.000Z');
const EDITED = new Date('2026-12-08T11:00:00.000Z');

function input(overrides: Partial<NewTemplateInput> = {}): NewTemplateInput {
  return {
    id: toTemplateId('template-1'),
    versionId: toTemplateVersionId('version-1'),
    organizationId: toOrganizationId('acme'),
    key: 'order-shipped',
    channel: Channel.EMAIL,
    category: 'transactional',
    content: { subject: 'Order {{orderId}} shipped', body: 'Hi {{name}}' },
    at: CREATED,
    ...overrides,
  };
}

function edit(template: Template, baseVersion: number, body = 'Hello {{name}}') {
  return reviseTemplate(
    template,
    {
      baseVersion,
      versionId: toTemplateVersionId(`version-${String(baseVersion + 1)}`),
      content: { subject: 'Order {{orderId}} shipped', body },
      at: EDITED,
    },
    renderer,
  );
}

describe('newTemplate', () => {
  it('creates the template at version 1, with that version holding the text', () => {
    const { template, version } = newTemplate(input(), renderer);

    expect(template).toMatchObject({ currentVersion: 1, key: 'order-shipped', createdAt: CREATED });
    expect(version).toEqual({
      id: 'version-1',
      organizationId: 'acme',
      templateId: 'template-1',
      version: 1,
      subject: 'Order {{orderId}} shipped',
      body: 'Hi {{name}}',
      createdAt: CREATED,
    });
  });

  it('requires a subject for email', () => {
    expect(() => newTemplate(input({ content: { subject: null, body: 'Hi' } }), renderer)).toThrow(
      TemplateSubjectRequiredError,
    );
  });

  it('refuses a subject for SMS, which has nowhere to show it', () => {
    expect(() =>
      newTemplate(
        input({ channel: Channel.SMS, content: { subject: 'Hi', body: 'Hi' } }),
        renderer,
      ),
    ).toThrow(TemplateSubjectNotAllowedError);
  });

  it('lets push and in-app take a subject (a title) or not', () => {
    for (const channel of [Channel.PUSH, Channel.IN_APP]) {
      for (const subject of ['Shipped', null]) {
        expect(() =>
          newTemplate(input({ channel, content: { subject, body: 'Hi' } }), renderer),
        ).not.toThrow();
      }
    }
  });
});

describe('reviseTemplate', () => {
  it('adds the next version and makes it current, leaving the template otherwise unchanged', () => {
    const { template } = newTemplate(input(), renderer);

    const { template: revised, version } = edit(template, 1);

    expect(revised).toEqual({ ...template, currentVersion: 2 });
    expect(version).toMatchObject({ version: 2, body: 'Hello {{name}}', createdAt: EDITED });
  });

  it('counts up from the version it was given: 2 then 3', () => {
    const v1 = newTemplate(input(), renderer).template;
    const v2 = edit(v1, 1).template;

    expect(edit(v2, 2).version.version).toBe(3);
  });

  it('refuses an edit made against an older version (someone saved in between)', () => {
    const v1 = newTemplate(input(), renderer).template;
    const v2 = edit(v1, 1).template;

    // A second editor who also loaded version 1 now saves.
    expect(() => edit(v2, 1)).toThrow(TemplateVersionConflictError);
  });

  it('applies the subject rule of the template’s channel to every version', () => {
    const { template } = newTemplate(input(), renderer);

    expect(() =>
      reviseTemplate(
        template,
        {
          baseVersion: 1,
          versionId: toTemplateVersionId('version-2'),
          content: { subject: null, body: 'Hi' },
          at: EDITED,
        },
        renderer,
      ),
    ).toThrow(TemplateSubjectRequiredError);
  });

  it('checks the syntax of every version, so a broken edit is refused when saved', () => {
    const { template } = newTemplate(input(), renderer);

    expect(() => edit(template, 1, '{{#items}} BROKEN')).toThrow(TemplateSyntaxError);
  });
});

describe('syntax check', () => {
  it.each([
    ['subject', { subject: 'BROKEN', body: 'Hi' }],
    ['body', { subject: 'Hi', body: 'BROKEN' }],
  ] as const)('refuses a %s that is not a valid template, naming the field', (field, content) => {
    const attempt = () => newTemplate(input({ content }), renderer);

    expect(attempt).toThrow(TemplateSyntaxError);
    expect(attempt).toThrow(`The ${field} is not a valid template: Unclosed section "items" at 0`);
  });
});
