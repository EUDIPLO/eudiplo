import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { createKeyChain } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { createTenant, type TestTenant, tenantRequest } from './support/tenants';
import { startDeferredIssuance } from './support/wallet';

// Deferred issuance with approval (#1748): a credential configuration with `approval` defers
// every credential; an approver reviews the data on the Deferred Issuance screen and approves
// or rejects it. A client with only issuance:offer sees the queue but cannot decide.

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'serial' });

let tenant: TestTenant;

/** Offers the configuration with these claims and requests it as a wallet. */
async function deferredRequest(town: string, configId = 'membership'): Promise<string> {
  const offer = await tenantRequest(tenant, 'POST', '/issuer/offer', {
    response_type: 'uri',
    credentialConfigurationIds: [configId],
    flow: 'pre_authorized_code',
    credentialClaims: { [configId]: { type: 'inline', claims: { town } } },
  });
  expect(offer.ok, await offer.clone().text()).toBe(true);
  const { uri } = (await offer.json()) as { uri: string };
  return (await startDeferredIssuance(uri)).transactionId;
}

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('deferred-approval', 'Deferred Approval', [
    'issuance:manage',
    'issuance:offer',
    'issuance:approve',
    'keys:manage',
    'clients:manage',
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
    fields: [{ path: ['town'], type: 'string', defaultValue: 'Nowhere' }],
    approval: {},
  });
  expect(config.status, await config.clone().text()).toBe(201);
  const fourEyes = await tenantRequest(tenant, 'POST', '/issuer/credentials', {
    id: 'membership-four-eyes',
    vct: 'urn:example:membership',
    keyChainId: signing,
    keyBinding: true,
    config: { format: 'dc+sd-jwt', display: [] },
    fields: [{ path: ['town'], type: 'string', defaultValue: 'Nowhere' }],
    approval: { fourEyes: true },
  });
  expect(fourEyes.status, await fourEyes.clone().text()).toBe(201);
});

test('an approver reviews the data of a deferred request and approves it', async ({ page }) => {
  const transactionId = await deferredRequest('Berlin');

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.getByRole('link', { name: 'Deferred Issuance' }).click();
  await expect(page.getByRole('heading', { name: 'Deferred Issuance', level: 1 })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: transactionId });
  await expect(row).toContainText('Waiting for approval');
  await expect(row).toContainText('0 of 1');

  await row.getByRole('link').click();
  await expect(page.getByTestId('deferred-claims')).toContainText('"town": "Berlin"');
  await expect(page.getByTestId('deferred-digest')).not.toBeEmpty();
  await expect(page.getByText('Key proof')).toBeVisible();

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByTestId('deferred-status')).toHaveText('Issued, not yet fetched');
  await expect(page.getByRole('list', { name: 'Approvals given' })).toContainText(tenant.clientId);
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
});

test('an approver rejects a request with a coded reason and an explanation', async ({ page }) => {
  const transactionId = await deferredRequest('Bonn');

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/deferred-issuance/${transactionId}`);
  await expect(page.getByTestId('deferred-status')).toHaveText('Waiting for approval');

  // Without a reason, Reject asks for one and sends nothing.
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText('Choose a reason')).toBeVisible();

  await page.getByRole('combobox', { name: 'Reason for rejecting' }).click();
  await page.getByRole('option', { name: 'Attributes belong to another person' }).click();
  await page.getByLabel('Explanation (optional)').fill('Name differs from the PID');
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Reject' }).click();

  await expect(page.getByTestId('deferred-status')).toHaveText('Rejected');
  await expect(page.getByTestId('deferred-rejection-reason')).toHaveText(
    'Attributes belong to another person'
  );
  await expect(page.getByText('Name differs from the PID')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reject' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Back to Deferred Issuance' }).click();
  await page.getByRole('combobox', { name: 'Show' }).click();
  await page.getByRole('option', { name: 'Rejected' }).click();
  await expect(page.getByRole('row').filter({ hasText: transactionId })).toContainText('Rejected');
});

test('a client with only issuance:offer sees the queue but cannot approve', async ({ page }) => {
  const transactionId = await deferredRequest('Essen');
  const clientId = `offer-only-${Date.now()}`;
  const created = await tenantRequest(tenant, 'POST', '/client', {
    clientId,
    roles: ['issuance:offer'],
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const { clientSecret } = (await created.json()) as { clientSecret: string };

  await loginWithClientCredentials(page, clientId, clientSecret);
  await page.goto(`/deferred-issuance/${transactionId}`);
  await expect(page.getByTestId('deferred-status')).toHaveText('Waiting for approval');
  const approve = page.getByRole('button', { name: 'Approve' });
  await expect(approve).toHaveAttribute('aria-disabled', 'true');
  await expect(approve).toHaveAccessibleDescription(/issuance:approve/);
});

test('the credential configuration shows that it requires approval', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/credential-config/membership');
  await page.getByRole('tab', { name: 'Business Logic' }).click();
  await expect(
    page.getByText('A person approves every credential before it is issued')
  ).toBeVisible();
});

test('with four eyes, the first approver cannot give the second approval', async ({ page }) => {
  const transactionId = await deferredRequest('Kiel', 'membership-four-eyes');
  const clientId = `second-approver-${Date.now()}`;
  const created = await tenantRequest(tenant, 'POST', '/client', {
    clientId,
    roles: ['issuance:approve'],
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const { clientSecret } = (await created.json()) as { clientSecret: string };

  await loginWithClientCredentials(page, clientId, clientSecret);
  await page.goto(`/deferred-issuance/${transactionId}`);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('list', { name: 'Approvals given' })).toContainText(clientId);
  await expect(page.getByTestId('deferred-status')).toHaveText('Waiting for approval');
  const approve = page.getByRole('button', { name: 'Approve' });
  await expect(approve).toHaveAttribute('aria-disabled', 'true');
  await expect(approve).toHaveAccessibleDescription(/second person/);
});
