import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// Creates a stored secret, edits it without its value, needs the value again when the edit
// widens where it may go, and deletes it. The value is never shown or returned.

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('secrets', 'Secrets', ['secrets:manage', 'issuance:manage']);
});

test('creates, edits and deletes a stored secret', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.locator('mat-sidenav').getByText('Secrets', { exact: true }).click();
  await expect(page.getByText('No secrets yet.')).toBeVisible();
  await expect(page.getByRole('note')).toContainText(
    'Webhook endpoints and attribute providers can name a secret'
  );
  // The header and the empty state both offer it.
  await page.getByRole('link', { name: 'Create secret', exact: true }).first().click();

  await page.getByRole('textbox', { name: 'ID' }).fill('crm-key');
  await page.getByRole('textbox', { name: 'Description' }).fill('API key of the CRM');
  const value = page.getByLabel(/^Value/);
  await expect(value).toHaveAttribute('type', 'password');
  await value.fill('first-s3cret');
  await page.getByRole('combobox', { name: 'Fields that may use it' }).click();
  await page.getByRole('option', { name: /^Webhook endpoint: API key/ }).click();
  await page.keyboard.press('Escape');
  // Only these origins is the default; the first row is there.
  await expect(page.getByRole('radio', { name: 'Only these origins' })).toBeChecked();
  await page.getByRole('textbox', { name: 'Origin 1' }).fill('https://crm.example');
  await page.getByRole('button', { name: 'Create', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Secret: crm-key', exact: true })).toBeVisible();
  await expect(page.getByText('Stored encrypted. It is never shown')).toBeVisible();
  await expect(page.getByText('https://crm.example')).toBeVisible();
  await expect(page.getByText('first-s3cret')).toHaveCount(0);

  // The API returns no value either.
  const read = await tenantRequest(tenant, 'GET', '/secrets/crm-key');
  expect(read.status).toBe(200);
  const body = await read.json();
  expect(JSON.stringify(body)).not.toContain('first-s3cret');
  expect(body.source).toEqual({ type: 'stored' });

  // The list shows it.
  await page.getByRole('link', { name: 'Back to Secrets' }).click();
  await expect(page.getByRole('link', { name: 'crm-key', exact: true })).toBeVisible();
  await expect(page.getByText('1 secret', { exact: true })).toBeVisible();

  // An edit without the value keeps the stored one.
  await page.getByRole('link', { name: 'Edit secret crm-key' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Secret' })).toBeVisible();
  await expect(value).toHaveValue('');
  await expect(value).toHaveAttribute('placeholder', 'Leave empty to keep the stored value');
  await expect(page.getByRole('textbox', { name: 'ID' })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Description' }).fill('CRM API key');
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(page).toHaveURL(/\/secrets\/crm-key$/);
  await expect(page.getByText('CRM API key')).toBeVisible();
  const kept = await (await tenantRequest(tenant, 'GET', '/secrets/crm-key')).json();
  expect(kept.valueUpdatedAt).toBe(body.valueUpdatedAt);

  // A field more needs the value again, before anything is sent.
  await page.getByRole('link', { name: 'Edit secret', exact: true }).click();
  await page.getByRole('combobox', { name: 'Fields that may use it' }).click();
  await page.getByRole('option', { name: /^Attribute provider: API key/ }).click();
  await page.keyboard.press('Escape');
  await expect(
    page.getByText('Enter the value again: the secret may now reach a field or origin')
  ).toBeVisible();
  let sent = false;
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().endsWith('/secrets/crm-key')) sent = true;
  });
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(value).toBeFocused();
  expect(sent).toBe(false);
  await value.fill('second-s3cret');
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(page).toHaveURL(/\/secrets\/crm-key$/);
  await expect(page.getByText('Attribute provider: API key')).toBeVisible();

  // Delete asks first, then the list is empty again.
  await page.getByRole('link', { name: 'Back to Secrets' }).click();
  page.once('dialog', (confirm) => {
    expect(confirm.message()).toBe(
      'Delete secret "crm-key"? Its stored value is deleted with it. This cannot be undone.'
    );
    void confirm.accept();
  });
  await page.getByRole('button', { name: 'Delete secret crm-key' }).click();
  await expect(page.getByText('Secret deleted')).toBeVisible();
  await expect(page.getByText('No secrets yet.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Secrets', level: 1 })).toBeFocused();
  expect((await tenantRequest(tenant, 'GET', '/secrets/crm-key')).status).toBe(404);
});

test('shows why an environment source is refused, and deletes a secret from its page', async ({
  page,
}) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);

  // CRM_API_KEY is no variable of the tenant's own (EUDIPLO_<TENANT>__…), so the backend refuses it.
  await page.goto('/secrets/create');
  await page.getByRole('textbox', { name: 'ID' }).fill('env-key');
  await page.getByRole('radio', { name: 'Environment variable' }).check();
  await page.getByRole('textbox', { name: 'Environment variable' }).fill('CRM_API_KEY');
  // Any address warns about who then chooses where the value goes.
  await page.getByRole('radio', { name: 'Any address' }).check();
  await expect(
    page.getByText('Whoever may write a field that names this secret then chooses')
  ).toBeVisible();
  await page.getByRole('combobox', { name: 'Fields that may use it' }).click();
  await page.getByRole('option', { name: /^Webhook endpoint: API key/ }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(
    page.getByText(
      /Failed to create secret: source: \$\{env:CRM_API_KEY\} is refused: it is no reference of tenant '[^']+' itself; name a variable starting with EUDIPLO_/
    )
  ).toBeVisible();
  await expect(page).toHaveURL(/\/secrets\/create$/);
  expect((await tenantRequest(tenant, 'GET', '/secrets/env-key')).status).toBe(404);

  // A stored secret, created through the API, is deleted from its own page.
  const created = await tenantRequest(tenant, 'POST', '/secrets', {
    id: 'page-key',
    uses: ['WebhookEndpoint:auth.config.value'],
    allowAnyDestination: true,
    source: { type: 'stored', value: 'page-s3cret' },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  await page.goto('/secrets/page-key');
  await expect(page.getByRole('heading', { name: 'Secret: page-key', exact: true })).toBeVisible();
  page.once('dialog', (confirm) => {
    expect(confirm.message()).toBe(
      'Delete secret "page-key"? Its stored value is deleted with it. This cannot be undone.'
    );
    void confirm.accept();
  });
  await page.getByRole('button', { name: 'Delete secret' }).click();
  await expect(page).toHaveURL(/\/secrets$/);
  await expect(page.getByText('Secret deleted')).toBeVisible();
  expect((await tenantRequest(tenant, 'GET', '/secrets/page-key')).status).toBe(404);
});

test('names a secret as the API key of a webhook endpoint, and keeps it while it is named', async ({
  page,
}) => {
  const created = await tenantRequest(tenant, 'POST', '/secrets', {
    id: 'shop-key',
    description: 'Shop API key',
    uses: ['WebhookEndpoint:auth.config.value'],
    destinations: ['https://shop.example'],
    source: { type: 'stored', value: 'shop-s3cret' },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);

  await page.goto('/webhook-endpoints/create');
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill('shop');
  await page.getByRole('textbox', { name: 'Name' }).fill('Shop');
  await page.getByRole('textbox', { name: 'URL' }).fill('https://other.example/hook');
  await page.getByRole('combobox', { name: 'Authentication' }).click();
  await page.getByRole('option', { name: 'API key' }).click();
  await page.getByRole('textbox', { name: 'Header name' }).fill('X-Api-Key');
  await page.getByRole('radio', { name: 'Use a secret' }).check();
  await page.getByRole('combobox', { name: 'Secret' }).click();
  await page.getByRole('option', { name: /^shop-key/ }).click();

  // The secret may not be sent to this URL: the form says so before anything is sent.
  await expect(
    page.getByText(
      'Secret "shop-key" may be sent only to https://shop.example, not to https://other.example.'
    )
  ).toBeVisible();
  await page.getByRole('textbox', { name: 'URL' }).fill('https://shop.example/hook');
  await expect(page.getByText('Sent only to https://shop.example.')).toBeVisible();
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).not.toHaveAttribute('aria-busy', 'true');
  await create.click();
  await expect(page).toHaveURL(/\/webhook-endpoints\/shop$/);

  const value = page.locator('.detail').filter({ hasText: 'Header value' });
  await expect(value).toContainText('Secret: shop-key');
  await expect(value.getByRole('link', { name: 'shop-key' })).toHaveAttribute(
    'href',
    '/secrets/shop-key'
  );
  const stored = await (
    await tenantRequest(tenant, 'GET', '/issuer/webhook-endpoints/shop')
  ).json();
  expect(stored.auth.config.value).toEqual({ secretRef: 'shop-key' });

  // While the endpoint names it, the secret cannot be deleted; the page says why.
  await value.getByRole('link', { name: 'shop-key' }).click();
  await expect(page.getByRole('heading', { name: 'Secret: shop-key', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: "webhook endpoint 'shop'" })).toHaveAttribute(
    'href',
    '/webhook-endpoints/shop'
  );
  const remove = page.getByRole('button', { name: 'Delete secret' });
  await expect(remove).toHaveAttribute('aria-disabled', 'true');
  await remove.hover();
  await expect(page.locator('.mat-mdc-tooltip')).toHaveText(
    'In use. Change the entries under Used By first.'
  );
  expect((await tenantRequest(tenant, 'GET', '/secrets/shop-key')).status).toBe(200);

  // Without the endpoint, it can.
  expect((await tenantRequest(tenant, 'DELETE', '/issuer/webhook-endpoints/shop')).status).toBe(
    204
  );
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Secret: shop-key', exact: true })).toBeVisible();
  page.once('dialog', (confirm) => void confirm.accept());
  await page.getByRole('button', { name: 'Delete secret' }).click();
  await expect(page).toHaveURL(/\/secrets$/);
  expect((await tenantRequest(tenant, 'GET', '/secrets/shop-key')).status).toBe(404);
});

test('creates a secret for a form in another tab and says to return there', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/webhook-endpoints/create');
  await page.getByRole('combobox', { name: 'Authentication' }).click();
  await page.getByRole('option', { name: 'API key' }).click();
  await page.getByRole('radio', { name: 'Use a secret' }).check();

  // The link opens the create page in a new tab with the field chosen.
  const [created] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('link', { name: 'Create a secret (opens in a new tab)' }).click(),
  ]);
  await created.waitForLoadState();
  await expect(created.getByRole('combobox', { name: 'Fields that may use it' })).toContainText(
    'Webhook endpoint: API key'
  );
  await created.getByRole('textbox', { name: 'ID' }).fill('tab-key');
  await created.getByLabel(/^Value/).fill('tab-s3cret');
  await created.getByRole('textbox', { name: 'Origin 1' }).fill('https://tab.example');
  await created.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(created.getByText('Secret "tab-key" created')).toBeVisible();
  await created.close();

  // Back in the form's tab, the list reloads and offers the new secret.
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('combobox', { name: 'Secret' }).click();
  await expect(page.getByRole('option', { name: /^tab-key/ })).toBeVisible();
  await page.keyboard.press('Escape');
  expect((await tenantRequest(tenant, 'DELETE', '/secrets/tab-key')).status).toBe(204);
});
