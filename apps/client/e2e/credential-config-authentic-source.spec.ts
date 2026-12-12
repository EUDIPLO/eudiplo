import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { createKeyChain } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { createTenant, type TestTenant, tenantRequest } from './support/tenants';

// ETSI TS 119 478 authentic sources (#1882): a credential configuration adds the step in which
// the person signs in at an authentic source of the issuance configuration, and keeps its claim
// source rules, which the editor does not show, when it is saved.

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'serial' });

let tenant: TestTenant;

const claimSources = {
  claims: [{ path: ['town'], sources: [{ type: 'etsi-119478', id: 'registry' }] }],
};

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('authentic-source', 'Authentic Source', [
    'issuance:manage',
    'keys:manage',
  ]);
  const access = await createKeyChain(tenant.token, 'access', 'Authentic source client');
  const asip = 'https://registry.example.org';
  const issuer = await tenantRequest(tenant, 'POST', '/issuer/config', {
    display: [{ name: 'Citizen issuer', locale: 'en' }],
    authenticSources: [
      {
        type: 'etsi-119478',
        id: 'registry',
        issuer: asip,
        authorizationEndpoint: `${asip}/authorize`,
        tokenEndpoint: `${asip}/token`,
        pushedAuthorizationRequestEndpoint: `${asip}/par`,
        retrieveEndpoint: `${asip}/retrieve`,
        clientId: 'eudiplo',
        keyChainId: access,
        holderBinding: {
          from: 'access_token',
          fields: [{ presented: ['family_name'], source: ['family_name'] }],
        },
        attributes: [{ path: ['town'], attributeIdentifier: 'urn:example:town', member: 'value' }],
      },
    ],
  });
  expect(issuer.ok, await issuer.clone().text()).toBe(true);
  const signing = await createKeyChain(tenant.token, 'attestation', 'Citizen signing');
  const config = await tenantRequest(tenant, 'POST', '/issuer/credentials', {
    id: 'citizen',
    vct: 'urn:example:citizen',
    keyChainId: signing,
    keyBinding: true,
    config: { format: 'dc+sd-jwt', display: [{ name: 'Citizen', locale: 'en-US' }] },
    fields: [{ path: ['town'], type: 'string' }],
    claimSources,
  });
  expect(config.status, await config.clone().text()).toBe(201);
});

test('adds the authentic source step and keeps the claim source rules on save', async ({
  page,
}) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/credential-config/citizen/edit');
  await page.getByRole('tab', { name: /Settings/ }).click();
  await page.getByRole('button', { name: 'Interactive Authorization Actions' }).click();
  await page.getByRole('button', { name: 'Add Action' }).click();
  await page.getByRole('menuitem', { name: 'Authentic Source Sign-in' }).click();
  // Nothing is presented before the sign-in, so the holder binding cannot be checked.
  const warning = page.getByRole('note').filter({ hasText: 'No step presents a credential' });
  await expect(warning).toBeVisible();
  // A presentation step anywhere in the list hides it.
  await page.getByRole('button', { name: 'Add Action' }).click();
  await page.getByRole('menuitem', { name: 'OID4VP Presentation' }).click();
  await expect(warning).toBeHidden();
  await page.getByRole('button', { name: 'Remove step 2' }).click();
  await expect(warning).toBeVisible();

  const source = page.getByRole('combobox', { name: 'Authentic source' });
  await source.click();
  await page.getByRole('option', { name: /registry/ }).click();
  await expect(source).toContainText('registry');

  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await expect(page).toHaveURL(/\/credential-config\/citizen$/);

  const saved = await tenantRequest(tenant, 'GET', '/issuer/credentials/citizen');
  expect(saved.ok, await saved.clone().text()).toBe(true);
  const body = (await saved.json()) as {
    iaeActions?: { type: string; authenticSourceId?: string }[];
    claimSources?: unknown;
  };
  expect(body.iaeActions).toEqual([
    expect.objectContaining({
      type: 'authentic_source_authorization',
      authenticSourceId: 'registry',
    }),
  ]);
  expect(body.claimSources).toEqual(claimSources);
});

test('names an authentic source the issuance configuration no longer has', async ({ page }) => {
  await page.route('**/api/issuer/config', (route) =>
    route.request().method() === 'GET'
      ? route.fetch().then(async (response) =>
          route.fulfill({
            response,
            json: { ...(await response.json()), authenticSources: [] },
          })
        )
      : route.fallback()
  );
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/credential-config/citizen/edit');
  await page.getByRole('tab', { name: /Settings/ }).click();
  await page.getByRole('button', { name: 'Interactive Authorization Actions' }).click();

  await expect(
    page.getByText('No authentic sources are configured', { exact: false })
  ).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Authentic source' })).toContainText(
    'registry (not in the issuance configuration)'
  );
});

test('offers to load the authentic sources again when loading them fails', async ({ page }) => {
  let failLoading = true;
  await page.route('**/api/issuer/config', (route) =>
    failLoading && route.request().method() === 'GET'
      ? route.fulfill({ status: 500, json: { message: 'Internal server error' } })
      : route.fallback()
  );
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/credential-config/citizen/edit');
  await page.getByRole('tab', { name: /Settings/ }).click();
  await page.getByRole('button', { name: 'Interactive Authorization Actions' }).click();

  const source = page.getByRole('combobox', { name: 'Authentic source' });
  const retry = page.getByRole('button', { name: 'Retry loading authentic sources' });
  await expect(retry).toBeVisible();
  // Unknown, not missing: without the list the saved source shows its plain ID.
  await expect(source).toHaveText('registry');
  await expect(page.getByText('No authentic sources are configured', { exact: false })).toHaveCount(
    0
  );

  failLoading = false;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await source.click();
  await expect(page.getByRole('option', { name: 'registry', exact: false })).toHaveCount(1);
});
