import { client } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it } from 'vitest';
import { IssuancePolicyService } from './issuance-policy.service';

describe('IssuancePolicyService', () => {
  /** Answers every request with `body` and records method and path. */
  function respondWith(body: unknown, status = 200): { method: string; path: string }[] {
    const requests: { method: string; path: string }[] = [];
    client.setConfig({
      fetch: async (request: RequestInfo | URL) => {
        const { method, url } = request as Request;
        requests.push({ method, path: new URL(url).pathname });
        return new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    return requests;
  }

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  const version = (n: number) => ({
    policyId: 'qeaa',
    tenantId: 't',
    version: n,
    oid: '1.3.6.1.4.1.99999.1',
    rules: {},
    createdAt: '2026-11-30T10:00:00.000Z',
  });

  it('lists the versions newest first', async () => {
    const requests = respondWith([version(1), version(3), version(2)]);

    const versions = await new IssuancePolicyService().getVersions('qeaa');

    expect(versions.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(requests).toEqual([{ method: 'GET', path: '/api/issuer/policies/qeaa/versions' }]);
  });

  it('changes a policy with PATCH and deletes it with DELETE', async () => {
    const requests = respondWith({ id: 'qeaa', oid: '1.3.6.1.4.1.99999.2', version: 2 });
    const service = new IssuancePolicyService();

    const saved = await service.update('qeaa', { oid: '1.3.6.1.4.1.99999.2' });
    await service.delete('qeaa');

    expect(saved.version).toBe(2);
    expect(requests).toEqual([
      { method: 'PATCH', path: '/api/issuer/policies/qeaa' },
      { method: 'DELETE', path: '/api/issuer/policies/qeaa' },
    ]);
  });

  it('passes on the refusal the backend names', async () => {
    respondWith({ statusCode: 409, message: 'Still named by credential config pid' }, 409);

    await expect(new IssuancePolicyService().delete('qeaa')).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});
