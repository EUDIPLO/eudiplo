import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';
import { createTrustList } from './support/trust-lists';

// A trust list, a federation trust anchor and a webhook endpoint that verification configs
// use, opened by clients that manage only the issuance side. With presentation:read the trust
// list and trust anchor pages see the reference: they say before a change that it needs
// presentation:manage as well, and Save says so instead of sending. Without it, and on the
// webhook endpoint page, the backend's 403 REFERENCED_BY_OTHER_SIDE, which names the missing
// role, is shown and stays on the page.

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'default' });

const NEEDS_PRESENTATION =
  'also needs the presentation:manage role, which you do not have. tenant:admin includes it.';
/** The sentences of the backend's refusals, which name the resource and the missing role. */
const TRUST_LIST_REFUSED =
  'Trust list "door-issuers" is used for presentations, so this also needs the role presentation:manage.';
const WEBHOOK_REFUSED =
  'Webhook endpoint "door-results" is used for presentations, so this also needs the role presentation:manage.';

const ANCHOR_ENTITY_ID = 'https://ta.doors.example.org';
// No trust anchor is resolved here, so the key need not belong to a live federation.
const jwk = {
  ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }),
  kid: 'door-ta',
};

let tenant: TestTenant;
/** Manages the issuance side and reads the presentation side. */
const issuer = {
  clientId: `issuer-${randomBytes(4).toString('hex')}`,
  clientSecret: randomBytes(16).toString('hex'),
};
/** Manages the issuance side and sees nothing of the presentation side. */
const issuerOnly = {
  clientId: `issuer-only-${randomBytes(4).toString('hex')}`,
  clientSecret: randomBytes(16).toString('hex'),
};

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('other-side', 'Other Side', ['tenant:admin']);
  const endpoint = await tenantRequest(tenant, 'POST', '/issuer/webhook-endpoints', {
    id: 'door-results',
    name: 'Door results',
    url: 'https://doors.example.com/in',
    auth: { type: 'none' },
  });
  expect(endpoint.status, await endpoint.clone().text()).toBe(201);
  await createTrustList(tenant.token, 'door-issuers', 'Door issuers', 'eaa-providers');
  const config = await tenantRequest(tenant, 'POST', '/verifier/config', {
    id: 'door-check',
    description: 'Door check',
    webhookEndpointId: 'door-results',
    dcql_query: {
      credentials: [
        {
          id: 'badge',
          format: 'dc+sd-jwt',
          meta: { vct_values: ['urn:example:badge:1'] },
          claims: [{ path: ['given_name'] }],
          trusted_authorities: [{ type: 'etsi_tl', values: [{ trustListId: 'door-issuers' }] }],
        },
      ],
    },
  });
  expect(config.status, await config.clone().text()).toBe(201);
  const anchor = await tenantRequest(tenant, 'POST', '/federation-trust-anchor', {
    id: 'door-federation',
    entityId: ANCHOR_ENTITY_ID,
    jwks: { keys: [jwk] },
  });
  expect(anchor.status, await anchor.clone().text()).toBe(201);
  const federated = await tenantRequest(tenant, 'POST', '/verifier/config', {
    id: 'door-federation-check',
    description: 'Door federation check',
    dcql_query: {
      credentials: [
        {
          id: 'badge',
          format: 'dc+sd-jwt',
          meta: { vct_values: ['urn:example:badge:1'] },
          claims: [{ path: ['given_name'] }],
          trusted_authorities: [{ type: 'openid_federation', values: [ANCHOR_ENTITY_ID] }],
        },
      ],
    },
  });
  expect(federated.status, await federated.clone().text()).toBe(201);
  for (const [client, roles] of [
    [issuer, ['issuance:manage', 'presentation:read']],
    [issuerOnly, ['issuance:manage']],
  ] as const) {
    const created = await tenantRequest(tenant, 'POST', '/client', {
      clientId: client.clientId,
      secret: client.clientSecret,
      description: `E2E client with ${roles.join(' and ')}`,
      roles,
    });
    expect(created.ok, await created.clone().text()).toBe(true);
  }
});

/** The requests that change the trust list. */
function recordTrustListWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/api/trust-list')) {
      writes.push(request.method());
    }
  });
  return writes;
}

test('says on a trust list that the presentation side uses it, before and instead of the save', async ({
  page,
}) => {
  const notice = page.getByRole('status').filter({ hasText: 'is used for presentations' });
  const seen = `This trust list is used for presentations (1 verification config), so changing it ${NEEDS_PRESENTATION}`;

  await loginWithClientCredentials(page, issuer.clientId, issuer.clientSecret);
  await page.goto('/trust-list/door-issuers');
  await expect(page.getByRole('heading', { name: 'Trust List Details' })).toBeVisible();
  await expect(notice).toContainText(seen);

  // The form says it as well, so someone who opens Edit from the table reads it before typing.
  const edit = page.getByRole('button', { name: 'Edit list' });
  await expect(edit).not.toHaveAttribute('aria-busy', 'true');
  await edit.click();
  await expect(page).toHaveURL(/\/trust-list\/door-issuers\/edit$/);
  await expect(notice).toContainText(seen);

  // Save says why it is not available, and a click sends nothing.
  const writes = recordTrustListWrites(page);
  await page.getByRole('textbox', { name: 'Description' }).first().fill('Door issuers, renamed');
  const save = page.getByRole('button', { name: 'Save Changes' });
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  await expect(save).toHaveAccessibleDescription(seen);
  await save.click({ force: true });
  await expect(page.locator('mat-snack-bar-container').getByText(seen)).toBeVisible();
  expect(writes).toEqual([]);
});

test('keeps the refused save of a trust list on the form for a client that cannot see who uses it', async ({
  page,
}) => {
  const notice = page.getByRole('status').filter({ hasText: 'is used for presentations' });
  const before = await (await tenantRequest(tenant, 'GET', '/trust-list/door-issuers')).json();

  await loginWithClientCredentials(page, issuerOnly.clientId, issuerOnly.clientSecret);
  await page.goto('/trust-list/door-issuers');
  await expect(page.getByRole('heading', { name: 'Trust List Details' })).toBeVisible();
  // The page cannot look, and says what a reference it cannot see would mean.
  await expect(notice).toHaveCount(0);
  await expect(page.getByText('You need the presentation:read role')).toContainText(
    'If one does, changing the list also needs the presentation:manage role.'
  );

  const edit = page.getByRole('button', { name: 'Edit list' });
  await expect(edit).not.toHaveAttribute('aria-busy', 'true');
  await edit.click();
  await expect(page).toHaveURL(/\/trust-list\/door-issuers\/edit$/);
  const writes = recordTrustListWrites(page);
  await page.getByRole('textbox', { name: 'Description' }).first().fill('Door issuers, renamed');
  const save = page.getByRole('button', { name: 'Save Changes' });
  await expect(save).not.toHaveAttribute('aria-busy', 'true');
  await expect(save).not.toHaveAttribute('aria-disabled', 'true');
  await save.click();

  // The backend's 403 names the role; from now on the form says it too.
  await expect(page.getByText(`Failed to save trust list: ${TRUST_LIST_REFUSED}`)).toBeVisible();
  expect(writes).toEqual(['PUT']);
  await expect(notice).toContainText(TRUST_LIST_REFUSED);
  // The role may be granted meanwhile, so Save sends again.
  await expect(save).not.toHaveAttribute('aria-disabled', 'true');

  const after = await (await tenantRequest(tenant, 'GET', '/trust-list/door-issuers')).json();
  expect(after.description).toBe(before.description);
});

test('says on a federation trust anchor that presentations use it, before and instead of the save', async ({
  page,
}) => {
  const notice = page.getByRole('status').filter({ hasText: 'is used for presentations' });
  const seen = `This trust anchor is used for presentations (1 verification config), so changing it ${NEEDS_PRESENTATION}`;
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/api/federation-trust-anchor')) {
      writes.push(request.method());
    }
  });

  await loginWithClientCredentials(page, issuer.clientId, issuer.clientSecret);
  await page.goto('/federation-trust-anchor/door-federation');
  await expect(page.getByText(ANCHOR_ENTITY_ID, { exact: true })).toBeVisible();
  await expect(notice).toContainText(seen);

  await page.getByRole('link', { name: 'Edit trust anchor' }).click();
  await expect(page).toHaveURL(/\/federation-trust-anchor\/door-federation\/edit$/);
  await expect(notice).toContainText(seen);
  await page.getByRole('textbox', { name: 'Description (optional)' }).fill('Doors, renamed');
  const save = page.getByRole('button', { name: 'Save Changes' });
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  await expect(save).toHaveAccessibleDescription(seen);
  await save.click({ force: true });
  await expect(page.locator('mat-snack-bar-container').getByText(seen)).toBeVisible();
  expect(writes).toEqual([]);
});

test('keeps the reason of a refused webhook endpoint delete on its page', async ({ page }) => {
  const notice = page.getByRole('status').filter({ hasText: 'is used for presentations' });

  await loginWithClientCredentials(page, issuer.clientId, issuer.clientSecret);
  await page.goto('/webhook-endpoints/door-results');
  await expect(page.getByRole('heading', { level: 1, name: 'Door results' })).toBeVisible();
  // The page does not look up who uses an endpoint, so it learns it from the refusal.
  await expect(notice).toHaveCount(0);

  const remove = page.getByRole('button', { name: 'Delete', exact: true });
  await expect(remove).not.toHaveAttribute('aria-busy', 'true');
  page.once('dialog', (dialog) => void dialog.accept());
  await remove.click();
  await expect(
    page.getByText(`Failed to delete webhook endpoint: ${WEBHOOK_REFUSED}`)
  ).toBeVisible();
  await expect(page).toHaveURL(/\/webhook-endpoints\/door-results$/);
  await expect(notice).toContainText(WEBHOOK_REFUSED);

  const kept = await tenantRequest(tenant, 'GET', '/issuer/webhook-endpoints/door-results');
  expect(kept.status).toBe(200);
});
