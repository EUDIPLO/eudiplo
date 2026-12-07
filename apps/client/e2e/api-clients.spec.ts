import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { holdRequests } from './support/routes';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// API clients: deleting one from its row of the API Clients page, and limiting the configurations
// one may use. Each test runs in a tenant of
// its own whose admin client signs in and manages the tenant's other clients.

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;
/** Two clients of the tenant; client IDs are unique across tenants, so they carry the tenant's. */
let shop: string;
let warehouse: string;

test.beforeEach(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('api-clients', 'API Clients', ['clients:manage', 'issuance:offer']);
  shop = `${tenant.id}-shop`;
  warehouse = `${tenant.id}-warehouse`;
  for (const clientId of [shop, warehouse]) {
    const response = await tenantRequest(tenant, 'POST', '/client', {
      clientId,
      description: 'A service of the tenant',
      roles: ['issuance:offer'],
    });
    expect(response.status, `create ${clientId}`).toBe(201);
  }
});

async function clientIds(): Promise<string[]> {
  const response = await tenantRequest(tenant, 'GET', '/client');
  expect(response.status).toBe(200);
  return ((await response.json()) as { clientId: string }[]).map(({ clientId }) => clientId);
}

test('deletes an API client from its row and keeps the table while it runs', async ({ page }) => {
  const { sent, release } = await holdRequests(page, 'DELETE', `/api/client/${shop}`);
  const deletes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE') deletes.push(new URL(request.url()).pathname);
  });
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/clients');
  const row = (clientId: string) =>
    page.getByRole('row').filter({ has: page.getByRole('link', { name: clientId, exact: true }) });
  const deleteButton = (clientId: string) =>
    row(clientId).getByRole('button', { name: 'Delete Client', exact: true });
  // appConfigManaged holds clicks back until its ownership lookup has answered.
  await expect(deleteButton(shop)).not.toHaveAttribute('aria-busy', 'true');

  // Dismissing the confirmation keeps the client: no DELETE leaves the page.
  const dismissed = new Promise<void>((resolve) =>
    page.once('dialog', (dialog) => void dialog.dismiss().then(resolve))
  );
  await deleteButton(shop).click();
  await dismissed;
  await expect(row(shop)).toBeVisible();

  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain(`"${shop}"`);
    void dialog.accept();
  });
  await deleteButton(shop).click();
  await sent;

  // While the delete runs, the table stays and the other rows' Delete waits.
  await expect(page.getByRole('progressbar', { name: 'Loading clients' })).toHaveCount(0);
  const other = deleteButton(warehouse);
  await expect(other).toHaveAttribute('aria-disabled', 'true');
  await expect(other).toHaveAccessibleDescription('Wait until the other delete has finished');

  release();
  await expect(page.getByText('Client deleted successfully')).toBeVisible();
  await expect(row(shop)).toHaveCount(0);
  // The focused Delete left with its row: focus moves to the row now in its place.
  await expect(page.getByRole('link', { name: warehouse, exact: true })).toBeFocused();
  await expect(other).not.toHaveAttribute('aria-disabled', 'true');
  expect(deletes).toEqual([`/api/client/${shop}`]);
  expect(await clientIds()).not.toContain(shop);
  expect(await clientIds()).toContain(warehouse);
});

test('limits a client to no credential configs, warns about it and shows it', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/clients/${shop}/edit`);
  const access = page.getByRole('radiogroup', { name: 'Allowed Credential Configs' });
  await expect(access.getByRole('radio', { name: 'All credential configs' })).toBeChecked();

  await access.getByRole('radio', { name: 'Only selected credential configs' }).check();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'None selected: the client may use no credential configs' })
  ).toBeVisible();
  // appConfigManaged holds clicks back until its ownership lookup has answered.
  const update = page.getByRole('button', { name: 'Update Client' });
  await expect(update).not.toHaveAttribute('aria-busy', 'true');
  await update.click();
  await expect(page.getByText('Client updated successfully')).toBeVisible();

  const stored = await tenantRequest(tenant, 'GET', `/client/${shop}`);
  const body = (await stored.json()) as {
    allowedIssuanceConfigs?: string[] | null;
    allowedPresentationConfigs?: string[] | null;
  };
  expect(body.allowedIssuanceConfigs).toEqual([]);
  expect(body.allowedPresentationConfigs ?? null).toBeNull();

  await page.goto(`/clients/${shop}`);
  await expect(
    page
      .getByRole('paragraph')
      .filter({ hasText: 'None: the client may use no credential configs' })
  ).toBeVisible();
  await expect(page.getByText('All of them, including those created later')).toBeVisible();
});

test('creates a client limited to no credential configs and shows None', async ({ page }) => {
  const clientId = `${tenant.id}-none`;
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/clients/create');
  await page.getByRole('textbox', { name: 'Client ID' }).fill(clientId);
  await page.getByRole('combobox', { name: 'Roles' }).click();
  await page.getByRole('option', { name: 'issuance:offer', exact: true }).click();
  await page.keyboard.press('Escape');
  const access = page.getByRole('radiogroup', { name: 'Allowed Credential Configs' });
  await access.getByRole('radio', { name: 'Only selected credential configs' }).check();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'None selected: the client may use no credential configs' })
  ).toBeVisible();

  const create = page.getByRole('button', { name: 'Create Client' });
  await expect(create).not.toHaveAttribute('aria-busy', 'true');
  await create.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('link', { name: clientId, exact: true }).click();

  await expect(page.getByRole('heading', { level: 1, name: clientId })).toBeVisible();
  await expect(
    page
      .getByRole('paragraph')
      .filter({ hasText: 'None: the client may use no credential configs' })
  ).toBeVisible();
  await expect(page.getByText('All of them, including those created later')).toBeVisible();
  const stored = await tenantRequest(tenant, 'GET', `/client/${clientId}`);
  expect(
    ((await stored.json()) as { allowedIssuanceConfigs?: unknown }).allowedIssuanceConfigs
  ).toEqual([]);
});

test('creates a client whose secret is a secret of the tenant and offers no Rotate for it', async ({
  page,
}) => {
  // A tenant of its own, whose admin may also manage secrets.
  const own = await createTenant('client-secret-ref', 'Client Secret Ref', [
    'clients:manage',
    'issuance:offer',
    'secrets:manage',
  ]);
  const created = await tenantRequest(own, 'POST', '/secrets', {
    id: 'billing-key',
    uses: ['Client:secret'],
    allowAnyDestination: true,
    source: { type: 'stored', value: 'billing-s3cret-value' },
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const clientId = `${own.id}-billing`;

  await loginWithClientCredentials(page, own.clientId, own.clientSecret);
  await page.goto('/clients/create');
  await page.getByRole('textbox', { name: 'Client ID' }).fill(clientId);
  await page.getByRole('combobox', { name: 'Roles' }).click();
  await page.getByRole('option', { name: 'issuance:offer', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('radio', { name: 'Generate a secret' })).toBeChecked();
  await page.getByRole('radio', { name: 'Use a secret of the tenant' }).check();
  await page.getByRole('combobox', { name: 'Secret' }).click();
  await page.getByRole('option', { name: /^billing-key/ }).click();

  const create = page.getByRole('button', { name: 'Create Client' });
  await expect(create).not.toHaveAttribute('aria-busy', 'true');
  await create.click();
  // Nothing was generated, so no dialog shows a secret.
  await expect(page).toHaveURL(/\/clients$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const row = page.getByRole('row').filter({ hasText: clientId });
  await expect(row.getByRole('button', { name: /^Rotate Secret: / })).toHaveAttribute(
    'aria-disabled',
    'true'
  );

  await row.getByRole('link', { name: clientId, exact: true }).click();
  await expect(page.getByText('Secret: secret of the tenant')).toBeVisible();
  await expect(page.getByRole('link', { name: 'billing-key', exact: true })).toHaveAttribute(
    'href',
    '/secrets/billing-key'
  );
  const stored = await tenantRequest(own, 'GET', `/client/${clientId}`);
  expect(((await stored.json()) as { secret?: unknown }).secret).toEqual({
    secretRef: 'billing-key',
  });
});
