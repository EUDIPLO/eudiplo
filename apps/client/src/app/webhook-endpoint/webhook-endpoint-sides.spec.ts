import { describe, expect, it } from 'vitest';
import type { Role } from '../services/jwt.service';
import { SHARED_WRITE_ROLES } from '../services/resource-roles';
import { rolesToChangeEndpoint, sideRecordedByChange } from './webhook-endpoint-sides';

const caller =
  (...roles: Role[]) =>
  (role: Role) =>
    roles.includes(role);
const issuer = caller('issuance:manage');
const verifier = caller('presentation:manage');
const both = caller('issuance:manage', 'presentation:manage');
const reader = caller('issuance:read');

describe('rolesToChangeEndpoint', () => {
  it('asks for either manage role when no side is recorded or the caller manages each', () => {
    expect(rolesToChangeEndpoint({ sides: [] }, issuer)).toBe(SHARED_WRITE_ROLES);
    expect(rolesToChangeEndpoint(undefined, reader)).toBe(SHARED_WRITE_ROLES);
    expect(rolesToChangeEndpoint({}, verifier)).toBe(SHARED_WRITE_ROLES);
    expect(rolesToChangeEndpoint({ sides: ['presentation'] }, verifier)).toBe(SHARED_WRITE_ROLES);
    expect(rolesToChangeEndpoint({ sides: ['issuance', 'presentation'] }, both)).toBe(
      SHARED_WRITE_ROLES
    );
  });

  it('asks for the manage role of a recorded side the caller lacks, with the same list each time', () => {
    const endpoint = { sides: ['issuance', 'presentation'] as const };
    expect(rolesToChangeEndpoint({ sides: [...endpoint.sides] }, issuer)).toEqual([
      'presentation:manage',
    ]);
    expect(rolesToChangeEndpoint({ sides: ['issuance'] }, verifier)).toEqual(['issuance:manage']);
    // A caller without a manage role is told the first one.
    expect(rolesToChangeEndpoint({ sides: [...endpoint.sides] }, reader)).toEqual([
      'issuance:manage',
    ]);
    expect(rolesToChangeEndpoint({ sides: ['issuance'] }, verifier)).toBe(
      rolesToChangeEndpoint({ sides: ['issuance'] }, verifier)
    );
  });
});

describe('sideRecordedByChange', () => {
  it('is the side of a caller that manages one side, on an endpoint without a side', () => {
    expect(sideRecordedByChange({ sides: [] }, issuer)).toBe('issuance');
    expect(sideRecordedByChange({}, verifier)).toBe('presentation');
  });

  it('is none for a caller of both sides or of neither, and for an endpoint with a side', () => {
    expect(sideRecordedByChange({ sides: [] }, both)).toBeUndefined();
    expect(sideRecordedByChange({ sides: [] }, reader)).toBeUndefined();
    expect(sideRecordedByChange({ sides: ['presentation'] }, verifier)).toBeUndefined();
  });
});
