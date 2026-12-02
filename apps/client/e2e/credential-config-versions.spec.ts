import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { createKeyChain } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// Credential configuration versions and the disabled flag: a change of issued content starts a
// new version that the Versions tab lists, and Disable stops new offers until Enable.

test.use({ storageState: { cookies: [], origins: [] } });
// Each test builds on the configuration the earlier ones changed.
test.describe.configure({ mode: 'serial' });

const configId = 'membership';

let tenant: TestTenant;

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('credential-config-versions', 'Credential Config Versions', [
    'issuance:manage',
    'keys:manage',
  ]);
  const signing = await createKeyChain(tenant.token, 'attestation', 'Versions signing');
  const created = await apiRequest('POST', '/issuer/credentials', {
    id: configId,
    vct: 'urn:example:membership',
    keyChainId: signing,
    keyBinding: true,
    statusManagement: true,
    lifeTime: 3600,
    config: { format: 'dc+sd-jwt', display: [{ name: 'Membership', locale: 'en' }] },
    fields: [{ path: ['name'], type: 'string', defaultValue: 'Ada' }],
  });
  expect(created.status, await created.clone().text()).toBe(201);
});

const apiRequest = (method: string, path: string, body?: unknown) =>
  tenantRequest(tenant, method, path, body);

test('lists every version with the fields it changed', async ({ page }) => {
  const changed = await apiRequest('PATCH', `/issuer/credentials/${configId}`, {
    lifeTime: 7200,
  });
  expect((await changed.json()).version).toBe(2);

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/credential-config/${configId}`);
  await expect(page.getByText('Version 2', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: /Versions/ }).click();
  const history = page.getByRole('table', { name: 'Versions of the credential configuration' });
  await expect(history.getByRole('row', { name: /^2\s*Current.*lifeTime/ })).toBeVisible();
  await expect(history.getByRole('row', { name: /^1\s.*Created/ })).toBeVisible();

  await page.getByRole('button', { name: 'Show content of version 1' }).click();
  await expect(page.getByRole('heading', { name: 'Version 1' })).toBeVisible();
  await expect(page.getByLabel('Content of version 1')).toContainText('"lifeTime": 3600');
});

test('disables after confirming, so offers are refused, and enables again', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/credential-config/${configId}`);
  const disable = page.getByRole('button', { name: 'Disable' });
  // The ownership lookup swallows clicks while it runs.
  await expect(disable).not.toHaveAttribute('aria-busy', 'true');

  /** Clicks the button and answers the confirmation it opens; returns its question. */
  const answer = async (button: typeof disable, accept: boolean) => {
    // A click waits until its dialog is answered, so the answer is set up first.
    const question = new Promise<string>((resolve) =>
      page.once('dialog', (dialog) => {
        resolve(dialog.message());
        void (accept ? dialog.accept() : dialog.dismiss());
      })
    );
    await button.click();
    return question;
  };

  // Declining the confirmation changes nothing.
  await answer(disable, false);
  await expect(page.getByText('Disabled', { exact: true })).toHaveCount(0);

  expect(await answer(disable, true)).toContain('New offers of it are refused');
  await expect(page.getByText('Credential config disabled')).toBeVisible();
  await expect(page.getByText('Disabled', { exact: true })).toBeVisible();
  await expect(page.getByRole('note')).toContainText('new offers are refused');

  const stored = await (await apiRequest('GET', `/issuer/credentials/${configId}`)).json();
  expect(stored).toMatchObject({ disabled: true, version: 2 });
  const offer = await apiRequest('POST', '/issuer/offer', {
    response_type: 'uri',
    credentialConfigurationIds: [configId],
    flow: 'pre_authorized_code',
  });
  expect(offer.status).toBe(400);

  // The list marks it too.
  await page.goto('/credential-config');
  await expect(page.getByRole('row', { name: new RegExp(`${configId}.*Disabled`) })).toBeVisible();

  await page.goto(`/credential-config/${configId}`);
  const enable = page.getByRole('button', { name: 'Enable' });
  await expect(enable).not.toHaveAttribute('aria-busy', 'true');
  await answer(enable, true);
  await expect(page.getByText('Credential config enabled')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Disable' })).toBeVisible();
  expect((await (await apiRequest('GET', `/issuer/credentials/${configId}`)).json()).disabled).toBe(
    false
  );
});
