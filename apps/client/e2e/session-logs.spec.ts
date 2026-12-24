import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './support/test';
import { hasAuthCredentials, resolvedE2EConfig } from './support/e2e-config';
import { tenantToken } from './support/clients';

// The Logs tab of a session: what it says when the instance stores no session logs, and the
// link from an entry to its trace in Grafana.

const api = resolvedE2EConfig.apiBaseUrl;
const traceId = '0af7651916cd43dd8448eb211c80319c';

async function createRequest(request: APIRequestContext): Promise<string> {
  const response = await request.post(`${api}/api/verifier/offer`, {
    headers: { Authorization: `Bearer ${await tenantToken(request)}` },
    data: { response_type: 'uri', requestId: 'pid' },
  });
  expect(response.ok(), `create a verification request: ${await response.text()}`).toBe(true);
  return ((await response.json()) as { session: string }).session;
}

/** Adds what this backend has not configured to its frontend configuration. */
async function extendFrontendConfig(page: Page, extra: Record<string, unknown>): Promise<void> {
  await page.route('**/api/frontend-config', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ...extra } });
  });
}

test.beforeEach(() => {
  test.skip(
    !hasAuthCredentials,
    'Set E2E_TENANT_CLIENT_ID and E2E_TENANT_CLIENT_SECRET for tenant flow tests.'
  );
});

test('says that session logs are turned off and links the documentation', async ({
  page,
  request,
}) => {
  await extendFrontendConfig(page, { sessionLogStore: 'off' });
  await page.goto(`/session-management/${await createRequest(request)}`);
  await page.getByRole('tab', { name: 'Logs', exact: true }).click();

  const panel = page.getByRole('tabpanel', { name: 'Logs' });
  await expect(panel.getByText('Session logs are turned off')).toBeVisible();
  await expect(panel.getByRole('link', { name: /About session logs/ })).toHaveAttribute(
    'href',
    /operate\/logging#session-logs$/
  );
});

test('opens the trace of a log entry in Grafana', async ({ page, request }) => {
  const session = await createRequest(request);
  await extendFrontendConfig(page, {
    grafana: { url: 'https://grafana.example', tempoUid: 'tempo', lokiUid: 'loki' },
    sessionLogStore: 'all',
  });
  await page.route(`**/api/session/${session}/logs`, (route) =>
    route.fulfill({
      json: [
        {
          id: 'log-1',
          sessionId: session,
          timestamp: new Date().toISOString(),
          level: 'info',
          stage: 'initialization',
          message: 'Presentation request created',
          detail: { traceId },
        },
      ],
    })
  );
  await page.context().route('https://grafana.example/**', (route) => route.fulfill({ body: '' }));

  await page.goto(`/session-management/${session}`);
  await page.getByRole('tab', { name: 'Logs (1)' }).click();
  const grafana = page.waitForEvent('popup');
  await page.getByRole('button', { name: /^View trace of the entry at / }).click();

  expect(decodeURIComponent((await grafana).url())).toContain(`"query":"${traceId}"`);
});
