import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// Saving the issuer settings keeps what the page has no field for: without its session binding, no
// token of an external authorization server finds its offer.

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;

const display = [
  {
    name: 'External Login',
    locale: 'en-US',
    logo: { uri: 'https://issuer.example.com/logo.png', alt_text: 'Logo' },
  },
];
const external = {
  type: 'external',
  id: 'corporate-idp',
  issuer: 'https://auth.example.com/realms/corp',
  label: 'Corporate login',
  enabled: false,
  sessionBinding: { method: 'access_token_claim', claim: 'issuer_state' },
};

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('external-server', 'External Server', ['issuance:manage']);
  const config = await tenantRequest(tenant, 'POST', '/issuer/config', {
    display,
    authorizationServers: [{ type: 'built-in', id: 'issuer-built-in' }, external],
  });
  expect(config.ok, await config.clone().text()).toBe(true);
});

test('keeps an external server disabled and bound until it is enabled', async ({ page }) => {
  const save = async () => {
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Configuration saved successfully')).toBeVisible();
    return (await tenantRequest(tenant, 'GET', '/issuer/config')).json();
  };
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/issuance-config/edit');
  await expect(page.getByRole('textbox', { name: 'Logo alternative text' })).toHaveValue('Logo');
  await page.getByRole('textbox', { name: 'Name' }).first().fill('Renamed');
  const renamed = await save();
  expect(renamed.display).toEqual([{ ...display[0], name: 'Renamed' }]);
  expect(renamed.authorizationServers[1]).toEqual(external);

  await page.goto('/issuance-config/edit');
  await page.getByRole('tab', { name: 'Wallet access' }).click();
  await page.getByRole('button', { name: /^Corporate login/ }).click();
  const enabled = page
    .getByRole('region', { name: /^Corporate login/ })
    .getByRole('switch', { name: 'Enabled' });
  await expect(enabled).not.toBeChecked();
  await enabled.click();
  expect((await save()).authorizationServers[1]).toEqual({ ...external, enabled: true });
});
