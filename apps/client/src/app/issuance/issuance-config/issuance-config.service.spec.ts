import { TestBed } from '@angular/core/testing';
import { client } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { JwtService } from '../../services/jwt.service';
import { effectiveRoles, type Role } from '../../services/role-grants';
import {
  IssuanceConfigService,
  sealedRefreshTokenClaims,
  statusCheckModeLabel,
  statusCheckModeOverride,
} from './issuance-config.service';

/** What the issuer metadata endpoint answers for a tenant without a stored configuration. */
const noneStored = () =>
  Response.json(
    { error: 'well_known_error', error_description: 'Issuance configuration not found' },
    { status: 404 }
  );

describe('IssuanceConfigService', () => {
  const stored = { walletProviderTrustLists: [{ trustListId: 'wallet-providers' }] };
  const metadataPath = '/.well-known/openid-credential-issuer/issuers/acme';

  /**
   * The service for a caller with `roles` of tenant `acme`, whose issuer metadata endpoint
   * answers with `metadata`, and the paths it requests.
   */
  function setup(
    roles: Role[],
    metadata: () => Response | Promise<Response> = () =>
      Response.json({ credential_issuer: 'https://issuer.example/issuers/acme' }),
    tenantId: string | null = 'acme'
  ) {
    const requests: string[] = [];
    const fetchStub = vi.fn<typeof fetch>(async (input) => {
      const request = input as Request;
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      return path === metadataPath ? metadata() : Response.json(stored);
    });
    // As the app sets it up: the token goes only to the requests that ask for it.
    client.setConfig({ baseUrl: 'http://localhost:3000', fetch: fetchStub, auth: () => 'token' });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: Role | Role[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            getTenantId: () => tenantId,
          },
        },
      ],
    });
    return { service: TestBed.inject(IssuanceConfigService), requests, fetchStub };
  }

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined), auth: undefined });
  });

  it('reads the configuration for a page that shows it, whatever the role', async () => {
    const { service, requests, fetchStub } = setup(['issuance:manage']);

    expect(await service.getConfig()).toEqual(stored);
    expect(requests).toEqual(['GET /api/issuer/config']);
    expect((fetchStub.mock.calls[0][0] as Request).headers.get('Authorization')).toBe(
      'Bearer token'
    );
  });

  describe('isStored', () => {
    it('asks the public issuer metadata of the tenant, without a token', async () => {
      const { service, requests, fetchStub } = setup(['issuance:manage']);

      expect(await service.isStored()).toBe(true);
      expect(requests).toEqual([`GET ${metadataPath}`]);
      const request = fetchStub.mock.calls[0][0] as Request;
      expect(request.headers.get('Authorization')).toBeNull();
      expect(request.headers.get('Accept')).toBe('application/json');
      expect(request.cache).toBe('no-store');
    });

    it('takes the 404 of the backend for a tenant without a stored configuration', async () => {
      const { service } = setup(['issuance:manage'], noneStored);

      expect(await service.isStored()).toBe(false);
    });

    it.each([
      [
        'a 404 that is not the backend’s',
        () => new Response('<html>Not Found</html>', { status: 404 }),
      ],
      ['a 404 with another JSON body', () => Response.json({ statusCode: 404 }, { status: 404 })],
      [
        'a 500 that is not the backend’s',
        () => Response.json({ message: 'down' }, { status: 500 }),
      ],
      // Sent for a broken setup behind a stored configuration, and when the lookup fails.
      ['a 500 of the backend', () => Response.json({ error: 'well_known_error' }, { status: 500 })],
      [
        'the 500 an older backend sent for a tenant without one',
        () =>
          Response.json(
            {
              error: 'well_known_error',
              error_description: "Issuance configuration for tenant 'acme' not found",
            },
            { status: 500 }
          ),
      ],
      [
        'another status of the backend',
        () => Response.json({ error: 'well_known_error' }, { status: 503 }),
      ],
      [
        'a page that a web server sends for an unknown path',
        () =>
          new Response('<!doctype html><title>EUDIPLO</title>', {
            headers: { 'Content-Type': 'text/html' },
          }),
      ],
      ['a 200 that is not issuer metadata', () => Response.json({ status: 'ok' })],
      [
        'the issuer metadata of another tenant',
        () => Response.json({ credential_issuer: 'https://issuer.example/issuers/other' }),
      ],
    ] as [string, () => Response | Promise<Response>][])(
      'cannot tell after %s',
      async (_name, metadata) => {
        const { service } = setup(['issuance:manage'], metadata);

        expect(await service.isStored()).toBeUndefined();
      }
    );

    it('rejects when the request gets no answer', async () => {
      const failure = new TypeError('Failed to fetch');
      const { service, requests } = setup(['issuance:manage'], () => Promise.reject(failure));

      await expect(service.isStored()).rejects.toBe(failure);
      await expect(service.getStoredConfig()).rejects.toBe(failure);
      expect(requests).not.toContain('GET /api/issuer/config');
    });

    it('cannot tell without a tenant, and sends no request', async () => {
      const { service, requests } = setup(['issuance:manage'], undefined, null);

      expect(await service.isStored()).toBeUndefined();
      expect(requests).toEqual([]);
    });
  });

  describe('getStoredConfig', () => {
    // With issuance:manage, GET /api/issuer/config stores the default configuration for a tenant
    // that has none.
    const managers: [Role[]][] = [
      [['issuance:manage']],
      [['tenant:admin']],
      [['issuance:manage', 'presentation:read']],
    ];

    it.each(managers)('reads a stored configuration as %j', async (roles) => {
      const { service, requests } = setup(roles);

      expect(await service.getStoredConfig()).toEqual({ lookup: 'read', config: stored });
      expect(requests).toEqual([`GET ${metadataPath}`, 'GET /api/issuer/config']);
    });

    it.each([...managers, [['issuance:read', 'presentation:manage']]] as [Role[]][])(
      'does not read the configuration of a tenant that has none stored as %j',
      async (roles) => {
        const { service, requests } = setup(roles, noneStored);

        expect(await service.getStoredConfig()).toEqual({ lookup: 'none-stored' });
        expect(requests).toEqual([`GET ${metadataPath}`]);
      }
    );

    it.each(managers)(
      'does not read it as %j when the issuer metadata does not tell',
      async (roles) => {
        const { service, requests } = setup(roles, () => new Response('', { status: 502 }));

        expect(await service.getStoredConfig()).toEqual({ lookup: 'would-store-default' });
        expect(requests).toEqual([`GET ${metadataPath}`]);
      }
    );

    it('reads it for a caller who does not manage it when the issuer metadata does not tell', async () => {
      const { service, requests } = setup(
        ['issuance:read', 'presentation:manage'],
        () => new Response('', { status: 502 })
      );

      expect(await service.getStoredConfig()).toEqual({ lookup: 'read', config: stored });
      expect(requests).toEqual([`GET ${metadataPath}`, 'GET /api/issuer/config']);
    });

    it('sends no request without the role that reads the configuration', async () => {
      const { service, requests } = setup(['presentation:manage']);

      expect(await service.getStoredConfig()).toEqual({ lookup: 'needs-read-role' });
      expect(requests).toEqual([]);
    });

    it('rejects when reading a stored configuration fails', async () => {
      const { service, fetchStub } = setup(['issuance:manage']);
      fetchStub.mockImplementation(async (input) =>
        new URL((input as Request).url).pathname === metadataPath
          ? Response.json({ credential_issuer: 'https://issuer.example/issuers/acme' })
          : Response.json({ message: 'boom' }, { status: 500 })
      );

      await expect(service.getStoredConfig()).rejects.toBeDefined();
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
