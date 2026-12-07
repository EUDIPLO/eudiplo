import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// The status list publication target: set it up, keep its stored secret, remove it.

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;

test.beforeEach(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('status-list-target', 'Status List Publication Target', [
    'issuance:manage',
  ]);
});

test('sets up, keeps the secret of, and removes a publication target', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/status-lists');
  await page.getByRole('link', { name: 'Publication target' }).click();
  await expect(page.getByRole('heading', { name: 'Status List Publication Target' })).toBeVisible();
  await expect(page.getByText('No publication target.')).toBeVisible();

  // The public URL decides where new credentials' status is fetched: only tenant:admin sets it.
  await expect(page.getByLabel('Public base URL')).toBeDisabled();
  await expect(page.getByText('Needs the tenant:admin role')).toBeVisible();

  await page.getByLabel('Endpoint').fill('https://s3.example.com');
  await page.getByLabel('Region').fill('eu-central-1');
  await page.getByRole('textbox', { name: 'Bucket' }).fill('status-lists');
  await page.getByLabel('Access key ID').fill('AKIAEXAMPLE');
  await page.getByLabel('Secret access key').fill('example-secret');
  const save = page.getByRole('button', { name: 'Save Target' });
  await expect(save).not.toHaveAttribute('aria-busy', 'true');
  await save.click();
  await expect(page.getByText('Publication target saved')).toBeVisible();
  await expect(page.getByText(/pushed to bucket\s+status-lists/)).toBeVisible();

  // The secret is never sent back; saved empty, the stored one is kept.
  const stored = await tenantRequest(tenant, 'GET', '/status-list-config/publication');
  expect(await stored.json()).toMatchObject({ secretAccessKey: '<redacted>' });
  await page.reload();
  await expect(page.getByLabel('Secret access key')).toHaveValue('');
  await expect(page.getByText('Stored. Leave empty to keep it')).toBeVisible();
  await page.getByLabel('Region').fill('eu-west-1');
  await save.click();
  await expect(page.getByText('Publication target saved')).toBeVisible();

  // Another endpoint needs the secret again.
  await page.getByLabel('Endpoint').fill('https://minio.example.com');
  await save.click();
  await expect(page.getByText('Enter the secret again')).toBeVisible();
  await page.getByLabel('Endpoint').fill('https://s3.example.com');

  page.once('dialog', (dialog) => void dialog.accept());
  const remove = page.getByRole('button', { name: 'Remove Target' });
  await expect(remove).not.toHaveAttribute('aria-busy', 'true');
  await remove.click();
  await expect(page.getByText('Publication target removed')).toBeVisible();
  await expect(page.getByText('No publication target.')).toBeVisible();
  const removed = await tenantRequest(tenant, 'GET', '/status-list-config/publication');
  expect(await removed.text()).toBe('');
});

test('asks before leaving with unsaved changes', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/status-lists/publication');
  await page.getByLabel('Endpoint').fill('https://s3.example.com');

  let asked = false;
  page.once('dialog', (dialog) => {
    asked = true;
    void dialog.dismiss();
  });
  await page.getByRole('link', { name: 'Back to Status Lists' }).click();
  await expect.poll(() => asked).toBe(true);
  await expect(page).toHaveURL(/\/status-lists\/publication$/);
});
