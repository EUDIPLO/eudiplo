import { expect, test } from './support/test';
import { hasRootCredentials } from './support/e2e-config';
import { loginWithClientCredentials } from './support/login';
import { createTenant, tenantRequest, type TestTenant } from './support/tenants';

// A form's Save stays usable while fields are invalid (contributing/client.md). A click
// says in the snackbar which sections hold errors and focuses the first invalid field,
// which jsdom cannot show for a real browser. The webhook endpoint form stands for the
// other forms that follow the rule. The second test runs the list's search, the row link
// to the endpoint and the row's Delete in a browser; the third edits an endpoint and deletes
// it from its own page.

test.use({ storageState: { cookies: [], origins: [] } });

let tenant: TestTenant;

test.beforeAll(async () => {
  test.skip(
    !hasRootCredentials,
    'Set AUTH_CLIENT_ID and AUTH_CLIENT_SECRET of the backend to create a tenant.'
  );
  tenant = await createTenant('webhook-save', 'Webhook Save', ['issuance:manage']);
});

test('says which fields keep a webhook endpoint from saving and focuses the first one', async ({
  page,
}) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.locator('mat-sidenav').getByText('Webhook Endpoints', { exact: true }).click();
  await page.locator('.page-header').getByRole('link', { name: 'Create webhook endpoint' }).click();
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill('order-events');

  const saves: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/webhook-endpoints')) {
      saves.push(request.url());
    }
  });
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).toBeEnabled();
  // appConfigManaged holds clicks back while it looks up the ownership.
  await expect(create).not.toHaveAttribute('aria-busy', 'true');
  await create.click();

  const name = page.getByRole('textbox', { name: 'Name' });
  await expect(name).toBeFocused();
  await expect(page.getByText('Name is required')).toBeVisible();
  await expect(page.getByText('URL is required')).toBeVisible();
  await expect(page.getByText('Check the highlighted fields in Endpoint.')).toBeVisible();
  expect(saves).toEqual([]);

  await name.fill('Order events');
  await page.getByRole('textbox', { name: 'URL' }).fill('https://example.com/webhook');
  await create.click();

  await expect(page.getByText('Webhook endpoint created successfully')).toBeVisible();
  expect(saves).toHaveLength(1);
});

test('finds a webhook endpoint by its URL, opens it and deletes it from the list', async ({
  page,
}) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/webhook-endpoints/create');
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill('audit-events');
  await page.getByRole('textbox', { name: 'Name' }).fill('Audit events');
  await page.getByRole('textbox', { name: 'URL' }).fill('https://audit.example.com/in');
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).not.toHaveAttribute('aria-busy', 'true');
  await create.click();
  await expect(page).toHaveURL(/\/webhook-endpoints\/audit-events$/);
  await page.getByRole('link', { name: 'Back to Webhook Endpoints' }).click();

  await page.getByRole('searchbox', { name: /Search webhook endpoints/ }).fill('audit.example');
  await expect(page.locator('a.endpoint-link')).toHaveText(['Audit events']);
  await page.getByRole('link', { name: 'Audit events', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Audit events' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to Webhook Endpoints' }).click();

  page.once('dialog', (dialog) => dialog.accept());
  const remove = page.getByRole('button', { name: 'Delete webhook endpoint Audit events' });
  await expect(remove).not.toHaveAttribute('aria-busy', 'true');
  await remove.click();
  await expect(page.getByText('Webhook endpoint deleted successfully')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Audit events', exact: true })).toHaveCount(0);
});

test('edits a webhook endpoint, returns to its page and deletes it from there', async ({
  page,
}) => {
  const created = await tenantRequest(tenant, 'POST', '/issuer/webhook-endpoints', {
    id: 'billing-events',
    name: 'Billing events',
    url: 'https://billing.example.com/in',
    auth: { type: 'none' },
  });
  expect(created.status, await created.clone().text()).toBe(201);

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/webhook-endpoints/billing-events');
  await expect(page.getByRole('heading', { level: 1, name: 'Billing events' })).toBeVisible();

  const edit = page.getByRole('link', { name: 'Edit', exact: true });
  await expect(edit).not.toHaveAttribute('aria-busy', 'true');
  await edit.click();
  const name = page.getByRole('textbox', { name: 'Name' });
  await expect(name).toHaveValue('Billing events');
  // The ID names the endpoint and stays as it is.
  await expect(page.getByRole('textbox', { name: 'ID', exact: true })).toBeDisabled();
  await name.fill('Invoice events');
  await page.getByRole('textbox', { name: 'URL' }).fill('https://invoices.example.com/in');
  await expect(page.getByText('Unsaved changes')).toBeVisible();

  const update = page.getByRole('button', { name: 'Update', exact: true });
  await expect(update).not.toHaveAttribute('aria-busy', 'true');
  await update.click();
  await expect(page.getByText('Webhook endpoint updated successfully')).toBeVisible();
  await expect(page).toHaveURL(/\/webhook-endpoints\/billing-events$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Invoice events' })).toBeVisible();
  await expect(page.getByText('https://invoices.example.com/in')).toBeVisible();

  // Dismissing the confirmation keeps the endpoint.
  const remove = page.getByRole('button', { name: 'Delete', exact: true });
  await expect(remove).not.toHaveAttribute('aria-busy', 'true');
  page.once('dialog', (dialog) => void dialog.dismiss());
  await remove.click();
  await expect(page).toHaveURL(/\/webhook-endpoints\/billing-events$/);

  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('Invoice events');
    void dialog.accept();
  });
  await remove.click();
  await expect(page.getByText('Webhook endpoint deleted successfully')).toBeVisible();
  await expect(page).toHaveURL(/\/webhook-endpoints$/);
  await expect(page.getByRole('link', { name: 'Invoice events', exact: true })).toHaveCount(0);
  expect(
    (await tenantRequest(tenant, 'GET', '/issuer/webhook-endpoints/billing-events')).status
  ).toBe(404);
});

test('chooses the events of a webhook endpoint and shows them on its page', async ({ page }) => {
  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/webhook-endpoints/create');
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill('session-events');
  await page.getByRole('textbox', { name: 'Name' }).fill('Session events');
  await page.getByRole('textbox', { name: 'URL' }).fill('https://sessions.example.com/in');

  await page.getByRole('combobox', { name: 'Events' }).click();
  await page.getByRole('option', { name: /Session fetched by the wallet/ }).click();
  await page.getByRole('option', { name: /Session expired/ }).click();
  await page.keyboard.press('Escape');
  // Without the presentation result, the endpoint cannot override the redirect.
  await expect(page.getByRole('note')).toContainText('cannot override the redirect');

  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(create).not.toHaveAttribute('aria-busy', 'true');
  await create.click();
  await expect(page).toHaveURL(/\/webhook-endpoints\/session-events$/);
  await expect(page.getByText('Chosen for this endpoint')).toBeVisible();
  await expect(page.locator('.event-list code')).toHaveText(['session.fetched', 'session.expired']);

  const stored = await tenantRequest(tenant, 'GET', '/issuer/webhook-endpoints/session-events');
  expect((await stored.json()).events).toEqual(['session.fetched', 'session.expired']);
});

test('signs deliveries, resumes a paused endpoint and redelivers an event', async ({ page }) => {
  const created = await tenantRequest(tenant, 'POST', '/issuer/webhook-endpoints', {
    id: 'outbox-events',
    name: 'Outbox events',
    url: 'https://outbox.example.com/in',
    auth: { type: 'none' },
  });
  expect(created.status, await created.clone().text()).toBe(201);

  // No endpoint pauses within a test run: the first delivery state the page and the list read
  // says it is paused, the resume and everything after it come from the backend.
  const pausedState = {
    signed: false,
    pausedAt: '2026-11-30T10:00:00.000Z',
    pauseReason: 'HTTP 503 for the whole retry window',
    events: { pending: 2, delivered: 5, failed: 1 },
  };
  let pausedReads = 2;
  await page.route('**/api/issuer/webhook-endpoints/outbox-events/delivery', async (route) => {
    if (pausedReads-- > 0) await route.fulfill({ json: pausedState });
    else await route.fallback();
  });

  await loginWithClientCredentials(page, tenant.clientId, tenant.clientSecret);
  await page.goto('/webhook-endpoints');
  await expect(
    page.getByRole('row', { name: /Outbox events/ }).locator('.paused-chip')
  ).toContainText('Paused');

  await page.getByRole('link', { name: 'Outbox events', exact: true }).click();
  const banner = page.locator('.paused-banner');
  await expect(banner.getByRole('heading', { name: 'Deliveries paused' })).toBeVisible();
  await expect(banner).toContainText('because HTTP 503 for the whole retry window');
  await expect(banner).toContainText('2 pending · 5 delivered · 1 failed');
  await banner.getByRole('button', { name: 'Resume deliveries' }).click();
  // The backend's endpoint was never paused: the resume only requeues its failed events, none.
  await expect(page.getByText('0 events are pending again.')).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Delivery', exact: true })).toBeFocused();

  // Signing secret: shown once, after a confirmation.
  await expect(page.getByText('No, deliveries carry no signature')).toBeVisible();
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('Generate a signing secret for "Outbox events"?');
    void dialog.accept();
  });
  await page.getByRole('button', { name: 'Generate signing secret' }).click();
  const secretDialog = page.getByRole('dialog', { name: 'New Signing Secret' });
  await expect(secretDialog.locator('.value.secret')).toHaveText(/^whsec_/);
  await expect(secretDialog.getByRole('button', { name: 'Copy signing secret' })).toBeFocused();
  await secretDialog.getByRole('button', { name: 'I have copied the secret' }).click();
  await expect(page.getByText('Yes, with a webhook-signature header')).toBeVisible();
  const secretRequests: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/signing-secret')) {
      secretRequests.push(request.url());
    }
  });
  // Dismissing the warning keeps the current secret.
  let warning = '';
  page.once('dialog', (dialog) => {
    warning = dialog.message();
    void dialog.dismiss();
  });
  await page.getByRole('button', { name: 'Rotate signing secret' }).click();
  await expect.poll(() => warning).toContain('The current secret stops working at once');
  await expect(secretDialog).toHaveCount(0);
  expect(secretRequests).toEqual([]);

  // Events: the real list is empty; a stored failed event comes from a stubbed page.
  await page.getByRole('link', { name: 'View events' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Events of Outbox events' })
  ).toBeVisible();
  await expect(page.getByText('No events for this endpoint.')).toBeVisible();

  const failed = {
    event_id: 'evt-7',
    sequence: 7,
    type: 'session.cancelled',
    occurredAt: '2026-11-30T10:00:00.000Z',
    session: 's1',
    body: {},
    delivery: {
      status: 'failed',
      attempts: 9,
      nextAttemptAt: null,
      lastAttemptAt: '2026-11-30T12:00:00.000Z',
      lastError: 'HTTP 503 Service Unavailable',
      deliveredAt: null,
      webhookEndpointId: 'outbox-events',
    },
  };
  await page.route('**/api/webhook-events?*', (route) =>
    route.fulfill({ json: { events: [failed], next: 7, hasMore: false } })
  );
  await page.route('**/api/webhook-events/evt-7/redeliver', (route) =>
    route.fulfill({
      status: 202,
      json: {
        ...failed,
        delivery: {
          ...failed.delivery,
          status: 'pending',
          attempts: 0,
          nextAttemptAt: new Date().toISOString(),
          lastAttemptAt: null,
          lastError: null,
        },
      },
    })
  );
  await page.getByRole('button', { name: 'Reload' }).click();
  const row = page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'Redeliver event 7' }) });
  await expect(row).toContainText('Failed');
  await expect(row).toContainText('HTTP 503 Service Unavailable');
  await row.getByRole('button', { name: 'Redeliver event 7' }).click();
  await expect(page.getByText('Event 7 is pending again')).toBeVisible();
  await expect(row).toContainText('Pending');
  await expect(row).toContainText('Goes out on the next run');
});

test('says which role is missing to change a webhook endpoint that presentations use', async ({
  page,
}) => {
  const shared = await createTenant('webhook-shared', 'Webhook Shared', [
    'issuance:manage',
    'presentation:manage',
    'clients:manage',
  ]);
  const created = async (path: string, body: unknown) => {
    const response = await tenantRequest(shared, 'POST', path, body);
    expect(response.status).toBe(201);
    return response.json();
  };
  await created('/issuer/webhook-endpoints', {
    id: 'results',
    name: 'Results',
    url: 'https://shop.example.com/results',
    auth: { type: 'none' },
  });
  await created('/verifier/config', {
    id: 'age-check',
    description: 'Age check',
    webhookEndpointId: 'results',
    dcql_query: {
      credentials: [
        {
          id: 'pid',
          format: 'dc+sd-jwt',
          meta: { vct_values: ['urn:eudi:pid:1'] },
          claims: [{ path: ['given_name'] }],
          trusted_authorities: [{ type: 'etsi_tl', values: [{ trustListId: 'providers' }] }],
        },
      ],
    },
  });
  const issuer = `${shared.id}-issuer`;
  const { clientSecret } = await created('/client', {
    clientId: issuer,
    roles: ['issuance:manage'],
  });

  await loginWithClientCredentials(page, issuer, clientSecret);
  await page.goto('/webhook-endpoints/results/edit');
  const url = page.getByRole('textbox', { name: 'URL' });
  await expect(url).toHaveValue('https://shop.example.com/results');
  await url.fill('https://other.example.com/in');
  const save = page.getByRole('button', { name: 'Update', exact: true });
  await expect(save).not.toHaveAttribute('aria-busy', 'true');
  await save.click();

  await expect(
    page.getByText('is used for presentations, so this also needs the role presentation:manage.')
  ).toBeVisible();
  // The entered value stays, for whoever holds the role to take over.
  await expect(url).toHaveValue('https://other.example.com/in');
});
