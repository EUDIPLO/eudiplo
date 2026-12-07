import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// A chained authorization server of the issuer settings names a secret of the tenant as its
// upstream client secret. The issuer is not called when the settings are stored, so an address
// that does not answer is enough.

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('upstream-secret', 'Upstream Secret', [
    'issuance:manage',
    'secrets:manage',
  ]);
  const secret = await tenantRequest(tenant, 'POST', '/secrets', {
    id: 'idp-secret',
    description: 'Client secret at the IdP',
    uses: ['IssuanceConfig:authorizationServers.*.upstream.clientSecret'],
    destinations: ['https://auth.example.com'],
    source: { type: 'stored', value: 'idp-s3cret' },
  });
  expect(secret.status, await secret.clone().text()).toBe(201);
  const config = await tenantRequest(tenant, 'POST', '/issuer/config', {
    display: [{ name: 'Upstream Secret', locale: 'en-US' }],
    authorizationServers: [
      {
        type: 'chained',
        id: 'upstream-login',
        label: 'Chained AS',
        upstream: {
          issuer: 'https://auth.example.com/realms/test',
          clientId: 'test-client',
          clientSecret: 'stored-s3cret',
        },
      },
    ],
  });
  expect(config.ok, await config.clone().text()).toBe(true);
});

test('names a secret as the upstream client secret of a chained server', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/issuance-config/edit');
  await page.getByRole('tab', { name: 'Wallet access' }).click();
  await page.getByRole('button', { name: /^Chained AS/ }).click();
  const server = page.getByRole('region', { name: /^Chained AS/ });

  // The stored value shows as kept; the server switches to the secret.
  await expect(
    server.getByText('The stored secret is kept unless you enter a new one.')
  ).toBeVisible();
  await server.getByRole('radio', { name: 'Use a secret' }).check();
  await expect(
    server.getByText('also the origin of its token endpoint when that differs')
  ).toBeVisible();
  await server.getByRole('combobox', { name: 'Secret' }).click();
  await page.getByRole('option', { name: /^idp-secret/ }).click();

  // An issuer the secret does not list is refused before anything is sent.
  const issuer = server.getByRole('textbox', { name: 'Upstream Issuer URL' });
  await issuer.fill('https://other.example.com/realms/test');
  await expect(
    server.getByText(
      'Secret "idp-secret" may be sent only to https://auth.example.com, not to https://other.example.com.'
    )
  ).toBeVisible();
  await issuer.fill('https://auth.example.com/realms/test');
  await expect(server.getByText('Sent only to https://auth.example.com.')).toBeVisible();

  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Configuration saved successfully')).toBeVisible();
  const stored = await (await tenantRequest(tenant, 'GET', '/issuer/config')).json();
  expect(stored.authorizationServers[0].upstream.clientSecret).toEqual({
    secretRef: 'idp-secret',
  });

  // The settings page names the secret, and the secret names the server.
  await page.goto('/issuance-config');
  await page.getByRole('tab', { name: /Authorize User/ }).click();
  const ref = page.locator('.client-secret-ref');
  await expect(ref).toContainText('Client secret: idp-secret');
  await expect(ref.getByRole('link', { name: 'idp-secret' })).toHaveAttribute(
    'href',
    '/secrets/idp-secret'
  );
  await ref.getByRole('link', { name: 'idp-secret' }).click();
  await expect(
    page.getByRole('heading', { name: 'Secret: idp-secret', exact: true })
  ).toBeVisible();
  await expect(page.locator('ul.used-by')).toContainText("authorization server 'upstream-login'");
});
