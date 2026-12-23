import { expect, test } from './support/test';
import { type ClaimsAnswer, startClaimsProvider } from './support/claims-provider';
import { useTenantClient } from './support/clients';
import { hasAuthCredentials, hasRootCredentials, resolvedE2EConfig } from './support/e2e-config';
import { createKeyChain } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { searchSessions } from './support/sessions';
import { createTenant, tenantRequest } from './support/tenants';
import { acceptCredentialOffer } from './support/wallet';

test('session management list is reachable when authenticated', async ({ page }) => {
  test.skip(
    !hasAuthCredentials,
    'Set E2E_TENANT_CLIENT_ID and E2E_TENANT_CLIENT_SECRET for tenant flow tests.'
  );

  await page.goto('/session-management');
  await expect(page).not.toHaveURL(/\/login$/);
  await expect(page).toHaveURL(/\/session-management(\/.*)?$/);
});

test('opens a session from its row, selects rows without opening them, and goes back', async ({
  page,
  request,
}) => {
  test.skip(
    !hasAuthCredentials,
    'Set E2E_TENANT_CLIENT_ID and E2E_TENANT_CLIENT_SECRET for tenant flow tests.'
  );
  const token = await request.post(`${resolvedE2EConfig.apiBaseUrl}/api/oauth2/token`, {
    form: {
      grant_type: 'client_credentials',
      client_id: resolvedE2EConfig.clientId!,
      client_secret: resolvedE2EConfig.clientSecret!,
    },
  });
  expect(token.ok(), 'tenant client token').toBe(true);
  const { access_token } = (await token.json()) as { access_token: string };
  const offer = await request.post(`${resolvedE2EConfig.apiBaseUrl}/api/verifier/offer`, {
    headers: { Authorization: `Bearer ${access_token}` },
    data: { response_type: 'uri', requestId: 'pid' },
  });
  expect(offer.ok(), `create a presentation request: ${await offer.text()}`).toBe(true);
  const { session } = (await offer.json()) as { session: string };

  await page.goto('/session-management');
  await searchSessions(page, session);
  const row = page.locator('tr.session-row', { hasText: session });
  await expect(row).toHaveCount(1);

  // The checkbox sits above the link that covers the row.
  await row.getByRole('checkbox').click();
  await expect(page.getByText('1 selected')).toBeVisible();
  await expect(page).toHaveURL(/\/session-management(\?.*)?$/);

  // The session link covers its row, so a click on another cell opens the session too.
  await expect(row.getByRole('link', { name: `Session ${session}` })).toBeVisible();
  // force: Playwright refuses a click whose target the link covers; the click lands on the link.
  await row.locator('.type-label').click({ force: true });
  await expect(page).toHaveURL(new RegExp(`/session-management/${session}$`));
  await expect(page.getByRole('heading', { name: 'Verification Session', level: 1 })).toBeVisible();

  await page.getByRole('link', { name: 'Back to Sessions' }).click();
  await expect(page).toHaveURL(/\/session-management$/);
  await expect(page.getByRole('heading', { name: 'Sessions', level: 1 })).toBeVisible();
});

test.describe('refused credential request', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('is shown with reason and time until the credential is issued', async ({ page }) => {
    test.skip(
      !hasRootCredentials,
      'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
    );
    test.skip(!resolvedE2EConfig.useBuild, 'The claims provider needs E2E_USE_BUILD=true.');
    const tenant = await createTenant('refused-request', 'Refused Request', [
      'issuance:manage',
      'issuance:offer',
      'keys:manage',
    ]);
    const issuer = await tenantRequest(tenant, 'POST', '/issuer/config', {
      display: [{ name: 'Membership issuer', locale: 'en' }],
    });
    expect(issuer.ok, await issuer.clone().text()).toBe(true);
    const signing = await createKeyChain(tenant.token, 'attestation', 'Membership signing');
    const config = await tenantRequest(tenant, 'POST', '/issuer/credentials', {
      id: 'membership',
      vct: 'urn:example:membership',
      keyChainId: signing,
      keyBinding: true,
      config: { format: 'dc+sd-jwt', display: [] },
      fields: [{ path: ['town'], type: 'string' }],
    });
    expect(config.status, await config.clone().text()).toBe(201);

    // The claims webhook fails at first, so the wallet's first credential request is refused.
    let answer: ClaimsAnswer = { status: 500 };
    const provider = await startClaimsProvider(() => answer);
    try {
      const offer = await tenantRequest(tenant, 'POST', '/issuer/offer', {
        response_type: 'uri',
        credentialConfigurationIds: ['membership'],
        flow: 'pre_authorized_code',
        credentialClaims: {
          membership: {
            type: 'webhook',
            webhook: { url: provider.url, auth: { type: 'none' } },
          },
        },
      });
      expect(offer.ok, `create an issuance offer: ${await offer.clone().text()}`).toBe(true);
      const { uri, session } = (await offer.json()) as { uri: string; session: string };
      await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);

      const status = page.locator('.hero .status-badge');
      const refused = page.getByText('Refused credential request:');
      let refusals = 0;
      await acceptCredentialOffer(uri, async () => {
        refusals += 1;
        const stored = await tenantRequest(tenant, 'GET', `/session/${session}`);
        const { lastIssuanceError } = (await stored.json()) as {
          lastIssuanceError: { error: string; message: string; occurredAt: string };
        };
        expect(lastIssuanceError.message).toContain('HTTP 500');

        await page.goto(`/session-management/${session}`);
        await expect(
          page.getByRole('heading', { name: 'The last credential request was refused' })
        ).toBeVisible();
        await expect(refused.locator('..')).toContainText(
          `membership: ${lastIssuanceError.message}`
        );
        const time = await page.evaluate(
          (occurredAt) => new Date(occurredAt).toLocaleString(),
          lastIssuanceError.occurredAt
        );
        const code = page.locator('.result-code');
        await expect(code).toContainText(`Error code: ${lastIssuanceError.error}`);
        await expect(code).toContainText(time);
        await expect(status).toHaveText('Active');

        answer = { status: 200, body: { membership: { town: 'Berlin' } } };
      });
      expect(refusals).toBe(1);

      // The open page picks up the issued credential and drops the refusal.
      await expect(status).toHaveText('Completed', { timeout: 15_000 });
      await expect(refused).toHaveCount(0);
    } finally {
      await provider.close();
    }
  });
});

test.describe('verifier config reader', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  // presentation:manage includes presentation:request, which reads sessions; presentation:read
  // reads the configuration only.
  const { clientId, clientSecret } = useTenantClient(
    'session-settings',
    ['presentation:read'],
    'E2E verifier config reader without session roles'
  );

  test('opens Session Settings read-only', async ({ page }) => {
    await loginWithClientCredentials(page, clientId, clientSecret);

    const config = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/session-config') && response.request().method() === 'GET'
    );
    await page.locator('mat-sidenav').getByText('Session Settings', { exact: true }).click();
    await expect(page).toHaveURL(/\/session-management\/config$/);
    expect((await config).ok(), 'GET /api/session-config').toBe(true);
    await expect(page.getByRole('heading', { name: 'Session Settings', level: 1 })).toBeVisible();
    const save = page.getByRole('button', { name: 'Save Configuration' });
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await expect(save).toHaveAccessibleDescription(
      /Needs the issuance:manage or presentation:manage role/
    );
  });

  test('is turned away from the session list', async ({ page }) => {
    await loginWithClientCredentials(page, clientId, clientSecret);
    const nav = page.locator('mat-sidenav');
    await expect(nav.getByText('Session Settings', { exact: true })).toBeVisible();
    await expect(nav.getByText('All Sessions')).toHaveCount(0);

    await page.goto('/session-management');
    // The guard's snackbar closes after a few seconds, so check it first.
    await expect(
      page.getByText(
        'Access denied to /session-management: it needs the issuance:offer, presentation:request or sessions:read role.'
      )
    ).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});
