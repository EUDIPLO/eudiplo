import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// Wallets may start at a chained authorization server without an offer only from listed redirect
// URIs. The upstream issuer is not called when the settings are stored.

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('wallet-initiated', 'Wallet Initiated', ['issuance:manage']);
  const config = await tenantRequest(tenant, 'POST', '/issuer/config', {
    display: [{ name: 'Wallet Initiated', locale: 'en-US' }],
    authorizationServers: [
      {
        type: 'chained',
        id: 'upstream-login',
        label: 'Chained AS',
        upstream: { issuer: 'https://auth.example.com/realms/test', clientId: 'test-client' },
      },
    ],
  });
  expect(config.ok, await config.clone().text()).toBe(true);
});

test('lists the wallets that may start without an offer', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/issuance-config/edit');
  await page.getByRole('tab', { name: 'Wallet access' }).click();
  await page.getByRole('button', { name: /^Chained AS/ }).click();
  const server = page.getByRole('region', { name: /^Chained AS/ });
  const uris = server.getByRole('textbox', { name: 'Redirect URIs for requests without an offer' });
  const warning = server.getByText("who passes this server's login");
  await expect(warning).toBeHidden();

  await uris.fill('/callback');
  await uris.blur();
  await expect(server.getByText('Not valid: /callback')).toBeVisible();
  await uris.fill('https://wallet.example/callback');
  await expect(warning).toBeVisible();

  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Configuration saved successfully')).toBeVisible();
  const stored = await (await tenantRequest(tenant, 'GET', '/issuer/config')).json();
  expect(stored.authorizationServers[0].walletInitiatedRedirectUris).toEqual([
    'https://wallet.example/callback',
  ]);

  await page.goto('/issuance-config');
  await page.getByRole('tab', { name: /Authorize User/ }).click();
  await expect(page.getByText('Accepts requests without an offer')).toContainText(
    'https://wallet.example/callback'
  );
});
