import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { hasRootCredentials, resolvedE2EConfig } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest } from './support/tenants';

// With issuance:manage, GET /api/issuer/config stores the default issuer settings of a tenant
// that has none, and the tenant then serves issuer metadata. Signing in must not do that, so the
// dashboard reads the issuer settings only of a tenant that has them.

test.use({ storageState: { cookies: [], origins: [] } });

test.beforeAll(() => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
});

/** The paths of the issuer settings requests the page sends from now on. */
function issuerSettingsReads(page: Page): string[] {
  const reads: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path === '/api/issuer/config') reads.push(path);
  });
  return reads;
}

/** Status of the tenant's issuer metadata: 404 until the tenant has issuer settings. */
async function issuerMetadataStatus(tenantId: string): Promise<number> {
  const response = await fetch(
    `${resolvedE2EConfig.apiBaseUrl}/.well-known/openid-credential-issuer/issuers/${tenantId}`
  );
  return response.status;
}

for (const role of ['issuance:manage', 'tenant:admin']) {
  test(`the dashboard of ${role} reads issuer settings only once they exist`, async ({ page }) => {
    const tenant = await createTenant('dashboard-issuer', 'Dashboard Issuer', [role]);
    const reads = issuerSettingsReads(page);

    await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
    await expect(page.locator('.updated-at')).toBeVisible();

    expect(reads).toEqual([]);
    expect(await issuerMetadataStatus(tenant.id)).toBe(404);
    // The backend's 404 means no settings, not settings that could not be loaded.
    await expect(page.getByText(/Could not load issuer settings/)).toHaveCount(0);

    // The read of a page that sets up issuance stores the defaults, as Issuer Settings does.
    expect((await tenantRequest(tenant, 'GET', '/issuer/config')).ok).toBe(true);
    expect(await issuerMetadataStatus(tenant.id)).toBe(200);

    reads.length = 0;
    await page.goto('/dashboard');
    await expect(page.locator('.updated-at')).toBeVisible();
    expect(reads).toContain('/api/issuer/config');
  });
}

test('an offer user reads whom to ask on a tenant without issuer settings', async ({ page }) => {
  const tenant = await createTenant('dashboard-offer', 'Dashboard Offer', ['issuance:offer']);
  const reads = issuerSettingsReads(page);

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await expect(page.locator('.updated-at')).toBeVisible();

  expect(reads).toEqual([]);
  await expect(page.getByText(/Could not load issuer settings/)).toHaveCount(0);
  // Nothing was stored, so the tenant cannot issue: an offer is refused.
  expect(await issuerMetadataStatus(tenant.id)).toBe(404);
  const offer = await tenantRequest(tenant, 'POST', '/issuer/offer', {
    response_type: 'uri',
    credentialConfigurationIds: ['pid'],
    flow: 'pre_authorized_code',
  });
  expect(offer.status).toBe(404);
  // Without key chain the hint names that first; the unit specs cover the issuer settings text.
  await expect(page.locator('.actions-hint')).toContainText('Issuance is blocked');
});
