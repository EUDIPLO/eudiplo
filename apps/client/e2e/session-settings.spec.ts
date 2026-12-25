import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { hasRootCredentials, resolvedE2EConfig } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest } from './support/tenants';

// Saves the Session Settings of a tenant in a browser, says to a caller without tenant:admin
// that a shorter TTL needs that role, and checks that Enter in a field of a
// file-managed tenant's settings sends nothing: the form is locked by the click guard on Save,
// which an implicit submission also passes through.

/** Collects the writes of the Session Settings page. */
function recordSettingsWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().endsWith('/api/session-config')) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  return writes;
}

test.describe('a tenant of its own', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('saves a TTL from a preset and a cleanup mode', async ({ page }) => {
    test.skip(
      !hasRootCredentials,
      'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
    );
    const tenant = await createTenant('session-settings', 'Session Settings', [
      'presentation:manage',
    ]);
    await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
    await page.goto('/session-management/config');
    await expect(page.getByRole('heading', { name: 'Session Settings', level: 1 })).toBeVisible();
    await expect(page.getByText('This tenant already follows the global defaults.')).toBeVisible();

    const ttl = page.getByRole('spinbutton', { name: 'TTL in seconds' });
    const preset = page.getByRole('group', { name: 'TTL presets' });
    await preset.getByRole('button', { name: '24 hours' }).click();
    await expect(ttl).toHaveValue('86400');
    await expect(preset.getByRole('button', { name: '24 hours' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(preset.getByRole('button', { name: 'Use default' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    await page.getByRole('combobox', { name: 'Cleanup mode' }).click();
    await page.getByRole('option', { name: /^Anonymize/ }).click();
    await expect(page.getByText('Unsaved changes')).toBeVisible();

    const writes = recordSettingsWrites(page);
    const save = page.getByRole('button', { name: 'Save Configuration' });
    await expect(save).not.toHaveAttribute('aria-busy', 'true');
    await save.click();
    await expect(page.getByText('Session configuration saved successfully')).toBeVisible();
    expect(writes).toHaveLength(1);

    const inEffect = page.getByRole('region', { name: 'In effect' });
    await expect(inEffect.getByText('1 day', { exact: true })).toBeVisible();
    await expect(inEffect.getByText('Anonymize', { exact: true })).toBeVisible();
    await expect(page.getByText('No changes')).toBeVisible();

    const stored = await tenantRequest(tenant, 'GET', '/session-config');
    expect(await stored.json()).toMatchObject({ ttlSeconds: 86400, cleanupMode: 'anonymize' });

    // Enter in a field saves too, as the locked test below relies on.
    await ttl.fill('604800');
    await ttl.press('Enter');
    await expect(inEffect.getByText('7 days', { exact: true })).toBeVisible();
    expect(writes).toHaveLength(2);

    // Keeping sessions for a shorter time removes data sooner, which a manage role of one side
    // may not decide. The page says so above the form and, once the value is shorter than the
    // TTL in effect, under the field; Save then sends nothing and the stored TTL stays.
    await expect(
      page.getByRole('status').filter({ hasText: 'Your role can keep data longer' })
    ).toContainText('need the tenant:admin role');
    await ttl.fill('3600');
    await expect(ttl).toHaveAccessibleDescription(
      /Shorter than the 7 days in effect, so saving it needs the tenant:admin role\./
    );
    await ttl.press('Enter');
    await expect(
      page.getByText(
        'Not saved: the change to the session TTL removes data sooner than the settings in effect. Removing data sooner needs the tenant:admin role',
        { exact: false }
      )
    ).toBeVisible();
    expect(writes).toHaveLength(2);
    await expect(ttl).toBeFocused();
    await expect(inEffect.getByText('7 days', { exact: true })).toBeVisible();
    const kept = await tenantRequest(tenant, 'GET', '/session-config');
    expect(await kept.json()).toMatchObject({ ttlSeconds: 604800 });

    // The page judges as the backend does: what it refuses to send, the backend refuses too,
    // for each period, and what it lets through is stored.
    for (const [setting, hint] of [
      ['evidenceRetentionSeconds', 'Shorter than the 7 days in effect'],
      ['logRetentionSeconds', 'Logs are now kept until their session is deleted'],
    ] as const) {
      const field = page.locator(`input[formcontrolname="${setting}"]`);
      await field.fill('3600');
      await expect(field).toHaveAccessibleDescription(new RegExp(hint));
      await field.fill('');
    }
    for (const setting of ['ttlSeconds', 'evidenceRetentionSeconds', 'logRetentionSeconds']) {
      const refused = await tenantRequest(tenant, 'PUT', '/session-config', { [setting]: 3600 });
      expect(refused.status, setting).toBe(403);
      expect(await refused.json(), setting).toMatchObject({
        code: 'RETENTION_SHORTENED',
        settings: expect.arrayContaining([setting]),
      });
    }

    // A reload shows what was saved.
    await page.reload();
    await expect(ttl).toHaveValue('604800');
    await expect(page.getByRole('combobox', { name: 'Cleanup mode' })).toHaveText(/Anonymize/);
  });
});

test('Enter in a field of a file-managed tenant sends nothing', async ({ page }) => {
  // Build mode imports the demo tenant from files and signs in with its
  // test-client, which has the manage roles but not tenant:admin.
  test.skip(!resolvedE2EConfig.useBuild, 'Needs the demo tenant and test-client (E2E_USE_BUILD).');

  await page.goto('/session-management/config');
  await expect(page.getByText('Managed by a configuration bundle')).toBeVisible();
  const save = page.getByRole('button', { name: 'Save Configuration' });
  await expect(save).toHaveAttribute('aria-disabled', 'true');

  const ttl = page.getByRole('spinbutton', { name: 'TTL in seconds' });
  await ttl.fill('7200');
  const sent = page.waitForRequest(
    (request) => request.method() !== 'GET' && request.url().endsWith('/api/session-config'),
    { timeout: 2_000 }
  );
  await ttl.press('Enter');
  // No write within two seconds.
  await expect(sent).rejects.toThrow();
  await expect(page.getByText('Session configuration saved successfully')).toHaveCount(0);
  await expect(page.getByText('Unsaved changes')).toBeVisible();
});
