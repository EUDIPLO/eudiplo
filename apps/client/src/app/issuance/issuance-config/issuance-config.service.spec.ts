import { TestBed } from '@angular/core/testing';
import { client } from '@eudiplo/sdk-core';
import { vi } from 'vitest';

import { JwtService } from '../../services/jwt.service';
import { effectiveRoles, type Role } from '../../services/role-grants';

import {
  IssuanceConfigService,
  IssuerMetadataUnanswered,
  sealedRefreshTokenClaims,
  statusCheckModeLabel,
  statusCheckModeOverride,
} from './issuance-config.service';

describe('IssuanceConfigService', () => {
  let service: IssuanceConfigService;
  let tenantId: string | null;
  /** The caller's roles, for `lookUpStoredConfig()`. */
  let roles: Role[];
  /** Status and body per path; a path without answer fails like an unreachable backend. */
  let answers: Record<string, { status: number; body: unknown }>;
  let requests: { path: string; authorization: string | null }[];

  const stored = { tenantId: 'acme', createdAt: '2026-10-01T08:00:00.000Z' };
  const metadata = '/.well-known/openid-credential-issuer/issuers/acme';
  const paths = () => requests.map((request) => request.path);

  beforeEach(() => {
    tenantId = 'acme';
    roles = ['tenant:admin'];
    answers = { '/api/issuer/config': { status: 200, body: stored } };
    requests = [];
    client.setConfig({
      baseUrl: 'http://localhost:3000',
      auth: () => 'token',
      fetch: vi.fn<typeof fetch>(async (input) => {
        const request = input as Request;
        const path = new URL(request.url).pathname;
        requests.push({ path, authorization: request.headers.get('Authorization') });
        const answer = answers[path];
        if (!answer) throw new TypeError('Failed to fetch');
        return new Response(JSON.stringify(answer.body), {
          status: answer.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: JwtService,
          useValue: {
            getTenantId: () => tenantId,
            hasRole: (role: Role | Role[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
          },
        },
      ],
    });
    service = TestBed.inject(IssuanceConfigService);
  });

  afterEach(() => {
    client.setConfig({ auth: undefined, fetch: () => new Promise<Response>(() => undefined) });
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  describe('getStoredConfig', () => {
    it('reads the configuration of a tenant whose issuer metadata is served', async () => {
      answers[metadata] = { status: 200, body: { credential_issuer: 'http://localhost:3000' } };

      await expect(service.getStoredConfig()).resolves.toEqual(stored);

      expect(paths()).toEqual([metadata, '/api/issuer/config']);
      // The public metadata is asked without the access token.
      expect(requests[0].authorization).toBeNull();
      expect(requests[1].authorization).toBe('Bearer token');
    });

    it('does not read a configuration that does not exist, which could store the default', async () => {
      answers[metadata] = { status: 404, body: { statusCode: 404, error: 'well_known_error' } };

      await expect(service.getStoredConfig()).resolves.toBeUndefined();

      expect(paths()).toEqual([metadata]);
    });

    // The backend builds the metadata from the stored configuration, so it is there to read.
    it('reads the configuration of a tenant whose issuer metadata cannot be built', async () => {
      answers[metadata] = {
        status: 500,
        body: {
          error: 'well_known_error',
          error_description: 'Failed to retrieve issuer metadata for tenant acme',
        },
      };

      await expect(service.getStoredConfig()).resolves.toEqual(stored);

      expect(paths()).toEqual([metadata, '/api/issuer/config']);
    });

    it('takes the 500 of an older backend that names the missing configuration for none', async () => {
      answers[metadata] = {
        status: 500,
        body: {
          error: 'well_known_error',
          error_description:
            "Failed to retrieve issuer metadata for tenant acme: Issuance configuration for tenant 'acme' not found",
        },
      };

      await expect(service.getStoredConfig()).resolves.toBeUndefined();

      expect(paths()).toEqual([metadata]);
    });

    it.each([
      ["a proxy's 404", { status: 404, body: { message: 'Not Found' } }],
      ["a proxy's 502", { status: 502, body: 'Bad Gateway' }],
      ['a refused request', { status: 403, body: 'Forbidden' }],
    ])('reads nothing after %s, which says nothing about the tenant', async (_, answer) => {
      answers[metadata] = answer;

      // Without status code, so that the dashboard offers a retry.
      const failure = await service.getStoredConfig().catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(IssuerMetadataUnanswered);
      expect(failure).toMatchObject({
        message: `the backend did not answer the request for the issuer metadata of the tenant (status ${answer.status}), so it is unknown whether the tenant has issuer settings`,
      });
      expect(failure).not.toHaveProperty('statusCode');

      expect(paths()).toEqual([metadata]);
    });

    // A proxy that does not forward the path can answer with the Web Client's page.
    it.each([
      ['a page', '<!doctype html><html></html>', 'text/html'],
      ['JSON that is no issuer metadata', JSON.stringify({ status: 'ok' }), 'application/json'],
    ])('reads nothing after a 200 with %s', async (_, body, contentType) => {
      client.setConfig({
        fetch: vi.fn<typeof fetch>(async (input) => {
          requests.push({ path: new URL((input as Request).url).pathname, authorization: null });
          return new Response(body, { status: 200, headers: { 'Content-Type': contentType } });
        }),
      });

      await expect(service.getStoredConfig()).rejects.toThrow(
        'the backend did not answer the request for the issuer metadata of the tenant (status 200), so it is unknown whether the tenant has issuer settings'
      );

      expect(paths()).toEqual([metadata]);
    });

    it('reads nothing when the issuer metadata cannot be reached', async () => {
      // The network error itself, so pages name it with their other unanswered requests.
      await expect(service.getStoredConfig()).rejects.toEqual(new TypeError('Failed to fetch'));

      expect(paths()).toEqual([metadata]);
    });

    it('escapes the tenant ID in the path', async () => {
      tenantId = 'a/b c';
      answers['/.well-known/openid-credential-issuer/issuers/a%2Fb%20c'] = {
        status: 404,
        body: { error: 'well_known_error' },
      };

      await expect(service.getStoredConfig()).resolves.toBeUndefined();
    });

    it('leaves the answer to the backend for a caller without tenant', async () => {
      tenantId = null;

      await expect(service.getStoredConfig()).resolves.toEqual(stored);

      expect(paths()).toEqual(['/api/issuer/config']);
    });
  });

  describe('lookUpStoredConfig', () => {
    const managers = [[['tenant:admin']], [['issuance:manage', 'presentation:read']]] as [Role[]][];
    const reader: Role[] = ['issuance:read', 'presentation:manage'];
    const servedMetadata = { status: 200, body: { credential_issuer: 'http://localhost:3000' } };
    const noneStored = { status: 404, body: { error: 'well_known_error' } };
    const proxy = { status: 502, body: 'Bad Gateway' };

    it.each([...managers, [reader]])('reads a stored configuration as %j', async (held) => {
      roles = held;
      answers[metadata] = servedMetadata;

      expect(await service.lookUpStoredConfig()).toEqual({ lookup: 'read', config: stored });
      expect(paths()).toEqual([metadata, '/api/issuer/config']);
    });

    it.each([...managers, [reader]])(
      'does not read the configuration of a tenant that has none as %j',
      async (held) => {
        roles = held;
        answers[metadata] = noneStored;

        expect(await service.lookUpStoredConfig()).toEqual({ lookup: 'none-stored' });
        expect(paths()).toEqual([metadata]);
      }
    );

    it('sends nothing without the role that reads the configuration', async () => {
      roles = ['presentation:manage'];
      answers[metadata] = servedMetadata;

      expect(await service.lookUpStoredConfig()).toEqual({ lookup: 'needs-read-role' });
      expect(paths()).toEqual([]);
    });

    // Such a caller can look in Issuer Settings, so the page points there.
    it.each(managers)(
      'tells %j that it did not read when a proxy answers for the issuer metadata',
      async (held) => {
        roles = held;
        answers[metadata] = proxy;

        expect(await service.lookUpStoredConfig()).toEqual({ lookup: 'not-read' });
        expect(paths()).toEqual([metadata]);
      }
    );

    // Such a read stores nothing, so the caller keeps the answer.
    it('reads for a caller who does not manage the configuration when a proxy answers for the issuer metadata', async () => {
      roles = reader;
      answers[metadata] = proxy;

      expect(await service.lookUpStoredConfig()).toEqual({ lookup: 'read', config: stored });
      expect(paths()).toEqual([metadata, '/api/issuer/config']);
    });

    it('rejects when that read fails', async () => {
      roles = reader;
      answers[metadata] = proxy;
      answers['/api/issuer/config'] = { status: 500, body: { message: 'down' } };

      await expect(service.lookUpStoredConfig()).rejects.toMatchObject({ message: 'down' });
      expect(paths()).toEqual([metadata, '/api/issuer/config']);
    });

    it.each(managers)('rejects as %j when the backend cannot be reached', async (held) => {
      roles = held;

      await expect(service.lookUpStoredConfig()).rejects.toEqual(new TypeError('Failed to fetch'));
      expect(paths()).toEqual([metadata]);
    });

    it('rejects when reading the stored configuration fails', async () => {
      answers[metadata] = servedMetadata;
      answers['/api/issuer/config'] = { status: 500, body: { message: 'down' } };

      await expect(service.lookUpStoredConfig()).rejects.toMatchObject({ message: 'down' });
    });
  });
});

describe('wallet attestation status check mode helpers', () => {
  it('labels unset as best effort', () => {
    expect(statusCheckModeLabel(null)).toBe('Best effort');
    expect(statusCheckModeLabel(undefined)).toBe('Best effort');
    expect(statusCheckModeLabel('best_effort')).toBe('Best effort');
    expect(statusCheckModeLabel('strict')).toBe('Strict');
    expect(statusCheckModeLabel('disabled')).toBe('Disabled');
  });

  it('sends inherit as unset', () => {
    expect(statusCheckModeOverride('inherit')).toBeUndefined();
    expect(statusCheckModeOverride(null)).toBeUndefined();
    expect(statusCheckModeOverride('disabled')).toBe('disabled');
  });
});

describe('sealedRefreshTokenClaims', () => {
  it('sends token only while refresh tokens are issued, and session as unset', () => {
    expect(sealedRefreshTokenClaims({ refreshTokenClaims: 'token' })).toBe('token');
    expect(
      sealedRefreshTokenClaims({ refreshTokenEnabled: true, refreshTokenClaims: 'token' })
    ).toBe('token');
    expect(
      sealedRefreshTokenClaims({ refreshTokenEnabled: false, refreshTokenClaims: 'token' })
    ).toBeUndefined();
    expect(sealedRefreshTokenClaims({ refreshTokenClaims: 'session' })).toBeUndefined();
    expect(sealedRefreshTokenClaims(undefined)).toBeUndefined();
  });
});
