import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { createKeyChain } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// Issuance policies: created and changed under Credential Issuance, where a change of the rules
// starts a new version that the history keeps, and deleted once no credential config names them.

test.use({ storageState: { cookies: [], origins: [] } });
// Each test builds on the policy the earlier ones saved.
test.describe.configure({ mode: 'serial' });

const policyId = 'qeaa';
const oid = '1.3.6.1.4.1.99999.1';

let tenant: TestTenant;

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('issuance-policy', 'Issuance Policies', [
    'issuance:manage',
    'keys:manage',
  ]);
});

const apiRequest = (method: string, path: string, body?: unknown) =>
  tenantRequest(tenant, method, path, body);

test('creates an issuance policy', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.locator('mat-sidenav').getByText('Issuance Policies', { exact: true }).click();
  await expect(page).toHaveURL(/\/issuance-policies$/);
  await expect(page.getByText('No issuance policies yet.')).toBeVisible();

  await page.getByRole('link', { name: 'Create issuance policy' }).first().click();
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill(policyId);
  // Save validates on submit: a malformed OID keeps the page and says why.
  await page.getByRole('textbox', { name: 'OID' }).fill('1.3.06');
  await page.getByRole('button', { name: 'Create Issuance Policy' }).click();
  await expect(page.getByText(/dotted decimal OID/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'OID' })).toBeFocused();

  await page.getByRole('textbox', { name: 'OID' }).fill(oid);
  await page.getByRole('textbox', { name: 'Description (optional)' }).fill('Example policy');
  await page.getByRole('switch', { name: 'Require status management' }).click();
  await page.getByRole('button', { name: 'Create Issuance Policy' }).click();

  await expect(page).toHaveURL(new RegExp(`/issuance-policies/${policyId}$`));
  await expect(page.getByText(oid, { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: /^1\s*Current$/ })).toBeVisible();

  const stored = await (await apiRequest('GET', `/issuer/policies/${policyId}`)).json();
  expect(stored).toMatchObject({
    oid,
    description: 'Example policy',
    rules: { statusManagementRequired: true },
    version: 1,
  });
});

test('starts a new version when the rules change, and keeps the earlier one', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto(`/issuance-policies/${policyId}`);
  await page.getByRole('link', { name: 'Edit issuance policy' }).click();
  await expect(page.getByRole('textbox', { name: 'ID', exact: true })).toBeDisabled();

  await page
    .getByRole('spinbutton', { name: 'Longest credential lifetime (seconds)' })
    .fill('86400');
  await expect(page.getByText('saving starts a new version')).toBeVisible();
  await page.getByRole('button', { name: 'Save Changes' }).click();

  await expect(page).toHaveURL(new RegExp(`/issuance-policies/${policyId}$`));
  await expect(page.getByRole('cell', { name: /^2\s*Current$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Show rules of version 1' }).click();
  const earlier = page.locator('#version-rules');
  await expect(earlier.getByRole('heading', { name: 'Version 1' })).toBeVisible();
  await expect(earlier).not.toContainText('Longest credential lifetime');

  const stored = await (await apiRequest('GET', `/issuer/policies/${policyId}`)).json();
  expect(stored).toMatchObject({
    version: 2,
    rules: { statusManagementRequired: true, maxCredentialLifetimeSeconds: 86400 },
  });

  // The description alone keeps the version.
  await page.getByRole('link', { name: 'Edit issuance policy' }).click();
  await page.getByRole('textbox', { name: 'Description (optional)' }).fill('Renamed policy');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('cell', { name: /^2\s*Current$/ })).toBeVisible();
  expect((await (await apiRequest('GET', `/issuer/policies/${policyId}`)).json()).version).toBe(2);
});

test('refuses to delete a policy a credential config names, then deletes it', async ({ page }) => {
  const signing = await createKeyChain(tenant.token, 'attestation', 'Policy signing');
  const config = await apiRequest('POST', '/issuer/credentials', {
    id: 'membership',
    vct: 'urn:example:membership',
    keyChainId: signing,
    keyBinding: true,
    statusManagement: true,
    lifeTime: 3600,
    config: { format: 'dc+sd-jwt', display: [{ name: 'Membership', locale: 'en' }] },
    fields: [{ path: ['name'], type: 'string', defaultValue: 'Ada' }],
  });
  expect(config.status, await config.clone().text()).toBe(201);

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);

  // Pick the policy in the credential config form.
  await page.goto('/credential-config/membership/edit');
  await page.getByRole('tab', { name: /Settings/ }).click();
  const panel = page.getByRole('button', { name: 'Issuance Policy' });
  if ((await panel.getAttribute('aria-expanded')) !== 'true') await panel.click();
  const select = page.getByRole('combobox', { name: 'Issuance policy' });
  const choice = page.getByRole('option', { name: new RegExp(`\\(${policyId}\\) · OID ${oid}`) });
  // The policies may still load; open the select again until the option shows.
  await expect(async () => {
    if (!(await choice.isVisible())) await select.click();
    await expect(choice).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await choice.click();
  await page.getByRole('button', { name: 'Save Configuration' }).click();
  await expect(page).toHaveURL(/\/credential-config\/membership$/);
  const named = await (await apiRequest('GET', '/issuer/credentials/membership')).json();
  expect(named.policyId).toBe(policyId);

  await page.goto(`/issuance-policies/${policyId}`);
  await expect(page.getByRole('link', { name: 'Open credential config membership' })).toBeVisible();
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.accept();
  });
  await page.getByRole('button', { name: 'Delete issuance policy' }).click();
  await expect(page.getByText(/is still named by credential config membership/)).toBeVisible();
  expect(dialogs).toEqual([]);

  // The credential config page links the policy.
  await page.goto('/credential-config/membership');
  await page.getByRole('tab', { name: /Business Logic/ }).click();
  await expect(page.getByRole('link', { name: policyId, exact: true })).toHaveAttribute(
    'href',
    `/issuance-policies/${policyId}`
  );

  const cleared = await apiRequest('PATCH', '/issuer/credentials/membership', { policyId: null });
  expect(cleared.ok, await cleared.clone().text()).toBe(true);
  await page.goto(`/issuance-policies/${policyId}`);
  await expect(page.getByText('No credential config names this policy.')).toBeVisible();
  await page.getByRole('button', { name: 'Delete issuance policy' }).click();

  await expect(page).toHaveURL(/\/issuance-policies$/);
  expect(dialogs).toHaveLength(1);
  expect(dialogs[0]).toContain(`Delete issuance policy "Renamed policy" (${policyId})`);
  await expect(page.getByText('No issuance policies yet.')).toBeVisible();
  expect((await apiRequest('GET', `/issuer/policies/${policyId}`)).status).toBe(404);
});
