import { createHash } from 'node:crypto';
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
  // The reason stands under the field, without the reference the user never typed; the
  // snackbar only points there.
  await expect(
    page.getByText('Failed to create secret. Check the highlighted fields.')
  ).toBeVisible();
  const variable = page.getByRole('textbox', { name: 'Environment variable' });
  await expect(variable).toBeFocused();
  await expect(variable).toHaveAttribute('aria-invalid', 'true');
  const reason = page.locator('mat-form-field', { has: variable }).locator('mat-error');
  await expect(reason).toHaveText(
    /^It is no reference of tenant '[^']+' itself; name a variable starting with EUDIPLO_/
  );
  await expect(page.getByText('${env:CRM_API_KEY}')).toHaveCount(0);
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

test('says why a secret in use cannot be deleted from the list, and opens what uses it', async ({
  page,
}) => {
  const own = await createTenant('secrets-in-use', 'Secrets In Use', [
    'secrets:manage',
    'issuance:manage',
  ]);
  const created = await tenantRequest(own, 'POST', '/secrets', {
    id: 'hook-key',
    uses: ['WebhookEndpoint:auth.config.value'],
    destinations: ['https://hook.example'],
    source: { type: 'stored', value: 'hook-s3cret' },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const endpoint = await tenantRequest(own, 'POST', '/issuer/webhook-endpoints', {
    id: 'orders',
    name: 'Orders',
    url: 'https://hook.example/orders',
    auth: {
      type: 'apiKey',
      config: { headerName: 'X-Api-Key', value: { secretRef: 'hook-key' } },
    },
  });
  expect(endpoint.status, await endpoint.clone().text()).toBe(201);
  await loginWithClientCredentials(page, own.clientId, own.clientSecret);

  await page.goto('/secrets');
  let asked = false;
  page.on('dialog', (dialog) => {
    asked = true;
    void dialog.dismiss();
  });
  const remove = page.getByRole('button', { name: 'Delete secret hook-key' });
  await expect(remove).not.toHaveAttribute('aria-busy', 'true');
  await remove.click();
  await expect(
    page.getByText(
      `Secret "hook-key" is used by webhook endpoint 'orders'. Change these first, then delete the secret.`
    )
  ).toBeVisible();
  expect(asked).toBe(false);
  expect((await tenantRequest(own, 'GET', '/secrets/hook-key')).status).toBe(200);

  // The secret's page links to the endpoint that names it.
  await page.getByRole('link', { name: 'hook-key', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Secret: hook-key', exact: true })).toBeVisible();
  await page.getByRole('link', { name: "webhook endpoint 'orders'" }).click();
  await expect(page).toHaveURL(/\/webhook-endpoints\/orders$/);
  await expect(page.getByRole('heading', { name: 'Orders', level: 1 })).toBeVisible();
});

/** A bundle with one Secret document that the import makes file-managed. */
function managedSecretBundle(tenantId: string, spec: Record<string, unknown>) {
  const document = {
    $schema: 'https://eudiplo.dev/schemas/v1/SecretConfigFile.schema.json',
    metadata: { generation: 1, ownership: 'file-managed' },
    spec,
  };
  return {
    manifest: {
      format: 'eudiplo.config-bundle',
      formatVersion: 2,
      sourceVersion: 'e2e',
      exportedAt: new Date(0).toISOString(),
      tenant: tenantId,
      resources: [
        {
          kind: 'Secret',
          id: spec['id'],
          $schema: document.$schema,
          path: `secrets/${String(spec['id'])}.json`,
          sha256: createHash('sha256').update(JSON.stringify(document)).digest('hex'),
          ownership: 'file-managed',
          generation: 1,
        },
      ],
      assets: [],
      requirements: [],
      warnings: [],
    },
    documents: [document],
    assets: [],
  };
}

test('locks a file-managed secret on the list, its page and the edit form', async ({ page }) => {
  const own = await createTenant('secrets-managed', 'Managed Secrets', [
    'tenant:admin',
    'secrets:manage',
  ]);
  const bundle = managedSecretBundle(own.id, {
    id: 'bundled-key',
    description: 'From a bundle',
    // A client secret is listed alone, so the second field is another API key.
    uses: ['WebhookEndpoint:auth.config.value', 'AttributeProvider:auth.config.value'],
    destinations: ['https://crm.example'],
    allowAnyDestination: false,
    source: { type: 'stored', value: 'bundled-s3cret' },
  });
  const plan = await tenantRequest(own, 'POST', '/config-bundles/plan?mode=upsert', bundle);
  expect(plan.status, await plan.clone().text()).toBe(201);
  const { planFingerprint } = await plan.json();
  const imported = await tenantRequest(
    own,
    'POST',
    `/config-bundles/import?mode=upsert&planFingerprint=${planFingerprint}`,
    bundle
  );
  expect(imported.status, await imported.clone().text()).toBe(201);
  await loginWithClientCredentials(page, own.clientId, own.clientSecret);

  // The list: Edit and Delete are locked and say why; Delete asks nothing.
  await page.goto('/secrets');
  await expect(page.getByText('Attribute provider: API key', { exact: true })).toBeVisible();
  for (const name of ['Edit secret bundled-key', 'Delete secret bundled-key']) {
    const action = page.getByRole(name.startsWith('Edit') ? 'link' : 'button', { name });
    await expect(action).not.toHaveAttribute('aria-busy', 'true');
    await expect(action).toHaveAttribute('aria-disabled', 'true');
    await expect(action).toHaveAttribute('aria-description', /^Managed by .+, read-only$/);
  }
  let asked = false;
  page.on('dialog', (dialog) => {
    asked = true;
    void dialog.dismiss();
  });
  // A locked action looks disabled but stays focusable; force the click to show it does nothing.
  await page.getByRole('button', { name: 'Delete secret bundled-key' }).click({ force: true });
  const editPage = page.waitForURL(/\/edit$/, { timeout: 2000 });
  await page.getByRole('link', { name: 'Edit secret bundled-key' }).click({ force: true });
  await expect(editPage).rejects.toThrow();
  await expect(page.getByRole('heading', { name: 'Edit Secret' })).toHaveCount(0);
  expect(asked).toBe(false);

  // Its page: the notice tells how the value changes, Edit and Delete are locked.
  await page.getByRole('link', { name: 'bundled-key', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Secret: bundled-key', exact: true })
  ).toBeVisible();
  await expect(page.getByText('Managed by a configuration bundle')).toBeVisible();
  await expect(
    page.getByText('To change a stored value, set the environment variable the file names')
  ).toBeVisible();
  await expect(page.getByText('Stored encrypted. It is never shown.')).toBeVisible();
  await expect(page.getByText('edit the secret and enter a new value')).toHaveCount(0);
  // Both fields can name a secret, so neither is marked. The mark for a field that cannot is
  // covered by the secret page's unit spec: every field the backend accepts can name one now.
  await expect(page.getByText('Webhook endpoint: API key', { exact: true })).toBeVisible();
  await expect(page.getByText('Attribute provider: API key', { exact: true })).toBeVisible();
  await expect(page.getByText('Cannot name a secret yet', { exact: true })).toHaveCount(0);
  const remove = page.getByRole('button', { name: 'Delete secret' });
  await expect(remove).not.toHaveAttribute('aria-busy', 'true');
  await expect(remove).toHaveAttribute('aria-disabled', 'true');
  await remove.hover();
  await expect(page.locator('.mat-mdc-tooltip')).toHaveText(/^Managed by .+, read-only$/);
  await expect(page.getByRole('button', { name: 'Download configuration' })).toBeVisible();

  // The edit form, opened directly: Update is locked and sends nothing.
  await page.goto('/secrets/bundled-key/edit');
  await expect(page.getByRole('heading', { name: 'Edit Secret' })).toBeVisible();
  await expect(page.getByText('Managed by a configuration bundle')).toBeVisible();
  const update = page.getByRole('button', { name: 'Update', exact: true });
  await expect(update).not.toHaveAttribute('aria-busy', 'true');
  await expect(update).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('textbox', { name: 'Description' }).fill('Changed');
  const put = page.waitForRequest(
    (request) => request.method() === 'PUT' && request.url().endsWith('/secrets/bundled-key'),
    { timeout: 2000 }
  );
  await update.click({ force: true });
  await expect(put).rejects.toThrow();
  await expect(page).toHaveURL(/\/secrets\/bundled-key\/edit$/);
  await expect(page.getByRole('heading', { name: 'Edit Secret' })).toBeVisible();
});
