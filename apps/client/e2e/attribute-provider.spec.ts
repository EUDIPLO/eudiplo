import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { holdRequests } from './support/routes';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// The attribute provider list: its search, and a row's Delete with its confirmation, its busy
// state and the row leaving the list. The last test names a secret as the API key. The backend does not refuse to delete a provider that a
// credential configuration still names, so there is no in-use refusal to show here.

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;

test.beforeEach(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  // A tenant per test, so a repeated test finds the provider it deletes.
  tenant = await createTenant('attribute-provider', 'Attribute Provider', ['issuance:manage']);
  for (const [id, name, url] of [
    ['crm', 'Customer records', 'https://crm.example.com/claims'],
    ['hr', 'Staff directory', 'https://hr.example.com/claims'],
  ]) {
    const response = await tenantRequest(tenant, 'POST', '/issuer/attribute-providers', {
      id,
      name,
      url,
      auth: { type: 'none' },
    });
    expect(response.status, await response.clone().text()).toBe(201);
  }
});

test('finds an attribute provider by its URL and deletes it from its row', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/attribute-providers');
  const links = page.getByRole('table').getByRole('link');
  await expect(links).toHaveText(['Customer records', 'Staff directory']);

  const search = page.getByRole('searchbox', { name: /^Search attribute providers/ });
  await search.fill('hr.example');
  await expect(links).toHaveText(['Staff directory']);
  await expect(page.getByText(/^\s*1 of 2 attribute providers\s*$/)).toBeVisible();
  await search.fill('payroll');
  const noMatch = page.getByRole('cell', { name: 'No attribute provider matches "payroll".' });
  await expect(noMatch).toBeVisible();
  await noMatch.getByRole('button', { name: 'Clear search' }).click();
  await expect(links).toHaveCount(2);

  const remove = page.getByRole('button', { name: 'Delete attribute provider hr', exact: true });
  const other = page.getByRole('button', { name: 'Delete attribute provider crm', exact: true });
  await expect(remove).not.toHaveAttribute('aria-busy', 'true');
  const held = await holdRequests(page, 'DELETE', '/issuer/attribute-providers/hr');
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('"Staff directory"');
    void dialog.accept();
  });
  await remove.click();
  await held.sent;
  await expect(remove).toHaveAttribute('aria-disabled', 'true');
  await expect(remove).toHaveAccessibleDescription('Deleting the attribute provider…');
  await expect(other).toHaveAttribute('aria-disabled', 'true');
  await expect(other).toHaveAccessibleDescription('Wait until the other delete has finished');
  held.release();

  await expect(page.getByText('Attribute provider deleted successfully')).toBeVisible();
  await expect(links).toHaveText(['Customer records']);
  await expect(page.getByText(/^\s*1 attribute provider\s*$/)).toBeVisible();
  await expect(other).not.toHaveAttribute('aria-disabled', 'true');
  expect((await tenantRequest(tenant, 'GET', '/issuer/attribute-providers/hr')).status).toBe(404);
});

test('names a secret as the API key of an attribute provider', async ({ page }) => {
  const owner = await createTenant('provider-secret', 'Provider Secret', [
    'issuance:manage',
    'secrets:manage',
  ]);
  const created = await tenantRequest(owner, 'POST', '/secrets', {
    id: 'registry-key',
    description: 'Registry API key',
    uses: ['AttributeProvider:auth.config.value'],
    destinations: ['https://registry.example'],
    source: { type: 'stored', value: 'registry-s3cret' },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  await loginWithClientCredentials(page, owner.clientId, owner.clientSecret);

  await page.goto('/attribute-providers/create');
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill('registry');
  await page.getByRole('textbox', { name: 'Name' }).fill('Registry');
  await page.getByRole('textbox', { name: 'URL' }).fill('https://other.example/claims');
  await page.getByRole('combobox', { name: 'Auth Type' }).click();
  await page.getByRole('option', { name: 'API Key' }).click();
  await page.getByRole('textbox', { name: 'Header Name' }).fill('X-Api-Key');
  await page.getByRole('radio', { name: 'Use a secret' }).check();
  await page.getByRole('combobox', { name: 'Secret' }).click();
  await page.getByRole('option', { name: /^registry-key/ }).click();

  // The secret may not be sent to this URL: the form says so and sends nothing.
  await expect(
    page.getByText(
      'Secret "registry-key" may be sent only to https://registry.example, not to https://other.example.'
    )
  ).toBeVisible();
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).not.toHaveAttribute('aria-busy', 'true');
  await create.click();
  await expect(page).toHaveURL(/\/attribute-providers\/create$/);
  expect((await tenantRequest(owner, 'GET', '/issuer/attribute-providers/registry')).status).toBe(
    404
  );

  await page.getByRole('textbox', { name: 'URL' }).fill('https://registry.example/claims');
  await create.click();
  await expect(page).toHaveURL(/\/attribute-providers\/registry$/);
  const value = page.locator('dl.details > div').filter({ hasText: 'Header Value' });
  await expect(value).toContainText('Secret: registry-key');
  await expect(value.getByRole('link', { name: 'registry-key' })).toHaveAttribute(
    'href',
    '/secrets/registry-key'
  );
  const stored = await (
    await tenantRequest(owner, 'GET', '/issuer/attribute-providers/registry')
  ).json();
  expect(stored.auth.config.value).toEqual({ secretRef: 'registry-key' });
});
