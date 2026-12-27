import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// The issuer settings set the session binding of an external authorization server and keep it on
// other changes: without it, no token of the server finds its offer.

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

test('binds a new external server and warns while it has no binding claim', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/issuance-config/edit');
  await page.getByRole('tab', { name: 'Wallet access' }).click();
  await page.getByRole('button', { name: 'Add authorization server' }).click();
  await page.getByRole('combobox', { name: 'Type' }).last().click();
  await page.getByRole('option', { name: 'External' }).click();
  const server = page.getByRole('region', { name: /^External Authorization Server 3/ });
  await server.getByRole('textbox', { name: 'ID' }).fill('partner-idp');
  const claim = server.getByRole('textbox', { name: 'Session binding claim' });
  const warning = server.getByText('EUDIPLO refuses every access token of this server');
  await expect(claim).toHaveValue('issuer_state');
  await expect(warning).toBeHidden();

  await claim.fill('');
  await expect(warning).toBeVisible();
  const review = page.getByText('No session binding claim: every access token');
  await page.getByRole('tab', { name: 'Review' }).click();
  await expect(review).toHaveCount(1);
  await page.getByRole('tab', { name: 'Wallet access' }).click();
  await claim.fill('offer_reference');
  await expect(warning).toBeHidden();
  await page.getByRole('tab', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'Review issuer settings' })).toBeVisible();
  await expect(review).toHaveCount(0);
  await page.getByRole('tab', { name: 'Wallet access' }).click();

  // The URL names the panel, so it comes last.
  await server
    .getByRole('textbox', { name: 'External Authorization Server URL' })
    .fill('https://partner.example.com');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Configuration saved successfully')).toBeVisible();
  const stored = await (await tenantRequest(tenant, 'GET', '/issuer/config')).json();
  expect(stored.authorizationServers[2]).toMatchObject({
    id: 'partner-idp',
    sessionBinding: { method: 'access_token_claim', claim: 'offer_reference' },
  });
});
