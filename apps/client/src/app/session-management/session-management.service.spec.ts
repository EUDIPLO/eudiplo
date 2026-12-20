import { client } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionManagementService } from './session-management.service';

describe('SessionManagementService', () => {
  const forbidden = { statusCode: 403, message: 'Forbidden resource' };

  beforeEach(() => {
    client.setConfig({
      fetch: vi.fn<typeof fetch>(
        async () =>
          new Response(JSON.stringify(forbidden), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          })
      ),
    });
  });

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it("passes the backend's error on, so the list can show its reason", async () => {
    const service = new SessionManagementService();

    await expect(service.getAllSessions()).rejects.toMatchObject(forbidden);
    await expect(service.deleteSession('s-1')).rejects.toMatchObject(forbidden);
    await expect(service.stopRefreshGrant('s-1')).rejects.toMatchObject(forbidden);
  });

  it('stops the refresh grant of a session with POST /api/session/{id}/revoke-refresh', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    client.setConfig({ fetch: fetchMock });

    await new SessionManagementService().stopRefreshGrant('s 1');

    const request = fetchMock.mock.calls[0][0] as Request;
    expect(request.method).toBe('POST');
    expect(new URL(request.url).pathname).toMatch(/\/api\/session\/s%201\/revoke-refresh$/);
  });
});
