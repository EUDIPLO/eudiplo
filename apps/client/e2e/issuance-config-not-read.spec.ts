import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { hasRootCredentials, resolvedE2EConfig } from './support/e2e-config';
import { registerTrustAnchor } from './support/federation';
import { submitClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';
import { createTrustList } from './support/trust-lists';

// GET /api/issuer/config stores the default issuance configuration for a caller with
// issuance:manage. The pages of a trust anchor and of a trust list would read it only to see
// whether it references them, so with that role they do not: they say where to look, and the
// backend's refusal of a change names the reference. A caller who reads it without managing
// it still gets the answer from the pages.

test.use({ storageState: { cookies: [], origins: [] } });

const ENTITY_ID = 'https://ta.not-read.example.org';
const ANCHOR = '/federation-trust-anchor/not-read-ta';
const LIST = '/trust-list/not-read-wallets';
const NOT_READ =
  'does not read the issuance configuration: that would create a default one for a tenant that has none. Open Issuer Settings';

test.beforeEach(() => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
});

/** A tenant with a trust anchor and a wallet providers list, and no issuance configuration. */
async function tenantWithTrust(roles: string[]): Promise<TestTenant> {
  const tenant = await createTenant('not-read', 'Not Read', roles);
  await registerTrustAnchor(tenant.token, 'not-read-ta', ENTITY_ID);
  await createTrustList(tenant.token, 'not-read-wallets', 'Not read wallets');
  return tenant;
}

/** Records the requests the page sends for the issuance configuration. */
function recordIssuanceConfigRequests(page: Page): string[] {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/api/issuer/config')) {
      requests.push(request.method());
    }
  });
  return requests;
}

/** Signs in straight to `path`: the dashboard reads the issuance configuration itself. */
async function signInTo(
  page: Page,
  client: { clientId: string; clientSecret: string },
  path: string
): Promise<void> {
  await submitClientCredentials(
    page,
    client.clientId,
    client.clientSecret,
    `/login?returnUrl=${encodeURIComponent(path)}`
  );
  await expect(page).toHaveURL(new RegExp(`${path}$`));
}

/** Whether the tenant stores an issuance configuration: its issuer metadata answer 404 until then. */
async function storesIssuanceConfig(tenant: TestTenant): Promise<boolean> {
  const metadata = await fetch(
    `${resolvedE2EConfig.apiBaseUrl}/.well-known/openid-credential-issuer/issuers/${tenant.id}`
  );
  return metadata.status !== 404;
}

/** Stores an issuance configuration that names the trust anchor and checks wallets against the list. */
async function storeIssuanceConfigNamingBoth(tenant: TestTenant): Promise<void> {
  const stored = await tenantRequest(tenant, 'POST', '/issuer/config', {
    authorizationServers: [{ id: 'issuer-built-in', type: 'built-in' }],
    walletProviderTrustLists: [{ trustListId: 'not-read-wallets' }],
    federation: {
      trustAnchors: [
        {
          entityId: ENTITY_ID,
          entityConfigurationUri: `${ENTITY_ID}/.well-known/openid-federation`,
        },
      ],
    },
  });
  expect(stored.status, await stored.clone().text()).toBe(201);
  // The probe of the tests that expect no stored configuration sees this one.
  expect(await storesIssuanceConfig(tenant)).toBe(true);
}

async function chooseAttestationProviders(page: Page): Promise<void> {
  await page.getByRole('combobox', { name: 'Profile' }).click();
  await page.getByRole('option', { name: /Attestation \(EAA\) providers/ }).click();
}

for (const roles of [['issuance:manage', 'presentation:manage', 'keys:manage'], ['tenant:admin']]) {
  test(`opens the trust pages with ${roles[0]} without reading, and so storing, the issuance configuration`, async ({
    page,
  }) => {
    const tenant = await tenantWithTrust(roles);
    const requests = recordIssuanceConfigRequests(page);
    await signInTo(page, tenant, ANCHOR);

    // The page of the trust anchor.
    const named = page.locator('mat-card', { hasText: 'Named by Configurations' });
    await expect(named).toContainText(
      `With the issuance:manage role, this page ${NOT_READ} and choose Edit to see whether it names this trust anchor (Trust tab, OpenID Federation). If it does, deleting the trust anchor or changing its entity ID is refused.`
    );
    await expect(named.getByRole('link', { name: 'Issuer Settings' })).toHaveAttribute(
      'href',
      '/issuance-config'
    );
    await expect(named).toContainText('No verification config names this trust anchor');

    // Its form, once the entity ID differs from the stored one.
    await page.goto(`${ANCHOR}/edit`);
    await expect(page.getByLabel('Entity ID')).toHaveValue(ENTITY_ID);
    await expect(page.locator('.entity-id-warning')).toHaveCount(0);
    await page.getByLabel('Entity ID').fill('https://moved.not-read.example.org');
    const entityIdWarning = page.locator('.entity-id-warning');
    await expect(entityIdWarning).toContainText(
      `If a configuration names ${ENTITY_ID}, the change is refused.`
    );
    await expect(entityIdWarning).toContainText(`this form ${NOT_READ} (opens in a new tab)`);
    await expect(entityIdWarning.getByRole('link')).toHaveAttribute('target', '_blank');
    // The link takes the color of the warning: the default link color does not suit its box.
    const warningColor = await entityIdWarning.evaluate((box) => getComputedStyle(box).color);
    await expect(entityIdWarning.getByRole('link')).toHaveCSS('color', warningColor);

    // The page of the trust list.
    await page.goto(LIST);
    await expect(page.locator('mat-card', { hasText: 'Referenced by' }).first()).toContainText(
      `this page ${NOT_READ} and choose Edit to see whether it checks wallet and key attestations against this list (wallet provider trust lists on the Trust tab, or of an authorization server on the Wallet access tab).`
    );

    // Its form, once the profile is no longer Wallet providers.
    await page.goto(`${LIST}/edit`);
    await chooseAttestationProviders(page);
    const profileWarning = page.locator('.profile-warning');
    await expect(profileWarning).toContainText(
      'If the issuance configuration checks wallet and key attestations against this list, saving it without Wallet providers is refused'
    );
    await expect(profileWarning).toContainText(`this form ${NOT_READ} (opens in a new tab)`);
    await page.waitForLoadState('networkidle');

    expect(requests).toEqual([]);
    expect(await storesIssuanceConfig(tenant)).toBe(false);
  });
}

test('keeps the refusal on screen that names the issuance configuration the pages did not read', async ({
  page,
}) => {
  const tenant = await tenantWithTrust(['tenant:admin']);
  await storeIssuanceConfigNamingBoth(tenant);
  const requests = recordIssuanceConfigRequests(page);
  await signInTo(page, tenant, ANCHOR);

  // Delete: the page cannot know, so it asks and sends, and the backend names the reference.
  const named = page.locator('mat-card', { hasText: 'Named by Configurations' });
  await expect(named).toContainText(`this page ${NOT_READ}`);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Delete trust anchor', exact: true }).click();
  const deleteRefused =
    'is still named by the issuance configuration (federation.trustAnchors). Remove these references before deleting it.';
  await expect(
    page.locator('mat-snack-bar-container', { hasText: 'Error deleting trust anchor' })
  ).toContainText(deleteRefused);
  await expect(named).toContainText('The last delete was refused: Federation trust anchor');
  await expect(named).toContainText(deleteRefused);
  await expect(page).toHaveURL(new RegExp(`${ANCHOR}$`));
  expect((await tenantRequest(tenant, 'GET', ANCHOR)).status).toBe(200);

  // Entity ID change: the same on the form, under the field.
  await page.goto(`${ANCHOR}/edit`);
  await expect(page.getByLabel('Entity ID')).toHaveValue(ENTITY_ID);
  await page.getByLabel('Entity ID').fill('https://moved.not-read.example.org');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  const entityIdWarning = page.locator('.entity-id-warning');
  await expect(entityIdWarning).toContainText('The last save was refused: Federation trust anchor');
  await expect(entityIdWarning).toContainText(
    'Remove these references before changing its entity ID. To move, register the new entity ID as another trust anchor'
  );
  await expect(entityIdWarning.getByRole('link')).toHaveAttribute('href', '/issuance-config');
  await expect(page.getByRole('button', { name: 'Save Changes' })).not.toHaveAttribute(
    'aria-disabled',
    'true'
  );
  expect((await (await tenantRequest(tenant, 'GET', ANCHOR)).json()).entityId).toBe(ENTITY_ID);

  // Delete of the wallet providers list the issuance configuration checks against.
  await page.goto(LIST);
  const referenced = page.locator('mat-card', { hasText: 'Referenced by' }).first();
  await expect(referenced).toContainText(`this page ${NOT_READ}`);
  const removeList = page.getByRole('button', { name: 'Delete list', exact: true });
  await expect(removeList).not.toHaveAttribute('aria-busy', 'true');
  page.once('dialog', (dialog) => void dialog.accept());
  await removeList.click();
  await expect(referenced).toContainText(
    'The last delete was refused: Trust list "not-read-wallets" is still referenced by the issuance configuration'
  );
  expect((await tenantRequest(tenant, 'GET', LIST)).status).toBe(200);

  // Its profile change.
  await page.goto(`${LIST}/edit`);
  await chooseAttestationProviders(page);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Save Changes' }).click();
  const profileWarning = page.locator('.profile-warning');
  await expect(profileWarning).toContainText(
    'The last save was refused: Trust list "not-read-wallets" publishes the wallet providers that the issuance configuration (wallet provider trust lists) checks wallet and key attestations against.'
  );
  await expect(profileWarning.getByRole('link')).toHaveAttribute('href', '/issuance-config');
  expect((await (await tenantRequest(tenant, 'GET', LIST)).json()).profile).toBe(
    'wallet-providers'
  );

  expect(requests).toEqual([]);
});

test('shows the reference to a caller who reads the issuance configuration without managing it', async ({
  page,
}) => {
  const tenant = await tenantWithTrust(['tenant:admin']);
  await storeIssuanceConfigNamingBoth(tenant);
  const reader = {
    clientId: `reader-${randomBytes(4).toString('hex')}`,
    clientSecret: randomBytes(16).toString('hex'),
  };
  const created = await tenantRequest(tenant, 'POST', '/client', {
    clientId: reader.clientId,
    secret: reader.clientSecret,
    description: 'E2E client that reads the issuance side and manages the presentation side',
    roles: ['issuance:read', 'presentation:manage'],
  });
  expect(created.ok, await created.clone().text()).toBe(true);
  const requests = recordIssuanceConfigRequests(page);
  await signInTo(page, reader, ANCHOR);
  const needsIssuance =
    'is used for issuance (the issuance configuration), so changing it also needs the issuance:manage role, which you do not have.';

  // This read stores nothing, so the page of the trust anchor looks.
  const named = page.locator('mat-card', { hasText: 'Named by Configurations' });
  await expect(named.getByRole('link', { name: 'Open issuance configuration' })).toBeVisible();
  await expect(page.locator('app-issuance-config-not-read')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: needsIssuance })).toContainText(
    'This trust anchor'
  );

  // So does the page of the trust list, and its form holds every save back.
  await page.goto(LIST);
  await expect(page.locator('mat-card', { hasText: 'Referenced by' }).first()).toContainText(
    'Issuance configuration (wallet and key attestations)'
  );
  await page.goto(`${LIST}/edit`);
  await expect(page.getByRole('status').filter({ hasText: needsIssuance })).toContainText(
    'This trust list'
  );
  await expect(page.getByRole('button', { name: 'Save Changes' })).toHaveAttribute(
    'aria-disabled',
    'true'
  );
  await expect(page.locator('app-issuance-config-not-read')).toHaveCount(0);

  expect(requests.length).toBeGreaterThan(0);
  expect(new Set(requests)).toEqual(new Set(['GET']));
});
