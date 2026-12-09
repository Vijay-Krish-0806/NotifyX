import {
  Channel,
  newTemplate,
  type NewTemplateInput,
  type OrganizationId,
  reviseTemplate,
  type Template,
  TemplateAlreadyExistsError,
  TemplateInUseError,
  TemplateVersionConflictError,
  type TemplateWithVersion,
  toTemplateId,
  toTemplateVersionId,
} from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import {
  ACME,
  barrier,
  GLOBEX,
  newDelivery,
  newNotification,
  openSeededDatabase,
} from '../../test/domain-fixtures.js';
import { MustacheTemplateRenderer } from '../templating/mustache-template-renderer.js';
import { UuidV7IdGenerator } from '../uuid-v7-id-generator.js';
import { DEMO_IDS } from './demo-data.js';
import { PrismaUnitOfWork } from './prisma-unit-of-work.js';

const ids = new UuidV7IdGenerator();
const renderer = new MustacheTemplateRenderer();
const CREATED = new Date('2026-12-08T10:00:00.000Z');
const EDITED = new Date('2026-12-08T11:00:00.000Z');

async function open() {
  const prisma = await openSeededDatabase();
  return { prisma, unitOfWork: new PrismaUnitOfWork(prisma) };
}

function created(
  key: string,
  overrides: Partial<NewTemplateInput> = {},
  organizationId: OrganizationId = ACME,
): TemplateWithVersion {
  return newTemplate(
    {
      id: toTemplateId(ids.newId()),
      versionId: toTemplateVersionId(ids.newId()),
      organizationId,
      key,
      channel: Channel.EMAIL,
      category: 'transactional',
      content: { subject: 'Welcome, {{name}}', body: 'Hi {{name}}, thanks for joining.' },
      at: CREATED,
      ...overrides,
    },
    renderer,
  );
}

function revised(template: Template, body: string, baseVersion = template.currentVersion) {
  return reviseTemplate(
    template,
    {
      baseVersion,
      versionId: toTemplateVersionId(ids.newId()),
      content: { subject: 'Welcome, {{name}}', body },
      at: EDITED,
    },
    renderer,
  );
}

describe('PrismaTemplateRepository', () => {
  it('stores a template with version 1, and reads both back', async () => {
    const { unitOfWork } = await open();
    const { template, version } = created('welcome');

    await unitOfWork.run(({ templates }) => templates.add(template, version));

    const found = await unitOfWork.run(async ({ templates }) => ({
      template: await templates.findById(ACME, template.id),
      version: await templates.findVersion(ACME, template.id, 1),
    }));
    expect(found).toEqual({ template, version });
  });

  it('refuses a second template for the same event and channel, but not another channel or tenant', async () => {
    const { unitOfWork } = await open();
    const first = created('welcome');
    await unitOfWork.run(({ templates }) => templates.add(first.template, first.version));

    const sameAgain = created('welcome');
    await expect(
      unitOfWork.run(({ templates }) => templates.add(sameAgain.template, sameAgain.version)),
    ).rejects.toBeInstanceOf(TemplateAlreadyExistsError);

    const sms = created('welcome', {
      channel: Channel.SMS,
      content: { subject: null, body: 'Hi' },
    });
    const globex = created('welcome', {}, GLOBEX);
    await unitOfWork.run(async ({ templates }) => {
      await templates.add(sms.template, sms.version);
      await templates.add(globex.template, globex.version);
    });
  });

  it('lists only the tenant’s templates, by key, then channel in enum order', async () => {
    const { unitOfWork } = await open();
    const toAdd = [
      created('welcome', { channel: Channel.SMS, content: { subject: null, body: 'Hi' } }),
      created('welcome'),
      created('a-first'),
      created('globex-only', {}, GLOBEX),
    ];
    await unitOfWork.run(async ({ templates }) => {
      for (const { template, version } of toAdd) await templates.add(template, version);
    });

    const listed = await unitOfWork.run(({ templates }) => templates.list(ACME));

    // The demo data's two 'order-shipped' templates are Acme's too.
    expect(listed.map((t) => `${t.key}/${t.channel}`)).toEqual([
      'a-first/email',
      'order-shipped/email',
      'order-shipped/sms',
      'welcome/email',
      'welcome/sms',
    ]);
  });

  it('adds a version on top of the current one, keeping the old version as it was', async () => {
    const { unitOfWork } = await open();
    const v1 = created('welcome');
    await unitOfWork.run(({ templates }) => templates.add(v1.template, v1.version));

    const v2 = revised(v1.template, 'Hello {{name}}!');
    await unitOfWork.run(({ templates }) => templates.addVersion(v2.version));

    const after = await unitOfWork.run(async ({ templates }) => ({
      template: await templates.findById(ACME, v1.template.id),
      versions: await templates.listVersions(ACME, v1.template.id),
    }));
    expect(after.template?.currentVersion).toBe(2);
    // Newest first; version 1 untouched.
    expect(after.versions).toEqual([v2.version, v1.version]);
  });

  it('refuses a version built on an outdated base', async () => {
    const { unitOfWork } = await open();
    const v1 = created('welcome');
    await unitOfWork.run(({ templates }) => templates.add(v1.template, v1.version));
    // Two editors both load version 1; the first saves.
    const first = revised(v1.template, 'First editor');
    const second = revised(v1.template, 'Second editor');
    await unitOfWork.run(({ templates }) => templates.addVersion(first.version));

    await expect(
      unitOfWork.run(({ templates }) => templates.addVersion(second.version)),
    ).rejects.toBeInstanceOf(TemplateVersionConflictError);
    const current = await unitOfWork.run(({ templates }) =>
      templates.findVersion(ACME, v1.template.id, 2),
    );
    expect(current?.body).toBe('First editor');
  });

  it('lets exactly one of many concurrent saves from the same base win', async () => {
    const { unitOfWork } = await open();
    const v1 = created('welcome');
    await unitOfWork.run(({ templates }) => templates.add(v1.template, v1.version));
    const PARALLEL_SAVES = 10;

    // Each transaction waits at the barrier until all ten are open, then they all save
    // "version 2" at once (see barrier in domain-fixtures).
    const allOpen = barrier(PARALLEL_SAVES);
    const results = await Promise.allSettled(
      Array.from({ length: PARALLEL_SAVES }, (_, editor) =>
        unitOfWork.run(async ({ templates }) => {
          await allOpen();
          await templates.addVersion(revised(v1.template, `Editor ${String(editor)}`).version);
        }),
      ),
    );

    const failures = results.flatMap((result) =>
      // A rejection reason is typed any: name it unknown, so it must be checked before use.
      result.status === 'rejected' ? [result.reason as unknown] : [],
    );
    expect(failures).toHaveLength(PARALLEL_SAVES - 1);
    for (const failure of failures) expect(failure).toBeInstanceOf(TemplateVersionConflictError);
    const versions = await unitOfWork.run(({ templates }) =>
      templates.listVersions(ACME, v1.template.id),
    );
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
  });

  it('keeps tenants apart: another tenant’s template is not found, not changed, not deleted', async () => {
    const { unitOfWork } = await open();
    const acme = created('welcome');
    await unitOfWork.run(({ templates }) => templates.add(acme.template, acme.version));

    const asGlobex = await unitOfWork.run(async ({ templates }) => ({
      template: await templates.findById(GLOBEX, acme.template.id),
      version: await templates.findVersion(GLOBEX, acme.template.id, 1),
      versions: await templates.listVersions(GLOBEX, acme.template.id),
      removal: await templates.remove(GLOBEX, acme.template.id),
    }));
    // A version Globex builds for Acme's template carries Globex's organization: no row matches.
    const planted = revised({ ...acme.template, organizationId: GLOBEX }, 'Planted by Globex');
    await expect(
      unitOfWork.run(({ templates }) => templates.addVersion(planted.version)),
    ).rejects.toBeInstanceOf(TemplateVersionConflictError);

    expect(asGlobex).toEqual({
      template: undefined,
      version: undefined,
      versions: [],
      removal: 'notFound',
    });
    const stillAcmes = await unitOfWork.run(({ templates }) =>
      templates.findById(ACME, acme.template.id),
    );
    expect(stillAcmes).toEqual(acme.template);
  });

  it('deletes a template that was never used, with all its versions', async () => {
    const { prisma, unitOfWork } = await open();
    const v1 = created('welcome');
    await unitOfWork.run(({ templates }) => templates.add(v1.template, v1.version));
    await unitOfWork.run(({ templates }) =>
      templates.addVersion(revised(v1.template, 'v2').version),
    );

    const removal = await unitOfWork.run(({ templates }) => templates.remove(ACME, v1.template.id));

    expect(removal).toBe('deleted');
    expect(await prisma.templateVersion.count({ where: { templateId: v1.template.id } })).toBe(0);
  });

  it('refuses to delete a template a delivery used, and keeps every version', async () => {
    const { prisma, unitOfWork } = await open();
    const emailTemplateId = toTemplateId(DEMO_IDS.orderShippedEmail);
    // A delivery rendered with the demo email template's version 1.
    const notification = newNotification();
    await unitOfWork.run(async ({ notifications, deliveries }) => {
      await notifications.add(notification);
      await deliveries.save(newDelivery(notification, Channel.EMAIL));
    });

    await expect(
      unitOfWork.run(({ templates }) => templates.remove(ACME, emailTemplateId)),
    ).rejects.toBeInstanceOf(TemplateInUseError);
    expect(await prisma.templateVersion.count({ where: { templateId: emailTemplateId } })).toBe(1);
  });
});
