import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest } from './support/tenants';

// Reset to Defaults in Session Settings: it names the stored TTL and cleanup mode it removes,
// sends nothing when declined, and after the reset the tenant follows the global defaults.
// For a caller without tenant:admin the backend refuses a reset to a default that removes data
// sooner: the page says so before, words the refusal, and keeps the stored settings.

test.use({ storageState: { cookies: [], origins: [] } });

/** Records the requests that change the session settings. */
function recordSettingsWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().endsWith('/api/session-config')) {
      writes.push(request.method());
    }
  });
  return writes;
}

test('resets stored session settings to the global defaults after asking', async ({ page }) => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  // tenant:admin: the default cleanup mode removes more than the stored "anonymize" keeps.
  const tenant = await createTenant('session-reset', 'Session Reset', ['tenant:admin']);
  const stored = await tenantRequest(tenant, 'PUT', '/session-config', {
    ttlSeconds: 86_400,
    cleanupMode: 'anonymize',
  });
  expect(stored.ok, await stored.clone().text()).toBe(true);

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/session-management/config');
  await expect(page.getByRole('heading', { name: 'Session Settings', level: 1 })).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'TTL in seconds' })).toHaveValue('86400');
  const writes = recordSettingsWrites(page);
  const reset = page.getByRole('button', { name: 'Reset to Defaults' });
  await expect(reset).not.toHaveAttribute('aria-disabled', 'true');
  await expect(reset).not.toHaveAttribute('aria-busy', 'true');

  // Declined: nothing is sent and the stored values stay.
  const declined = page.waitForEvent('dialog');
  const firstClick = reset.click();
  const question = await declined;
  expect(question.message()).toMatch(
    /^Reset the session settings to the global defaults of this instance\? This removes the TTL of .+ and the cleanup mode "Anonymize"\./
  );
  expect(question.message()).toContain('This cannot be undone.');
  await question.dismiss();
  await firstClick;
  expect(writes).toEqual([]);
  await expect(page.getByRole('spinbutton', { name: 'TTL in seconds' })).toHaveValue('86400');

  page.once('dialog', (dialog) => void dialog.accept());
  await reset.click();
  await expect(page.getByText('Session configuration reset to defaults')).toBeVisible();
  expect(writes).toEqual(['DELETE']);
  await expect(page.getByText('This tenant already follows the global defaults.')).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'TTL in seconds' })).toHaveValue('');
  // Nothing is stored any more, so Reset to Defaults has nothing to reset.
  await expect(reset).toHaveAttribute('aria-disabled', 'true');

  // Without stored settings the backend answers without a body.
  const after = await tenantRequest(tenant, 'GET', '/session-config');
  expect(after.ok).toBe(true);
  const body = await after.text();
  const config = (body ? JSON.parse(body) : {}) as {
    ttlSeconds?: number | null;
    cleanupMode?: string | null;
  };
  expect(config.ttlSeconds ?? null).toBeNull();
  expect(config.cleanupMode ?? null).toBeNull();
});

test('tells a caller without tenant:admin that a reset to a shorter default is refused', async ({
  page,
}) => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  // presentation:manage may store "anonymize", which keeps more than the default mode does:
  // the backend under test deletes sessions (SESSION_CLEANUP_MODE is unset or "full"), as the
  // test above expects too.
  const tenant = await createTenant('session-reset-role', 'Session Reset Role', [
    'presentation:manage',
  ]);
  const stored = await tenantRequest(tenant, 'PUT', '/session-config', {
    cleanupMode: 'anonymize',
  });
  expect(stored.ok, await stored.clone().text()).toBe(true);
  const before = await stored.json();

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/session-management/config');
  await expect(page.getByRole('heading', { name: 'Session Settings', level: 1 })).toBeVisible();
  const mode = page.getByRole('combobox', { name: 'Cleanup mode' });
  await expect(mode).toHaveText(/Anonymize/);

  // Before any request: what the role cannot do, and that Full Delete is not offered.
  await expect(
    page.getByRole('status').filter({ hasText: 'Your role can keep data longer' })
  ).toContainText(
    'Reset to Defaults when a global default is shorter than a stored setting need the tenant:admin role'
  );
  await mode.click();
  const fullDelete = page.getByRole('option', { name: /^Full Delete/ });
  await expect(fullDelete).toBeDisabled();
  await expect(fullDelete).toContainText('Needs the tenant:admin role');
  await page.keyboard.press('Escape');

  // The global default is not known to the page, so Reset can be tried and says what may refuse it.
  const writes = recordSettingsWrites(page);
  const reset = page.getByRole('button', { name: 'Reset to Defaults' });
  await expect(reset).not.toHaveAttribute('aria-disabled', 'true');
  await expect(reset).not.toHaveAttribute('aria-busy', 'true');
  await expect(reset).toHaveAccessibleDescription(
    'Reset to global defaults. Refused without tenant:admin if a default removes data sooner than the stored settings'
  );

  page.once('dialog', (dialog) => void dialog.accept());
  await reset.click();
  await expect(
    page.getByText(
      'Not reset: the global default of the cleanup mode removes data sooner than the stored settings. Removing data sooner needs the tenant:admin role, because the settings apply to issuance and presentation sessions alike.'
    )
  ).toBeVisible();
  expect(writes).toEqual(['DELETE']);
  await expect(page.getByText('Session configuration reset to defaults')).toHaveCount(0);
  await expect(mode).toHaveText(/Anonymize/);

  // Now the page knows: Reset says why, and neither asks nor sends again.
  await expect(reset).toHaveAttribute('aria-disabled', 'true');
  await expect(reset).toHaveAccessibleDescription(
    'Only a tenant administrator (tenant:admin) can reset: the global default of the cleanup mode removes data sooner than the stored settings'
  );
  let asked = false;
  page.once('dialog', (dialog) => {
    asked = true;
    void dialog.dismiss();
  });
  // Playwright waits for an enabled button; a mouse click reaches this one all the same.
  await reset.click({ force: true });
  expect(asked).toBe(false);
  expect(writes).toEqual(['DELETE']);

  // The stored settings are as they were.
  const after = await tenantRequest(tenant, 'GET', '/session-config');
  expect(after.ok).toBe(true);
  expect(await after.json()).toEqual(before);
  expect(before).toMatchObject({ cleanupMode: 'anonymize' });
});
