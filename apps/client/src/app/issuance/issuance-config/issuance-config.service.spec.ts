import { TestBed } from '@angular/core/testing';

import {
  IssuanceConfigService,
  sealedRefreshTokenClaims,
  statusCheckModeLabel,
  statusCheckModeOverride,
} from './issuance-config.service';

describe('IssuanceConfigService', () => {
  let service: IssuanceConfigService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(IssuanceConfigService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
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
