import { createHash } from 'node:crypto';
import { expect, test } from './support/test';
import { hasRootCredentials, resolvedE2EConfig } from './support/e2e-config';
import { createKeyChain } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// The publication history on the status list page: every token the list published, with the
// digests of the tokens as served (issue #1766, LCY-3).

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;
let listId: string;

test.beforeEach(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('status-list-pub', 'Status List Publications', [
    'issuance:manage',
    'keys:manage',
    'audit:read',
  ]);
  await createKeyChain(tenant.token, 'statusList', 'Status list signing');
  const response = await tenantRequest(tenant, 'POST', '/status-lists', { capacity: 1000 });
  expect(response.status, await response.clone().text()).toBe(201);
  listId = ((await response.json()) as { id: string }).id;
});

const history = (page: import('@playwright/test').Page) =>
  page.getByRole('region', { name: 'Publication History' });

test('shows each publication with the digest of the token served', async ({ page }) => {
  // The token a relying party fetches right now.
  const served = await fetch(
    `${resolvedE2EConfig.apiBaseUrl}/issuers/${tenant.id}/status-management/status-list/${listId}`
  );
  expect(served.status).toBe(200);
  const digest = createHash('sha256')
    .update(await served.text())
    .digest('hex');

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/status-lists/${listId}`);

  const rows = history(page).getByRole('row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('List created');
  await expect(rows.nth(1)).toContainText(`sha-256:${digest.slice(0, 12)}`);
  await expect(history(page).getByText('1 publication')).toBeVisible();

  // A new signing key chain publishes the list again; the newest publication comes first.
  const keyChainId = await createKeyChain(tenant.token, 'statusList', 'Second signing key');
  const update = await tenantRequest(tenant, 'PATCH', `/status-lists/${listId}`, { keyChainId });
  expect(update.status, await update.clone().text()).toBe(200);
  await history(page).getByRole('button', { name: 'Reload' }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText('Key chain changed');
  await expect(rows.nth(2)).toContainText('List created');
});

test('offers Retry when the history cannot be loaded', async ({ page }) => {
  let fail = true;
  await page.route(`**/api/status-lists/${listId}/publications**`, async (route) => {
    if (fail) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 503, message: 'Event register unavailable' }),
      });
    } else {
      await route.fallback();
    }
  });

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/status-lists/${listId}`);

  await expect(history(page).getByRole('alert')).toContainText('Event register unavailable');
  // The rest of the page stays usable.
  await expect(page.getByRole('combobox', { name: 'Key Chain' })).toBeVisible();

  fail = false;
  await history(page).getByRole('button', { name: 'Retry' }).click();
  await expect(history(page).getByRole('row')).toHaveCount(2);
});

test('says so when no publication is recorded', async ({ page }) => {
  await page.route(`**/api/status-lists/${listId}/publications**`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  );

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/status-lists/${listId}`);

  await expect(history(page).getByText('No publications recorded yet.')).toBeVisible();
});

test('tells a caller without audit:read why the history is not shown', async ({ page }) => {
  const issuer = await createTenant('status-list-pub-noaudit', 'No Audit', [
    'issuance:manage',
    'keys:manage',
  ]);
  await createKeyChain(issuer.token, 'statusList', 'Status list signing');
  const created = await tenantRequest(issuer, 'POST', '/status-lists', { capacity: 1000 });
  expect(created.status, await created.clone().text()).toBe(201);
  const id = ((await created.json()) as { id: string }).id;

  await loginWithClientCredentials(page, issuer.clientId, issuer.clientSecret);
  await page.goto(`/status-lists/${id}`);

  await expect(
    history(page).getByText('Reading the publication history needs the audit:read role.')
  ).toBeVisible();
  await expect(history(page).getByRole('table')).toHaveCount(0);
});
