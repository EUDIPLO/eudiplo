import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { createKeyChain } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest } from './support/tenants';
import { acceptCredentialOffer } from './support/wallet';

// Stop refresh grant on the session page: the built-in authorization server of a new tenant
// seals the claims into the refresh token (`refreshTokenClaims: "token"`), so the session the
// headless wallet redeemed belongs to a refresh grant. Stopping it asks first, keeps the
// credential's status and leaves no button to stop it again.

test.use({ storageState: { cookies: [], origins: [] } });

test('stops the refresh grant of an issuance session after its confirmation', async ({ page }) => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  const tenant = await createTenant('stop-refresh-grant', 'Stop Refresh Grant', [
    'issuance:manage',
    'issuance:offer',
    'keys:manage',
  ]);
  const issuer = await tenantRequest(tenant, 'POST', '/issuer/config', {
    display: [{ name: 'Membership issuer', locale: 'en' }],
    authorizationServers: [
      { id: 'issuer-built-in', type: 'built-in', token: { refreshTokenClaims: 'token' } },
    ],
  });
  expect(issuer.ok, await issuer.clone().text()).toBe(true);
  const signing = await createKeyChain(tenant.token, 'attestation', 'Membership signing');
  const statusKeys = await createKeyChain(tenant.token, 'statusList', 'Membership status');
  const config = await tenantRequest(tenant, 'POST', '/issuer/credentials', {
    id: 'membership',
    vct: 'urn:example:membership',
    keyChainId: signing,
    keyBinding: true,
    statusManagement: true,
    config: { format: 'dc+sd-jwt', display: [] },
    fields: [{ path: ['name'], type: 'string', defaultValue: 'Ada' }],
  });
  expect(config.status, await config.clone().text()).toBe(201);
  const list = await tenantRequest(tenant, 'POST', '/status-lists', {
    capacity: 1000,
    credentialConfigurationId: 'membership',
    keyChainId: statusKeys,
  });
  expect(list.status, await list.clone().text()).toBe(201);
  const offer = await tenantRequest(tenant, 'POST', '/issuer/offer', {
    response_type: 'uri',
    credentialConfigurationIds: ['membership'],
    flow: 'pre_authorized_code',
  });
  expect(offer.ok, `create an issuance offer: ${await offer.clone().text()}`).toBe(true);
  const { uri, session } = (await offer.json()) as { uri: string; session: string };
  await acceptCredentialOffer(uri);

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/session-management/${session}`);
  const grantRow = page.locator('.info-item').filter({
    has: page.getByRole('term').filter({ hasText: /^Refresh grant$/ }),
  });
  await expect(grantRow).toBeVisible();
  await expect(grantRow).not.toContainText('revoke-refresh');
  const card = page.locator('app-credential-status-card');
  await expect(card).toContainText('1 valid');
  const stop = grantRow.getByRole('button', { name: 'Stop refresh grant' });

  const stopRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/revoke-refresh')) stopRequests.push(request.method());
  });
  let question = '';

  // Declined: nothing is sent.
  page.once('dialog', (dialog) => {
    question = dialog.message();
    void dialog.dismiss();
  });
  await stop.click();
  expect(question).toContain('This cannot be undone');
  expect(question).toContain('Credentials already issued keep their status');
  await expect(stop).toBeVisible();
  expect(stopRequests).toEqual([]);

  page.once('dialog', (dialog) => void dialog.accept());
  await stop.click();

  await expect(page.getByText('Refresh grant stopped')).toBeVisible();
  await expect(stop).toHaveCount(0);
  await expect(grantRow).toContainText("Stopped: the wallet's refresh token is refused");
  await expect(card).toContainText('1 valid');
  expect(stopRequests).toEqual(['POST']);
});
