import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page, Response } from '@playwright/test';
import { expect, test } from './support/test';
import { useTenantClient } from './support/clients';
import { hasRootCredentials, resolvedE2EConfig } from './support/e2e-config';
import { certificatePem, createKeyChain } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { createTenant } from './support/tenants';
import {
  createTrustList,
  fillTrustListScheme,
  TEST_TRUST_LIST_SCHEME,
} from './support/trust-lists';

function isTrustListRequest(response: Response): boolean {
  return response.url().endsWith('/api/trust-list') && response.request().method() === 'GET';
}

test.describe('verifier admin', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  const { clientId, clientSecret } = useTenantClient(
    'trust-lists',
    ['presentation:manage'],
    'E2E verifier admin without issuance roles'
  );

  /** Signs in and leaves the dashboard, which loads trust lists too, for a page that does not. */
  async function signInOnKeys(page: Page): Promise<void> {
    await loginWithClientCredentials(page, clientId, clientSecret);
    await page.goto('/keys');
  }

  test('opens Trust Lists from the navigation without issuance roles', async ({ page }) => {
    await signInOnKeys(page);
    const entry = page.locator('mat-sidenav').getByText('Trust Lists', { exact: true });
    await expect(entry).toHaveCount(1);

    const lists = page.waitForResponse(isTrustListRequest);
    await entry.click();
    await expect(page).toHaveURL(/\/trust-list$/);
    expect((await lists).ok(), 'GET /api/trust-list').toBe(true);
    await expect(page.getByRole('heading', { name: 'Trust lists' })).toBeVisible();
  });

  /** Opens the trust list with this id, or the first one, or skips the test when there is none. */
  async function openTrustList(page: Page, id?: string): Promise<void> {
    const lists = page.waitForResponse(isTrustListRequest);
    await page.goto('/trust-list');
    const ids = ((await (await lists).json()) as { id: string }[]).map((list) => list.id);
    const found = id ? ids.includes(id) : ids.length > 0;
    // Build mode imports the demo tenant and its trust list; a development tenant may have none.
    if (resolvedE2EConfig.useBuild) expect(found, `trust list ${id ?? 'of the tenant'}`).toBe(true);
    else test.skip(!found, 'No trust list to open.');
    await page.goto(`/trust-list/${id ?? ids[0]}`);
  }

  test('is told that credential config references need issuance:read', async ({ page }) => {
    await signInOnKeys(page);
    await openTrustList(page);

    await expect(page.getByText('You need the issuance:read role')).toBeVisible();
    await expect(page.getByText('No credential configs reference this trust list.')).toHaveCount(0);
  });

  test('sees which verification configs reference the trust list', async ({ page }) => {
    await signInOnKeys(page);
    // The demo trust list; the demo presentation configs pid and age-over-18 accept its issuers.
    await openTrustList(page, '580831bc-ef11-43f4-a3be-a2b6bf1b29a3');

    const card = page
      .locator('mat-card')
      .filter({ has: page.getByText('Referenced by Verification Configs', { exact: true }) });
    await expect(card.locator('a[href="/presentation-config/pid"]')).toBeVisible();
    await expect(card.locator('a[href="/presentation-config/age-over-18"]')).toBeVisible();
  });
});

test.describe('entities', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('removing an entity leaves the next one in its place with its own values', async ({
    page,
  }) => {
    test.skip(
      !hasRootCredentials,
      'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
    );
    const tenant = await createTenant('trust-list-rows', 'Trust List Rows', [
      'issuance:manage',
      'keys:manage',
    ]);
    const api = `${resolvedE2EConfig.apiBaseUrl}/api/trust-list`;
    const headers = { Authorization: `Bearer ${tenant.token}`, 'Content-Type': 'application/json' };
    const keyChainId = await createKeyChain(tenant.token, 'trustList', 'Trust list rows signing');
    const created = await fetch(api, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'rows',
        description: 'Three entities',
        keyChainId,
        scheme: TEST_TRUST_LIST_SCHEME,
        entities: ['A', 'B', 'C'].map((name) => ({
          type: 'external',
          issuerCertPem: certificatePem,
          revocationCertPem: certificatePem,
          info: {
            name: `Entity ${name}`,
            contactUri: 'info@example.com',
            website: 'https://example.com/',
            country: name === 'C' ? 'FR' : 'DE',
          },
        })),
      }),
    });
    expect(created.status, await created.clone().text()).toBe(201);

    await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
    await page.goto('/trust-list/rows/edit');
    await page.getByRole('button', { name: /External Entity #2/ }).click();
    await page
      .getByRole('region', { name: /External Entity #2/ })
      .getByRole('button', { name: 'Remove Entity' })
      .click();

    // The next entity takes the place and the focus of the removed one, with its own values.
    await expect(page.getByRole('button', { name: /External Entity #3/ })).toHaveCount(0);
    const header = page.getByRole('button', { name: /External Entity #2/ });
    await expect(header).toBeFocused();
    // The header names the entity, so it does not read like the one just removed.
    await expect(header).toHaveAccessibleName(/^External Entity #2 · Entity C/);
    // Opening entity 2 closed the last one: only one panel is open at a time.
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Enter');
    const second = page.getByRole('region', { name: /External Entity #2/ });
    await expect(second.getByRole('textbox', { name: 'Entity Name' })).toHaveValue('Entity C');
    await expect(second.getByRole('textbox', { name: 'Country' })).toHaveValue('FR');
    await second.getByRole('textbox', { name: 'Entity Name' }).fill('Entity C edited');

    const save = page.getByRole('button', { name: 'Save Changes' });
    await expect(save).not.toHaveAttribute('aria-busy', 'true');
    await save.click();
    // Saving opens the saved list's page.
    await expect(page).toHaveURL(/\/trust-list\/rows$/);

    const stored = await fetch(`${api}/rows`, { headers });
    expect(stored.ok).toBe(true);
    const { entityConfig } = (await stored.json()) as {
      entityConfig: { info: { name: string; country?: string } }[];
    };
    expect(entityConfig.map(({ info }) => [info.name, info.country])).toEqual([
      ['Entity A', 'DE'],
      ['Entity C edited', 'FR'],
    ]);

    // Removing the last entity moves focus to the new last one, the only one to Add Internal Entity.
    await page.goto('/trust-list/rows/edit');
    await page
      .getByRole('region', { name: /External Entity #2/ })
      .getByRole('button', { name: 'Remove Entity' })
      .click();
    await expect(page.getByRole('button', { name: /External Entity #1 · Entity A/ })).toBeFocused();
    await page
      .getByRole('region', { name: /External Entity #1/ })
      .getByRole('button', { name: 'Remove Entity' })
      .click();
    await expect(page.getByRole('button', { name: 'Add Internal Entity' })).toBeFocused();
  });
});

test.describe('edit page', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  const id = 'load-check';

  /**
   * Signs in as the admin of a new tenant that has one trust list with an external entity, and
   * no key chains besides the one that signs it. Returns the admin's access token.
   */
  async function signInWithTrustList(page: Page): Promise<string> {
    test.skip(
      !hasRootCredentials,
      'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
    );
    // Creating the trust list's key chain needs keys:manage.
    const tenant = await createTenant('trust-list-load', 'Trust List Load', [
      'issuance:manage',
      'keys:manage',
    ]);
    await createTrustList(tenant.token, id, 'Loaded on the edit page', 'eaa-providers');
    await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
    return tenant.token;
  }

  test('a failed load says why and loads again on Retry', async ({ page }) => {
    await signInWithTrustList(page);
    let failLoading = true;
    await page.route(`**/api/trust-list/${id}`, (route) =>
      failLoading && route.request().method() === 'GET'
        ? route.fulfill({ status: 500, json: { message: 'Internal server error' } })
        : route.fallback()
    );
    await page.goto(`/trust-list/${id}/edit`);

    const alert = page
      .getByRole('alert')
      .filter({ hasText: 'Failed to load trust list: Internal server error' });
    await expect(alert).toBeVisible();
    // Neither an empty form nor a redirect to the list.
    await expect(page.getByRole('textbox', { name: 'ID', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Internal Entity' })).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/trust-list/${id}/edit$`));

    failLoading = false;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();

    await expect(page.getByRole('textbox', { name: 'ID', exact: true })).toHaveValue(id);
    await expect(
      page.getByRole('button', { name: /^External Entity #1 · Example Wallet Provider/ })
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /External Entity #2/ })).toHaveCount(0);
    await expect(alert).toHaveCount(0);
    // Retry left with the error card, so keyboard focus continues from the page heading.
    await expect(page.getByRole('heading', { name: 'Edit Trust List', level: 2 })).toBeFocused();
  });

  test('a failed key chain load is shown at the key chain select and loads again on Retry', async ({
    page,
  }) => {
    await signInWithTrustList(page);
    let failLoading = true;
    await page.route('**/api/key-chain', (route) =>
      failLoading && route.request().method() === 'GET'
        ? route.fulfill({ status: 500, json: { message: 'Internal server error' } })
        : route.fallback()
    );
    await page.goto(`/trust-list/${id}/edit`);

    const signingKeyChain = page.getByRole('combobox', { name: 'Signing Key Chain' });
    await expect(signingKeyChain).toBeVisible();
    await expect(page.getByText('Could not load key chains.')).toBeVisible();

    failLoading = false;
    await page.getByRole('button', { name: 'Retry loading key chains' }).click();

    await expect(page.getByText('Could not load key chains.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Retry loading key chains' })).toHaveCount(0);
    // The Retry button is gone, so focus moves to the select it was for.
    await expect(signingKeyChain).toBeFocused();
    await signingKeyChain.click();
    await expect(
      page.getByRole('option', { name: /Loaded on the edit page signing/ })
    ).toBeVisible();
  });

  test('an internal entity without key chains links to create them and loads them on Reload', async ({
    page,
  }) => {
    const token = await signInWithTrustList(page);
    await page.goto(`/trust-list/${id}/edit`);
    await page.getByRole('button', { name: 'Add Internal Entity' }).click();

    const noIssuer = page.getByText('No credential signing key chains. Create one in Keys.');
    await expect(noIssuer).toBeVisible();
    await expect(
      page.getByText('No status list or credential signing key chains. Create one in Keys.')
    ).toBeVisible();
    // A new tab, so the form keeps what was entered.
    const createIssuer = page.getByRole('link', {
      name: 'Create credential signing key chain (opens in a new tab)',
    });
    await expect(createIssuer).toHaveAttribute('href', '/keys/create?usage=attestation&from=form');
    await expect(createIssuer).toHaveAttribute('target', '_blank');
    await expect(
      page.getByRole('link', { name: 'Create status list key chain (opens in a new tab)' })
    ).toHaveAttribute('href', '/keys/create?usage=statusList&from=form');
    // With the entity named and addressed, Save points at the empty key chain selects.
    const ownIssuer = page.getByRole('region', { name: /Internal Entity #2/ });
    await ownIssuer.getByRole('textbox', { name: 'Entity Name' }).fill('Own Issuer');
    await ownIssuer.getByRole('textbox', { name: 'E-mail Address' }).fill('info@example.com');
    await ownIssuer.getByRole('textbox', { name: 'Website' }).fill('https://example.com/');
    const save = page.getByRole('button', { name: 'Save Changes' });
    await expect(save).not.toHaveAttribute('aria-busy', 'true');
    await save.click();
    const issuer = page.getByRole('combobox', { name: /^Issuer Key Chain/ });
    await expect(issuer).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`/trust-list/${id}/edit$`));

    // Created in the other tab.
    await createKeyChain(token, 'attestation', 'Own issuer');
    await createKeyChain(token, 'statusList', 'Own status list');
    await page.getByRole('button', { name: 'Reload key chains' }).click();

    await expect(noIssuer).toHaveCount(0);
    await expect(page.getByRole('link', { name: /^Create .* key chain/ })).toHaveCount(0);
    // The Reload button is gone, so focus moves to the first select it was for.
    await expect(issuer).toBeFocused();
    await issuer.click();
    await expect(page.getByRole('option', { name: /^Own issuer/ })).toBeVisible();
  });

  test('without status list key chains, the credential signing key chain also signs revocation', async ({
    page,
  }) => {
    const token = await signInWithTrustList(page);
    const keyChainId = await createKeyChain(token, 'attestation', 'Own issuer');
    await page.goto(`/trust-list/${id}/edit`);
    await page.getByRole('button', { name: 'Add Internal Entity' }).click();
    const entity = page.getByRole('region', { name: /Internal Entity #2/ });

    await entity.getByRole('combobox', { name: /^Issuer Key Chain/ }).click();
    await page.getByRole('option', { name: /^Own issuer/ }).click();
    // A click while the panel still closes would reopen it or hit its backdrop.
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(
      entity.getByText(
        'No status list key chains, so a credential signing key chain signs the status lists.'
      )
    ).toBeVisible();
    await entity.getByRole('combobox', { name: /^Revocation Key Chain/ }).click();
    await expect(page.getByRole('group', { name: 'Credential signing key chains' })).toBeVisible();
    await page.getByRole('option', { name: /^Own issuer/ }).click();
    await entity.getByRole('textbox', { name: 'Entity Name' }).fill('Own Issuer');
    await entity.getByRole('textbox', { name: 'E-mail Address' }).fill('info@example.com');
    await entity.getByRole('textbox', { name: 'Website' }).fill('https://example.com/');

    const save = page.getByRole('button', { name: 'Save Changes' });
    await expect(save).not.toHaveAttribute('aria-busy', 'true');
    await save.click();
    await expect(page).toHaveURL(new RegExp(`/trust-list/${id}$`));

    // The backend accepted it for revocation, and the stored list names it there.
    const stored = await fetch(`${resolvedE2EConfig.apiBaseUrl}/api/trust-list/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(stored.ok).toBe(true);
    const { entityConfig } = (await stored.json()) as {
      entityConfig: { type: string; issuerKeyChainId?: string; revocationKeyChainId?: string }[];
    };
    expect(entityConfig.find((entry) => entry.type === 'internal')).toMatchObject({
      issuerKeyChainId: keyChainId,
      revocationKeyChainId: keyChainId,
    });
  });

  test('Save opens the collapsed entity whose field keeps the trust list from saving', async ({
    page,
  }) => {
    await signInWithTrustList(page);
    let updates = 0;
    page.on('request', (request) => {
      if (request.method() === 'PUT' && request.url().endsWith(`/api/trust-list/${id}`)) updates++;
    });
    await page.goto(`/trust-list/${id}/edit`);
    const first = page.getByRole('region', { name: /External Entity #1/ });
    const name = first.getByRole('textbox', { name: 'Entity Name' });
    await name.fill('');
    // The new entity opens, which collapses the first one with its empty name.
    await page.getByRole('button', { name: 'Add Internal Entity' }).click();
    const firstHeader = page.getByRole('button', { name: /^External Entity #1/ });
    await expect(firstHeader).toHaveAttribute('aria-expanded', 'false');

    // Save is not disabled for an incomplete form: a click says what is missing, and where.
    const save = page.getByRole('button', { name: 'Save Changes' });
    await expect(save).toBeEnabled();
    await expect(save).not.toHaveAttribute('aria-busy', 'true');
    await save.click();

    await expect(name).toBeFocused();
    await expect(firstHeader).toHaveAttribute('aria-expanded', 'true');
    await expect(first.getByText('Entity name is required')).toBeVisible();
    await expect(
      page.getByText('Check the highlighted fields in External Entity #1, Internal Entity #2.')
    ).toBeVisible();
    // The new entity, collapsed now, says in its header that it needs a look too.
    await expect(page.getByRole('button', { name: /^Internal Entity #2/ })).toHaveAccessibleName(
      /Check the highlighted fields/
    );
    await expect(page).toHaveURL(new RegExp(`/trust-list/${id}/edit$`));
    expect(updates).toBe(0);
  });

  test('a DER file loaded as the issuer certificate is stored as PEM', async ({ page }) => {
    const token = await signInWithTrustList(page);
    const caPem = readFileSync(join(__dirname, 'fixtures', 'key-chain', 'ca-cert.pem'), 'utf8');
    const caDer = caPem.replaceAll(/-----[^-]+-----|\s/g, '');
    await page.goto(`/trust-list/${id}/edit`);
    const entity = page.getByRole('region', { name: /External Entity #1/ });
    const issuerCertificate = entity.getByRole('textbox', { name: /Issuer Certificate/ });

    await entity
      .locator('app-certificate-input')
      // `has` takes a locator from the page: it is matched inside each certificate input.
      .filter({ has: page.getByRole('textbox', { name: /Issuer Certificate/ }) })
      .locator('input[type="file"]')
      .setInputFiles({
        name: 'issuer.cer',
        mimeType: 'application/pkix-cert',
        buffer: Buffer.from(caDer, 'base64'),
      });
    await expect(issuerCertificate).toHaveValue(/^-----BEGIN CERTIFICATE-----\n/);

    const save = page.getByRole('button', { name: 'Save Changes' });
    await expect(save).not.toHaveAttribute('aria-busy', 'true');
    await save.click();
    await expect(page).toHaveURL(new RegExp(`/trust-list/${id}$`));

    const stored = await fetch(`${resolvedE2EConfig.apiBaseUrl}/api/trust-list/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(stored.ok).toBe(true);
    const { entityConfig } = (await stored.json()) as {
      entityConfig: { type: string; issuerCertPem?: string }[];
    };
    const external = entityConfig.find((entry) => entry.type === 'external');
    expect(external?.issuerCertPem).toMatch(/^-----BEGIN CERTIFICATE-----\n/);
    expect(external?.issuerCertPem?.replaceAll(/-----[^-]+-----|\s/g, '')).toBe(caDer);
  });

  test('Enter moves focus into an empty certificate field, where a paste goes', async ({
    page,
  }) => {
    await signInWithTrustList(page);
    await page.goto(`/trust-list/${id}/edit`);
    await page.getByRole('button', { name: 'Add External Entity' }).click();
    const second = page.getByRole('region', { name: /External Entity #2/ });
    const entityName = second.getByRole('textbox', { name: 'Entity Name' });
    await entityName.fill('Other Issuer');
    await second.getByRole('textbox', { name: 'E-mail Address' }).fill('info@example.com');
    await second.getByRole('textbox', { name: 'Website' }).fill('https://example.com/');
    await expect(page.getByRole('button', { name: 'Save Changes' })).not.toHaveAttribute(
      'aria-busy',
      'true'
    );
    // Enter submits the form as a click on Save does.
    await entityName.press('Enter');

    // The certificate field, named after its certificate, takes the focus.
    const issuerCertificate = second.getByRole('textbox', { name: /Issuer Certificate/ });
    await expect(issuerCertificate).toBeFocused();
    await expect(issuerCertificate).toHaveAttribute('aria-required', 'true');
    await expect(second.getByText('Enter or load the issuer certificate.')).toBeVisible();
    await page.keyboard.type('-----BEGIN CERTIFICATE-----');
    await expect(issuerCertificate).toHaveValue('-----BEGIN CERTIFICATE-----');
  });
});

test.describe('create page', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('without a trust list key chain, links to create one, and creates with it after Reload', async ({
    page,
  }) => {
    test.skip(
      !hasRootCredentials,
      'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
    );
    // A new tenant has no trust list key chain; the internal entity's key chains exist.
    // keys:manage creates key chains, so it gets the link to create one.
    const tenant = await createTenant('trust-list-signing', 'Trust List Signing', [
      'issuance:manage',
      'keys:manage',
    ]);
    await createKeyChain(tenant.token, 'attestation', 'Own issuer');
    await createKeyChain(tenant.token, 'statusList', 'Own status list');
    await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
    await page.goto('/trust-list/create');

    // Without a selection, a create signs with a trust list key chain of the tenant.
    const signing = page.getByRole('combobox', { name: /^Signing Key Chain/ });
    await expect(signing).toContainText('Any trust list key chain of the tenant');
    const noSigning = page.getByText('No trust list key chains. Create one in Keys.');
    await expect(noSigning).toBeVisible();
    // A new tab, so the form keeps what was entered.
    const create = page.getByRole('link', {
      name: 'Create trust list key chain (opens in a new tab)',
    });
    await expect(create).toHaveAttribute('href', '/keys/create?usage=trustList&from=form');
    await expect(create).toHaveAttribute('target', '_blank');

    await page.getByRole('textbox', { name: 'ID', exact: true }).fill('own-issuers');
    await fillTrustListScheme(page);
    await page.getByRole('button', { name: 'Add Internal Entity' }).click();
    const entity = page.getByRole('region', { name: /Internal Entity #1/ });
    await entity.getByRole('combobox', { name: /^Issuer Key Chain/ }).click();
    await page.getByRole('option', { name: /^Own issuer/ }).click();
    // A click while the panel still closes would reopen it or hit its backdrop.
    await expect(page.getByRole('listbox')).toBeHidden();
    await entity.getByRole('combobox', { name: /^Revocation Key Chain/ }).click();
    await page.getByRole('option', { name: /^Own status list/ }).click();
    await entity.getByRole('textbox', { name: 'Entity Name' }).fill('Own Issuer');
    await entity.getByRole('textbox', { name: 'E-mail Address' }).fill('info@example.com');
    await entity.getByRole('textbox', { name: 'Website' }).fill('https://example.com/');
    // Saving would fail without a trust list key chain, so Save points at the signing select
    // instead of sending the form.
    const save = page.getByRole('button', { name: 'Create Trust List' });
    await expect(save).not.toHaveAttribute('aria-busy', 'true');
    await save.click();
    await expect(signing).toBeFocused();
    await expect(page).toHaveURL(/\/trust-list\/create$/);

    // Created in the other tab.
    const keyChainId = await createKeyChain(tenant.token, 'trustList', 'Own trust list signing');
    await page.getByRole('button', { name: 'Reload key chains' }).click();

    await expect(noSigning).toHaveCount(0);
    await expect(create).toHaveCount(0);
    // The Reload button is gone, so focus moves to the select it was for.
    await expect(signing).toBeFocused();
    await expect(signing).toContainText('Any trust list key chain of the tenant');
    await save.click();
    await expect(page).toHaveURL(/\/trust-list\/own-issuers$/);

    const stored = await fetch(`${resolvedE2EConfig.apiBaseUrl}/api/trust-list/own-issuers`, {
      headers: { Authorization: `Bearer ${tenant.token}` },
    });
    expect(stored.ok, await stored.clone().text()).toBe(true);
    expect(((await stored.json()) as { keyChainId: string }).keyChainId).toBe(keyChainId);
  });

  test('a wallet providers list asks for the Annex E fields and publishes the wallet solution', async ({
    page,
  }) => {
    test.skip(
      !hasRootCredentials,
      'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
    );
    const tenant = await createTenant('trust-list-wallets', 'Trust List Wallets', [
      'issuance:manage',
      'keys:manage',
    ]);
    await createKeyChain(tenant.token, 'attestation', 'Wallet attester');
    await createKeyChain(tenant.token, 'statusList', 'Wallet status list');
    await createKeyChain(tenant.token, 'trustList', 'Wallet list signing');
    await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
    await page.goto('/trust-list/create');

    await page.getByRole('textbox', { name: 'ID', exact: true }).fill('wallets');
    await page.getByRole('combobox', { name: 'Profile' }).click();
    await page.getByRole('option', { name: /^Wallet providers/ }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    // Only an attestation providers list replaces its identifiers.
    await expect(page.getByRole('region', { name: 'Identifiers' })).toHaveCount(0);
    await fillTrustListScheme(page);
    // A legal notice instead of the policy URI, which the form then neither checks nor sends.
    const scheme = page.getByRole('region', { name: 'Scheme Information' });
    await scheme.getByRole('radio', { name: 'Legal notice text' }).check();
    await scheme.getByRole('textbox', { name: 'Legal Notice' }).fill('Example legal notice');
    await page.getByRole('button', { name: 'Add Internal Entity' }).click();
    const entity = page.getByRole('region', { name: /Internal Entity #1/ });
    await entity.getByRole('combobox', { name: /^Issuer Key Chain/ }).click();
    await page.getByRole('option', { name: /^Wallet attester/ }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    await entity.getByRole('combobox', { name: /^Revocation Key Chain/ }).click();
    await page.getByRole('option', { name: /^Wallet status list/ }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    await entity.getByRole('textbox', { name: 'Entity Name' }).fill('Example Wallet Provider');
    await entity.getByRole('textbox', { name: 'E-mail Address' }).fill('info@example.com');
    await entity.getByRole('textbox', { name: 'Website' }).fill('https://example.com/');

    // The wallet solution is the first field the profile still needs.
    const save = page.getByRole('button', { name: 'Create Trust List' });
    await expect(save).not.toHaveAttribute('aria-busy', 'true');
    await save.click();
    const solutionName = entity.getByRole('textbox', { name: 'Wallet Solution Name' });
    await expect(solutionName).toBeFocused();
    await expect(entity.getByText('Enter the name of the wallet solution.')).toBeVisible();
    await expect(page).toHaveURL(/\/trust-list\/create$/);

    await solutionName.fill('Example Wallet');
    await entity
      .getByRole('textbox', { name: 'Reference Number (URI)' })
      .fill('urn:example:wallet-solution:1');
    await entity
      .getByRole('textbox', { name: 'Information URI' })
      .fill('https://example.com/terms');
    await entity.getByRole('textbox', { name: 'Country' }).fill('DE');
    await entity.getByRole('textbox', { name: 'Telephone' }).fill('+49-30-1234567');
    await entity.getByRole('textbox', { name: 'Street Address' }).fill('Example Street 1');
    // The floating label of the empty select covers it, so open it from the keyboard.
    await entity.getByRole('combobox', { name: /^Member State/ }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('option', { name: 'DE', exact: true }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    await save.click();
    await expect(page).toHaveURL(/\/trust-list\/wallets$/);
    await expect(page.getByText('Wallet providers (ETSI TS 119 602 Annex E)')).toBeVisible();

    const stored = await fetch(`${resolvedE2EConfig.apiBaseUrl}/api/trust-list/wallets`, {
      headers: { Authorization: `Bearer ${tenant.token}` },
    });
    expect(stored.ok, await stored.clone().text()).toBe(true);
    const list = (await stored.json()) as {
      profile: string;
      scheme: Record<string, unknown>;
      entityConfig: { walletSolution?: object }[];
      data: { LoTE: { ListAndSchemeInformation: { LoTEType: string; SchemeName: object[] } } };
    };
    expect(list.profile).toBe('wallet-providers');
    expect(list.scheme).toMatchObject({ legalNotice: 'Example legal notice' });
    expect(list.scheme).not.toHaveProperty('policyUri');
    expect(list.entityConfig[0].walletSolution).toEqual({
      name: 'Example Wallet',
      uniqueIdentifier: 'urn:example:wallet-solution:1',
    });
    expect(list.data.LoTE.ListAndSchemeInformation.LoTEType).toBe(
      'http://uri.etsi.org/19602/LoTEType/EUWalletProvidersList'
    );
    expect(list.data.LoTE.ListAndSchemeInformation.SchemeName).toEqual([
      { lang: 'en', value: 'EU:E2E test scheme' },
    ]);
  });
});
