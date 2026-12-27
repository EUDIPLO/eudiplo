import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { hasRootCredentials, resolvedE2EConfig } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant } from './support/tenants';

// JSON View takes the file "Download configuration" saves, a document with $schema and spec, and
// shows its spec, so that nobody has to unpack the file by hand.

test.use({
  storageState: { cookies: [], origins: [] },
  permissions: ['clipboard-read', 'clipboard-write'],
});

const api = resolvedE2EConfig.apiBaseUrl;

interface ConfigDocument {
  $schema: string;
  spec: Record<string, unknown>;
}

test.beforeEach(() => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
});

/** Signs in to a new tenant with the verification config "source" and downloads that config. */
async function downloadConfig(page: Page, tenantId: string): Promise<ConfigDocument> {
  const tenant = await createTenant(tenantId, 'JSON View Document E2E', [
    'tenant:admin',
    'presentation:manage',
  ]);
  const created = await fetch(`${api}/api/verifier/config`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenant.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'source',
      description: 'Costs ${PRICE}',
      lifeTime: 120,
      skewSeconds: 5,
      allowUntrustedIssuers: true,
      dcql_query: {
        credentials: [
          { id: 'pid', format: 'dc+sd-jwt', meta: { vct_values: ['urn:eudi:pid:de:1'] } },
        ],
      },
    }),
  });
  expect(created.status, await created.text()).toBe(201);

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/presentation-config/source');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download configuration' }).click();
  const download = await downloading;
  return JSON.parse(await readFile(await download.path(), 'utf8')) as ConfigDocument;
}

/** Replaces the JSON in the open JSON View with `json` from the clipboard, as a user pastes it. */
async function paste(page: Page, json: unknown) {
  await page.evaluate((text) => navigator.clipboard.writeText(text), JSON.stringify(json, null, 2));
  await page.getByRole('dialog').locator('.monaco-editor .view-line').first().click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+V');
}

test('JSON View shows and applies the settings of a downloaded file', async ({ page }) => {
  const file = await downloadConfig(page, 'json-view-document-e2e');
  // An export writes stored text in the escaped form.
  expect(file.spec['description']).toBe('Costs $${PRICE}');

  await page.goto('/presentation-config/create');
  await page.getByRole('button', { name: 'JSON View' }).click();
  await paste(page, file);

  const dialog = page.getByRole('dialog');
  const note = dialog.getByRole('status');
  await expect(note).toContainText('Configuration file recognized');
  await expect(note).toContainText('This page cannot set skewSeconds, so');
  const editor = dialog.locator('.view-lines');
  await expect(editor).toContainText('"source"');
  await expect(editor).not.toContainText('$schema');
  await expect(dialog.locator('mat-error')).toHaveCount(0);
  // Replacing the text recreates the editor, which keeps the focus of the paste.
  await expect(dialog.locator('.monaco-editor.focused')).toBeVisible();

  await dialog.getByRole('button', { name: 'Apply Changes' }).click();
  await expect(dialog).toHaveCount(0);

  // The form holds the settings now, so JSON View shows them again.
  await page.getByRole('button', { name: 'JSON View' }).click();
  await expect(editor).toContainText('Costs ${PRICE}');
  await expect(editor).toContainText('"lifeTime": 120');
});

test('JSON View refuses a file of another kind and keeps the ID of the edited config', async ({
  page,
}) => {
  const { $schema, spec } = await downloadConfig(page, 'json-view-kind-e2e');
  await page.goto('/presentation-config/source/edit');
  await page.getByRole('button', { name: 'JSON View' }).click();

  const otherKind = $schema.replace('PresentationConfigFile', 'WebhookEndpointConfigFile');
  await paste(page, { $schema: otherKind.replace(/\/v\d+\//, '/v1/'), spec });
  const dialog = page.getByRole('dialog');
  // Only the reason, without errors of the schema about the document around the settings.
  await expect(dialog.locator('mat-error')).toHaveText([
    'This file configures a webhook endpoint, but this page edits a verification config.',
  ]);
  await expect(dialog.locator('mat-error')).toBeInViewport();
  await dialog.getByRole('button', { name: 'Apply Changes' }).click();
  await expect(dialog).toBeVisible();

  await paste(page, { $schema, spec: { ...spec, id: 'other', lifeTime: 90 } });
  await expect(dialog.locator('mat-error')).toHaveCount(0);
  await expect(dialog.getByRole('status')).toContainText(
    'Its ID other is not used: the ID stays source.'
  );
  await expect(dialog.locator('.view-lines')).toContainText('"id": "source"');
  await dialog.getByRole('button', { name: 'Apply Changes' }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'JSON View' }).click();
  await expect(dialog.locator('.view-lines')).toContainText('"lifeTime": 90');
});
