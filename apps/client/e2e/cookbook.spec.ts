import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { hasRootCredentials, resolvedE2EConfig } from './support/e2e-config';
import { createKeyChain as createKeyChainByApi } from './support/key-chains';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest } from './support/tenants';
import {
  acceptCredentialOffer,
  acceptPresentationAuthorizedOffer,
  type DeferredIssuance,
  type HolderCredential,
  presentCredential,
  startDeferredIssuance,
} from './support/wallet';
import { fillTrustListScheme } from './support/trust-lists';

// Walks the "Issue and verify" cookbook in the Web Client: chapter 2
// (apps/docs/docs/cookbooks/first-credential.md) and chapter 3
// (first-presentation.md), then "Issue after a PID presentation"
// (issue-after-pid.md). A headless wallet stands in for the phone. Keep the
// steps, labels and values in sync with the cookbooks.

test.use({ storageState: { cookies: [], origins: [] } });

// A new tenant per run, so the spec also passes against a reused dev backend
// and in parallel workers. Everything else uses the cookbook's shared values.
const tenantId = `membership-demo-${randomBytes(4).toString('hex')}`;
const vct = 'urn:example:membership:1';

function openNav(page: Page, item: string) {
  return page.locator('mat-sidenav').getByText(item, { exact: true }).click();
}

// The cookbook names icon buttons by their tooltip, as the recipe does; not all have an accessible name.
// Material switches update aria-checked after the click, so specs click them and
// then assert the state instead of using check().
function iconButton(page: Page, tooltip: string) {
  return page.locator(`button[mattooltip="${tooltip}"]`);
}

async function createKeyChain(page: Page, choices: string[], description: string) {
  await openNav(page, 'Keys');
  await page.locator('a[mattooltip="Create Key"]').click();
  for (const choice of choices) {
    await page.getByRole('radio', { name: choice }).check();
    await page.getByRole('button', { name: /^(Next|Configure Key)/ }).click();
  }
  await page.getByRole('textbox', { name: 'Description' }).fill(description);
  await page.getByRole('button', { name: 'Create Key Chain' }).click();
  await expect(page.getByRole('heading', { name: `Key Chain: ${description}` })).toBeVisible();
}

async function selectOption(page: Page, field: string, option: string | RegExp) {
  await page.getByRole('combobox', { name: field }).click();
  await page.getByRole('option', { name: option }).click();
}

/** The offer or request URI that the QR code on the session page encodes. */
async function scanQrCode(page: Page): Promise<string> {
  const link = page.locator('.uri-value a');
  await expect(link).toBeVisible();
  return (await link.getAttribute('href'))!;
}

test('issue and verify cookbook', async ({ page }) => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to run the cookbook as root.'
  );
  test.setTimeout(180_000);

  let holder: HolderCredential;

  await test.step('chapter 1, step 5: sign in as root', async () => {
    await loginWithClientCredentials(
      page,
      resolvedE2EConfig.rootClientId!,
      resolvedE2EConfig.rootClientSecret!
    );
  });

  await test.step('chapter 2, step 1: create a tenant for the recipe', async () => {
    await openNav(page, 'Tenants');
    await iconButton(page, 'Create New Tenant').click();
    await page.getByRole('textbox', { name: 'tenant ID' }).fill(tenantId);
    await page.getByRole('textbox', { name: 'Name' }).fill('Membership Demo');
    await page.getByRole('combobox', { name: 'Client Roles' }).click();
    for (const role of [
      'issuance:manage',
      'issuance:offer',
      'presentation:manage',
      'presentation:request',
    ]) {
      await page.getByRole('option', { name: role, exact: true }).click();
    }
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Create tenant' }).click();

    const dialog = page.getByRole('dialog', { name: 'Client Secret Generated' });
    await expect(dialog.getByText(`${tenantId}-admin`, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Login as this Client' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.getByRole('button', { name: 'Account menu' }).click();
    await expect(page.getByText(`Client ID: ${tenantId}-admin`)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('mat-sidenav').getByText('Credential Issuance')).toBeVisible();
    await expect(page.locator('mat-sidenav').getByText('Credential Verification')).toBeVisible();
  });

  await test.step('chapter 2, step 2: create the signing and access keys', async () => {
    await createKeyChain(
      page,
      ['Credential Signing (Attestation)', 'Key Chain with Root CA'],
      'Membership credential signing'
    );
    await createKeyChain(
      page,
      ['Access Certificate', 'Self-Signed Certificate'],
      'Membership verifier access'
    );
    await openNav(page, 'Keys');
    await expect(page.getByText('Membership credential signing')).toBeVisible();
    await expect(page.getByText('Membership verifier access')).toBeVisible();
  });

  await test.step('chapter 2, step 3: set up the issuer', async () => {
    await openNav(page, 'Issuer Settings');
    await page.getByRole('link', { name: 'Use guided setup' }).click();
    await expect(page.getByText('Step 1 of 4 · Identity')).toBeVisible();
    await page.getByRole('textbox', { name: 'Name' }).fill('Membership Demo');
    await selectOption(page, 'Locale', 'English');
    for (const step of ['Wallet access', 'Trust', 'Review']) {
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByText(`· ${step}`)).toBeVisible();
    }
    await page.getByRole('button', { name: 'Save settings' }).click();

    await expect(page).toHaveURL(/\/issuance-config$/);
    await expect(page.getByText('Membership Demo').first()).toBeVisible();
  });

  await test.step('chapter 2, step 4: define the membership credential', async () => {
    await openNav(page, 'Credential Configs');
    // The new tenant has none yet, so the list offers to create the first one.
    await expect(page.getByText('No credential configs yet.')).toBeVisible();
    await page.getByRole('link', { name: 'Create credential config' }).first().click();

    // Basics
    await page.getByRole('textbox', { name: 'Configuration ID' }).fill('membership');
    await page
      .getByRole('textbox', { name: 'Description' })
      .fill('Membership credential for the cookbook');
    await expect(page.getByRole('combobox', { name: 'Credential Format' })).toHaveText(
      /dc\+sd-jwt/
    );
    await page.getByText('No (Custom URI)').click();
    await page.getByRole('textbox', { name: 'VCT URI' }).fill(vct);
    await page.getByRole('button', { name: 'Continue' }).click();

    // Claims
    const claims = [
      { path: 'name', value: 'Max' },
      { path: 'member_id', value: 'M-001' },
    ];
    for (const [i, claim] of claims.entries()) {
      await page.getByRole('button', { name: 'Add Field' }).click();
      await page.getByRole('textbox', { name: 'Path' }).nth(i).fill(claim.path);
      await expect(page.getByRole('combobox', { name: 'Type' }).nth(i)).toHaveText('string');
      await page.getByRole('textbox', { name: 'Default Value' }).nth(i).fill(claim.value);
      const mandatory = page.getByRole('switch', { name: 'Mandatory' }).nth(i);
      await mandatory.click();
      await expect(mandatory).toBeChecked();
      await expect(
        page.getByRole('switch', { name: 'Selectively Disclosable' }).nth(i)
      ).toBeChecked();
    }
    await page.getByRole('button', { name: 'Continue' }).click();

    // Appearance
    await page.getByRole('textbox', { name: 'Display Name' }).fill('Membership');
    await page.getByRole('textbox', { name: 'Description' }).fill('Example membership card');
    await expect(page.getByRole('combobox', { name: 'Locale' })).toHaveText('English');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Settings
    await page.getByRole('button', { name: 'Signing, lifetime and trust' }).click();
    await selectOption(page, 'Signing Key Chain', /Membership credential signing/);
    await selectOption(page, 'Credential Lifetime', '1 day');
    await expect(page.getByRole('combobox', { name: 'SD-JWT Trust Format' })).toHaveText(/x5c/);
    await page.getByRole('button', { name: 'Credential Features' }).click();
    await expect(page.getByRole('switch', { name: /Key Binding/ })).toBeChecked();
    const statusManagement = page.getByRole('switch', { name: /Status Management/ });
    await statusManagement.click();
    await expect(statusManagement).not.toBeChecked();
    await page.getByRole('combobox', { name: 'Supported Proof Types' }).click();
    await page.getByRole('option', { name: 'Attestation (preferred)' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('combobox', { name: 'Supported Proof Types' })).toHaveText('JWT');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Review
    await page.getByRole('button', { name: 'Create Configuration' }).click();
    await expect(page).toHaveURL(/\/credential-config\/membership$/);
    await expect(page.locator('code.id-badge')).toHaveText('membership');
  });

  await test.step('chapter 2, step 5: send an offer to the wallet', async () => {
    await openNav(page, 'New Issuance');
    await page.getByRole('radio', { name: /Pre-Authorized Code/ }).check();
    await page.getByRole('button', { name: 'Next' }).click();
    // The tenant's only credential type is preselected.
    const selectedConfigs = page.getByRole('grid', { name: 'Selected credential configs' });
    await expect(selectedConfigs.getByRole('row')).toHaveCount(1);
    await expect(selectedConfigs.getByRole('row', { name: 'membership' })).toBeVisible();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Use Pre-configured Default Values' }).click();
    await expect(page.getByRole('textbox', { name: 'name' })).toHaveValue('Max');
    await expect(page.getByRole('textbox', { name: 'member_id' })).toHaveValue('M-001');
    await expect(page.getByRole('textbox', { name: 'Transaction Code (Optional)' })).toHaveValue(
      ''
    );
    await page.getByRole('button', { name: 'Generate Offer' }).click();
    await expect(page).toHaveURL(/\/session-management\/[^/]+$/);
    await expect(page.getByText('Issuance Offer QR Code')).toBeVisible();

    holder = await acceptCredentialOffer(await scanQrCode(page));
    expect(holder.claims).toMatchObject({ vct, name: 'Max', member_id: 'M-001' });
    await expect(page.locator('.hero .status-badge')).toHaveText(/Fetched|Completed/);
  });

  await test.step('chapter 3, step 1: create the keys for the trust list', async () => {
    await createKeyChain(page, ['Trust List Signing'], 'Membership trust list signing');
    await createKeyChain(
      page,
      ['Status List Signing', 'Key Chain with Root CA'],
      'Membership status list signing'
    );
    await openNav(page, 'Keys');
    await expect(page.getByText('Membership trust list signing')).toBeVisible();
    await expect(page.getByText('Membership status list signing')).toBeVisible();
  });

  await test.step('chapter 3, step 2: publish the trust list', async () => {
    await openNav(page, 'Trust Lists');
    await iconButton(page, 'Create new Trust List').click();
    await page.getByRole('textbox', { name: 'ID', exact: true }).fill('membership-issuers');
    await page
      .getByRole('textbox', { name: 'Description' })
      .fill('Issuers accepted for membership checks');
    await selectOption(page, 'Signing Key Chain', /Membership trust list signing/);
    // A list of attestation providers is the default profile.
    await expect(page.getByRole('combobox', { name: 'Profile' })).toHaveText(
      'Attestation (EAA) providers'
    );
    await fillTrustListScheme(page);
    await page.getByRole('button', { name: 'Add Internal Entity' }).click();
    await selectOption(page, 'Issuer Key Chain', /Membership credential signing/);
    await selectOption(page, 'Revocation Key Chain', /Membership status list signing/);
    const entity = page.getByRole('region', { name: /Internal Entity #1/ });
    await entity.getByRole('textbox', { name: 'Entity Name' }).fill('Membership Demo');
    await entity.getByRole('textbox', { name: 'E-mail Address' }).fill('info@membership.example');
    await entity.getByRole('textbox', { name: 'Website' }).fill('https://membership.example/');
    await page.getByRole('button', { name: 'Create Trust List' }).click();
    // Saving opens the trust list's page.
    await expect(page).toHaveURL(/\/trust-list\/membership-issuers$/);
    const trustListUrl = `${resolvedE2EConfig.apiBaseUrl}/issuers/${tenantId}/trust-list/membership-issuers`;
    await expect(page.getByRole('textbox', { name: 'Trust List URL' })).toHaveValue(trustListUrl);
    // The URL serves the signed trust list JWT.
    const trustList = await fetch(trustListUrl);
    expect(trustList.status).toBe(200);
    expect(await trustList.text()).toMatch(/^eyJ/);
  });

  await test.step('chapter 3, steps 3 and 4: define the verification request', async () => {
    await openNav(page, 'Verification Configs');
    // The header and the empty state both offer it.
    await page.getByRole('link', { name: 'Create config', exact: true }).first().click();

    // 1. Name
    await page.getByRole('textbox', { name: 'ID', exact: true }).fill('membership-check');
    await page
      .getByRole('textbox', { name: 'Description' })
      .fill('Verify a membership name and ID');
    await page.getByRole('button', { name: 'Continue' }).click();

    // 2. Credentials
    await page.getByRole('button', { name: 'Add credential' }).click();
    await page.getByRole('textbox', { name: 'Query ID' }).fill('membership');
    await expect(page.getByRole('combobox', { name: 'Credential format' })).toHaveText('SD-JWT VC');
    await page.getByRole('combobox', { name: 'Credential type (VCT)' }).fill(vct);
    await page.getByRole('combobox', { name: 'Claim path' }).fill('name');
    await page.getByRole('button', { name: 'Add claim' }).click();
    await page.getByRole('combobox', { name: 'Claim path' }).nth(1).fill('member_id');
    await page.getByRole('button', { name: 'Issuer trust' }).click();
    await page.getByRole('button', { name: 'Add managed trust list' }).click();
    await selectOption(page, 'Managed trust list', /\(membership-issuers\)/);
    await expect(page.getByRole('combobox', { name: 'Which credentials are needed?' })).toHaveText(
      'Require all selected credentials'
    );
    await page.getByRole('button', { name: 'Continue' }).click();

    // 3. Settings
    await expect(page.getByRole('spinbutton', { name: 'Lifetime of the request' })).toHaveValue(
      '300'
    );
    await expect(
      page.getByRole('combobox', { name: 'Status and revocation check mode' })
    ).toHaveText(/Strict/);
    await selectOption(page, 'Access Key Chain (optional)', /Membership verifier access/);
    await page.getByRole('button', { name: 'Continue' }).click();

    // 4. Review
    await expect(page.getByText('name', { exact: true })).toBeVisible();
    await expect(page.getByText('member_id', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Create Verification Config' }).click();
    await expect(page).toHaveURL(/\/presentation-config\/membership-check$/);
    await openNav(page, 'Verification Configs');
    await expect(page.getByText('membership-check', { exact: true })).toBeVisible();
  });

  await test.step('chapter 3, step 5: generate and approve a request', async () => {
    await openNav(page, 'New Verification');
    await selectOption(page, 'Verification Config', 'membership-check');
    await page.getByRole('button', { name: 'Generate Request' }).click();
    await expect(page).toHaveURL(/\/session-management\/[^/]+$/);
    await expect(page.getByText('Verification Request QR Code')).toBeVisible();

    const response = await presentCredential(await scanQrCode(page), holder);
    expect(response.status, await response.text()).toBe(200);
  });

  await test.step('chapter 3, step 6: inspect the verified session', async () => {
    await expect(page.locator('.hero .status-badge')).toHaveText('Completed');
    await expect(page.getByRole('heading', { name: 'Verification succeeded' })).toBeVisible();
    const presented = page.locator('.presented-card');
    await expect(presented.getByRole('heading', { name: /membership/ })).toBeVisible();
    await expect(presented.getByRole('row', { name: 'name Max' })).toBeVisible();
    await expect(presented.getByRole('row', { name: 'member_id M-001' })).toBeVisible();
  });

  // "Issue after a PID presentation" (issue-after-pid.md), with the membership
  // credential as the presented credential. The attribute provider runs in
  // this process on plain HTTP, which only the build-mode backend
  // (start-backend.mjs) allows; a dev backend would refuse to call it.
  if (!resolvedE2EConfig.useBuild) {
    test.info().annotations.push({
      type: 'skipped part',
      description: 'Issue after a PID presentation needs E2E_USE_BUILD=true.',
    });
    return;
  }
  const presentedToProvider: unknown[] = [];
  const provider = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (req.headers['x-api-key'] !== 'change-me') {
        res.writeHead(401).end();
        return;
      }
      let request;
      try {
        request = JSON.parse(body);
      } catch {
        res.writeHead(400).end();
        return;
      }
      const { session, credential_configuration_id, credentials } = request;
      presentedToProvider.push(credentials);
      const presented = credentials?.find((entry: { id: string }) => entry.id === 'membership')
        ?.values?.[0];
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          session,
          [credential_configuration_id]: {
            name: presented?.name,
            member_id: presented?.member_id,
            tier: 'gold',
          },
        })
      );
    });
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const providerPort = (provider.address() as AddressInfo).port;

  try {
    await test.step('issue after PID, step 1: define the member pass', async () => {
      await openNav(page, 'Credential Configs');
      await page.getByRole('link', { name: 'Create credential config' }).first().click();
      await page.getByRole('textbox', { name: 'Configuration ID' }).fill('member-pass');
      await page
        .getByRole('textbox', { name: 'Description' })
        .fill('Member pass issued after a presentation');
      await page.getByText('No (Custom URI)').click();
      await page.getByRole('textbox', { name: 'VCT URI' }).fill('urn:example:member-pass:1');
      await page.getByRole('button', { name: 'Continue' }).click();

      for (const [i, path] of ['name', 'member_id', 'tier'].entries()) {
        await page.getByRole('button', { name: 'Add Field' }).click();
        await page.getByRole('textbox', { name: 'Path' }).nth(i).fill(path);
        const mandatory = page.getByRole('switch', { name: 'Mandatory' }).nth(i);
        await mandatory.click();
        await expect(mandatory).toBeChecked();
        await expect(
          page.getByRole('switch', { name: 'Selectively Disclosable' }).nth(i)
        ).toBeChecked();
      }
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('textbox', { name: 'Display Name' }).fill('Member pass');
      await page.getByRole('button', { name: 'Continue' }).click();

      await page.getByRole('button', { name: 'Signing, lifetime and trust' }).click();
      await selectOption(page, 'Signing Key Chain', /Membership credential signing/);
      await selectOption(page, 'Credential Lifetime', '1 day');
      await page.getByRole('button', { name: 'Credential Features' }).click();
      await expect(page.getByRole('switch', { name: /Key Binding/ })).toBeChecked();
      const statusManagement = page.getByRole('switch', { name: /Status Management/ });
      await statusManagement.click();
      await expect(statusManagement).not.toBeChecked();
      await page.getByRole('combobox', { name: 'Supported Proof Types' }).click();
      await page.getByRole('option', { name: 'Attestation (preferred)' }).click();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('combobox', { name: 'Supported Proof Types' })).toHaveText('JWT');
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('button', { name: 'Create Configuration' }).click();
      await expect(page).toHaveURL(/\/credential-config\/member-pass$/);
    });

    await test.step('issue after PID, step 2: add the oid4vp authorization server', async () => {
      await openNav(page, 'Issuer Settings');
      await page.getByRole('button', { name: 'Edit' }).click();
      await page.getByRole('tab', { name: /Wallet access/ }).click();
      await page.getByRole('button', { name: 'Add Authorization Server' }).click();
      // The new entry, after the built-in server; its title follows the label typed below.
      const server = page.locator('mat-expansion-panel').filter({
        has: page.getByRole('button', { name: 'Remove authorization server 2' }),
      });
      await server.getByRole('textbox', { name: 'ID', exact: true }).fill('member-login');
      await server.getByRole('textbox', { name: 'Label' }).fill('Membership presentation');
      await expect(server.getByRole('combobox', { name: 'Type' })).toHaveText('OID4VP');
      const dpop = server.getByRole('switch', { name: 'Require DPoP' });
      await dpop.click();
      await expect(dpop).toBeChecked();
      await server.getByRole('combobox', { name: 'Verification Config ID' }).click();
      await page.getByRole('option', { name: 'membership-check' }).click();
      await page.getByRole('button', { name: 'Save settings' }).click();
      await expect(page).toHaveURL(/\/issuance-config$/);

      const metadata = await fetch(
        `${resolvedE2EConfig.apiBaseUrl}/.well-known/oauth-authorization-server/issuers/${tenantId}/authorization-servers/member-login`
      );
      expect(metadata.status).toBe(200);
      expect(await metadata.json()).toMatchObject({
        issuer: `${resolvedE2EConfig.apiBaseUrl}/issuers/${tenantId}/authorization-servers/member-login`,
        pushed_authorization_request_endpoint: `${resolvedE2EConfig.apiBaseUrl}/issuers/${tenantId}/authorization-servers/member-login/par`,
        code_challenge_methods_supported: ['S256'],
      });
    });

    await test.step('issue after PID, step 3: register the attribute provider', async () => {
      await openNav(page, 'Attribute Providers');
      await page.getByRole('link', { name: 'Create attribute provider' }).first().click();
      await page.getByRole('textbox', { name: 'ID' }).fill('member-pass-directory');
      await page.getByRole('textbox', { name: 'Name' }).fill('Member pass directory');
      await page
        .getByRole('textbox', { name: 'URL' })
        .fill(`http://127.0.0.1:${providerPort}/claims`);
      await selectOption(page, 'Auth Type', 'API Key');
      await page.getByRole('textbox', { name: 'Header Name' }).fill('x-api-key');
      await page.getByRole('textbox', { name: 'Header Value' }).fill('change-me');
      await page.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(page.getByText('Member pass directory').first()).toBeVisible();
    });

    let offerUri = '';
    await test.step('issue after PID, step 4: send an authorization-code offer', async () => {
      await openNav(page, 'New Issuance');
      await page.getByRole('radio', { name: /Authorization Code \(External AS\)/ }).check();
      await page.getByRole('button', { name: 'Next' }).click();
      await selectOption(page, 'Credential Config IDs', 'member-pass');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Next' }).click();
      await selectOption(page, 'Authorization Server', 'Membership presentation');
      await selectOption(page, 'Attribute Provider', 'member-pass-directory');
      await page.getByRole('button', { name: 'Generate Offer' }).click();
      await expect(page).toHaveURL(/\/session-management\/[^/]+$/);
      offerUri = await scanQrCode(page);
    });

    await test.step('issue after PID, step 5: present and receive the credential', async () => {
      const pass = await acceptPresentationAuthorizedOffer(offerUri, holder);
      expect(pass.claims).toMatchObject({
        vct: 'urn:example:member-pass:1',
        name: 'Max',
        member_id: 'M-001',
        tier: 'gold',
      });
      expect(presentedToProvider).toEqual([
        [
          expect.objectContaining({
            id: 'membership',
            values: [expect.objectContaining({ name: 'Max', member_id: 'M-001' })],
          }),
        ],
      ]);
      await expect(page.locator('.hero .status-badge')).toHaveText(/Fetched|Completed/);

      // Both presentations of membership-check, chapter 3's and this one, completed.
      await openNav(page, 'All Sessions');
      const presentations = page.getByRole('row').filter({ hasText: 'Verification' });
      await expect(presentations).toHaveCount(2);
      await expect(presentations.filter({ hasText: 'Completed' })).toHaveCount(2);
    });
  } finally {
    provider.close();
  }
});

// Walks "Issue a credential after a review" (apps/docs/docs/cookbooks/issue-after-review.md).
// The tenant and configuration of "Issue and verify" chapters 1 and 2 come from the API.
test('issue after review cookbook', async ({ page }) => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  test.setTimeout(120_000);

  const tenant = await createTenant('membership-demo', 'Membership Demo', ['tenant:admin']);
  const issuer = await tenantRequest(tenant, 'POST', '/issuer/config', {
    display: [{ name: 'Membership Demo', locale: 'en' }],
  });
  expect(issuer.ok, await issuer.clone().text()).toBe(true);
  const signing = await createKeyChainByApi(
    tenant.token,
    'attestation',
    'Membership credential signing'
  );
  const config = await tenantRequest(tenant, 'POST', '/issuer/credentials', {
    id: 'membership',
    vct,
    keyChainId: signing,
    keyBinding: true,
    config: {
      format: 'dc+sd-jwt',
      display: [{ name: 'Membership', description: 'Example membership card', locale: 'en' }],
    },
    fields: [
      { path: ['name'], type: 'string', defaultValue: 'Max' },
      { path: ['member_id'], type: 'string', defaultValue: 'M-001' },
    ],
  });
  expect(config.status, await config.clone().text()).toBe(201);
  const approverId = `${tenant.id}-approver`;
  let approverSecret = '';

  const switchTo = async (clientId: string, clientSecret: string) => {
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: /Logout/ }).click();
    await expect(page).toHaveURL(/\/login/);
    await loginWithClientCredentials(page, clientId, clientSecret);
  };
  const sendOffer = async () => {
    await openNav(page, 'New Issuance');
    await page.getByRole('radio', { name: /Pre-Authorized Code/ }).check();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(
      page
        .getByRole('grid', { name: 'Selected credential configs' })
        .getByRole('row', { name: 'membership' })
    ).toBeVisible();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Use Pre-configured Default Values' }).click();
    await expect(page.getByRole('textbox', { name: 'member_id' })).toHaveValue('M-001');
    await page.getByRole('button', { name: 'Generate Offer' }).click();
    await expect(page.getByText('Issuance Offer QR Code')).toBeVisible();
    return startDeferredIssuance(await scanQrCode(page));
  };
  const openTransaction = async (transactionId: string) => {
    await openNav(page, 'Deferred Issuance');
    const row = page.getByRole('row').filter({ hasText: transactionId });
    await expect(row).toContainText('Waiting for approval');
    await expect(row).toContainText('0 of 1');
    await row.getByRole('link').click();
  };

  await test.step('step 1: require approval', async () => {
    await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
    await openNav(page, 'Credential Configs');
    await page.getByRole('link', { name: 'membership', exact: true }).click();
    const edit = page.getByRole('button', { name: 'Edit', exact: true });
    await expect(edit).not.toHaveAttribute('aria-busy', 'true');
    await edit.click();
    await expect(page).toHaveURL(/\/credential-config\/membership\/edit$/);
    await page.getByRole('tab', { name: /Settings/ }).click();
    await page.getByRole('button', { name: 'Credential Features' }).click();
    const approval = page.getByRole('switch', { name: /^Require Approval/ });
    await approval.click();
    await expect(approval).toBeChecked();
    await expect(page.getByRole('switch', { name: /^Four Eyes/ })).not.toBeChecked();
    await page.getByRole('button', { name: 'Save Configuration' }).click();
    await expect(page).toHaveURL(/\/credential-config\/membership$/);
    await page.getByRole('tab', { name: 'Business Logic' }).click();
    await expect(
      page.getByText('A person approves every credential before it is issued')
    ).toBeVisible();
  });

  await test.step("step 2: create the reviewer's client", async () => {
    await openNav(page, 'API Clients');
    await page.getByRole('link', { name: 'Create client' }).first().click();
    await page.getByRole('textbox', { name: 'Client ID' }).fill(approverId);
    await expect(page.getByRole('radio', { name: 'Generate a secret' })).toBeChecked();
    await page.getByRole('combobox', { name: 'Roles' }).click();
    await page.getByRole('option', { name: 'issuance:approve', exact: true }).click();
    await page.keyboard.press('Escape');
    const create = page.getByRole('button', { name: 'Create Client' });
    await expect(create).not.toHaveAttribute('aria-busy', 'true');
    await create.click();
    const dialog = page.getByRole('dialog', { name: 'Client Secret Generated' });
    approverSecret = (await dialog.locator('code.secret').textContent())!.trim();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('row').filter({ hasText: approverId })).toContainText(
      'issuance:approve'
    );
  });

  let wallet: DeferredIssuance;
  await test.step('step 3: send an offer and accept it', async () => {
    wallet = await sendOffer();
    expect(await wallet.poll()).toEqual({ status: 'pending' });
    await openTransaction(wallet.transactionId);
  });

  await test.step('step 4: review and approve', async () => {
    await switchTo(approverId, approverSecret);
    const nav = page.locator('mat-sidenav');
    await expect(nav.getByText('Deferred Issuance', { exact: true })).toBeVisible();
    await expect(nav.getByText('New Issuance', { exact: true })).toHaveCount(0);
    await openTransaction(wallet.transactionId);
    await expect(page.getByTestId('deferred-claims')).toContainText('"name": "Max"');
    await expect(page.getByTestId('deferred-claims')).toContainText('"member_id": "M-001"');
    await expect(page.getByTestId('deferred-digest')).not.toBeEmpty();
    for (const [check, outcome] of [
      ['Key proof', 'Verified'],
      ['Key attestation', 'None'],
      ['Wallet attestation', 'None'],
      ['Presentation (for example a PID)', 'None'],
    ]) {
      await expect(
        page.locator('.detail').filter({ has: page.getByText(check, { exact: true }) })
      ).toContainText(outcome);
    }
    await expect(page.getByText('One person approves')).toBeVisible();
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByTestId('deferred-status')).toHaveText('Issued, not yet fetched');
    await expect(page.getByRole('list', { name: 'Approvals given' })).toContainText(
      `API client ${approverId} approved on`
    );
  });

  await test.step('step 5: receive the credential', async () => {
    const result = await wallet.poll();
    expect(result.status).toBe('issued');
    expect(result.status === 'issued' && result.claims).toMatchObject({
      vct,
      name: 'Max',
      member_id: 'M-001',
    });
    await page.reload();
    await expect(page.getByTestId('deferred-status')).toHaveText('Fetched by the wallet');
    expect(await wallet.poll()).toMatchObject({
      status: 'denied',
      error: 'invalid_transaction_id',
    });
  });

  await test.step('step 6: reject a request', async () => {
    await switchTo(tenant.clientId, tenant.clientSecret);
    const second = await sendOffer();
    await switchTo(approverId, approverSecret);
    await openTransaction(second.transactionId);
    await page.getByRole('combobox', { name: 'Reason for rejecting' }).click();
    await page.getByRole('option', { name: 'Attributes not verified' }).click();
    await page
      .getByLabel('Explanation (optional)')
      .fill('Membership number not found in the register');
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Reject' }).click();
    await expect(page.getByTestId('deferred-status')).toHaveText('Rejected');
    await expect(page.getByTestId('deferred-rejection-reason')).toHaveText(
      'Attributes not verified'
    );
    await expect(page.getByText('Membership number not found in the register')).toBeVisible();

    expect(await second.poll()).toEqual({
      status: 'denied',
      error: 'credential_request_denied',
      description: 'The attributes could not be verified',
    });

    await page.getByRole('link', { name: 'Back to Deferred Issuance' }).click();
    await page.getByRole('combobox', { name: 'Show' }).click();
    await page.getByRole('option', { name: 'Rejected' }).click();
    await expect(page.getByRole('row').filter({ hasText: second.transactionId })).toContainText(
      'Rejected'
    );
  });
});
