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

describe('IssuanceConfigService', () => {
  const stored = { walletProviderTrustLists: [{ trustListId: 'wallet-providers' }] };

  /** The service for a caller with `roles`, and the requests it sends. */
  function setup(roles: Role[]) {
    const fetchStub = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(stored), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    );
    client.setConfig({ fetch: fetchStub });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: Role | Role[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
          },
        },
      ],
    });
    return { service: TestBed.inject(IssuanceConfigService), fetchStub };
  }

  afterEach(() => {
    client.setConfig({ fetch: () => new Promise<Response>(() => undefined) });
  });

  it('reads the configuration for a page that shows it, whatever the role', async () => {
    const { service, fetchStub } = setup(['issuance:manage']);

    expect(await service.getConfig()).toEqual(stored);
    const request = fetchStub.mock.calls[0][0] as Request;
    expect(request.method).toBe('GET');
    expect(new URL(request.url).pathname).toMatch(/\/issuer\/config$/);
  });

  it('looks for references for a caller who reads the configuration without managing it', async () => {
    const { service, fetchStub } = setup(['issuance:read', 'presentation:manage']);

    expect(service.referenceLookup).toBe('read');
    expect(await service.getConfigForReferences()).toEqual(stored);
    expect(fetchStub).toHaveBeenCalledOnce();
  });

  // With issuance:manage, GET /api/issuer/config stores the default configuration for a tenant
  // that has none.
  it.each([
    [['issuance:manage']],
    [['tenant:admin']],
    [['issuance:manage', 'presentation:read']],
  ] as [Role[]][])('sends no request to look for references as %j', async (roles) => {
    const { service, fetchStub } = setup(roles);

    expect(service.referenceLookup).toBe('would-store-default');
    expect(await service.getConfigForReferences()).toBeUndefined();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('sends no request either without the role that reads the configuration', async () => {
    const { service, fetchStub } = setup(['presentation:manage']);

    expect(service.referenceLookup).toBe('needs-read-role');
    expect(await service.getConfigForReferences()).toBeUndefined();
    expect(fetchStub).not.toHaveBeenCalled();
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
