import { describe, expect, it } from 'vitest';
import { otherSideReason, otherSideUsesSeen, referencedByOtherSide } from './other-side';
import { effectiveRoles, type Role } from '../services/role-grants';

/** The body of the 403, as the SDK client throws it. */
const refused = {
  statusCode: 403,
  message:
    'Trust list "issuers" is used for presentations, so this also needs the role presentation:manage.',
  errorCode: 'REFERENCED_BY_OTHER_SIDE',
  code: 'REFERENCED_BY_OTHER_SIDE',
};

function roleCheck(...roles: Role[]): (role: Role) => boolean {
  const held = effectiveRoles(roles);
  return (role) => held.includes(role);
}

describe('referencedByOtherSide', () => {
  it('returns the sentence of the refusal, which names the resource and the missing role', () => {
    expect(referencedByOtherSide(refused)).toBe(refused.message);
  });

  it('reads the code under its name until 12.0 as well', () => {
    const older: Record<string, unknown> = { ...refused };
    delete older['errorCode'];

    expect(referencedByOtherSide(older)).toBe(refused.message);
  });

  it('is undefined for any other error', () => {
    expect(
      referencedByOtherSide({ statusCode: 403, message: 'Forbidden resource' })
    ).toBeUndefined();
    expect(
      referencedByOtherSide({ statusCode: 409, message: 'In use', errorCode: 'TRUST_LIST_IN_USE' })
    ).toBeUndefined();
    expect(referencedByOtherSide(new TypeError('Failed to fetch'))).toBeUndefined();
  });

  it('still says why when the refusal carries no message', () => {
    expect(referencedByOtherSide({ statusCode: 403, errorCode: 'REFERENCED_BY_OTHER_SIDE' })).toBe(
      'A side you do not manage uses this, so changing it needs its role.'
    );
  });
});

describe('otherSideUsesSeen', () => {
  const seen = { issuance: '1 credential config', presentation: '2 verification configs' };

  it('keeps the sides the caller does not manage, with what the page found', () => {
    expect(otherSideUsesSeen(roleCheck('issuance:manage', 'presentation:read'), seen)).toEqual([
      { side: 'presentation', role: 'presentation:manage', by: '2 verification configs' },
    ]);
  });

  it('is empty for a caller who manages every side that uses the resource', () => {
    expect(otherSideUsesSeen(roleCheck('tenant:admin'), seen)).toEqual([]);
    expect(
      otherSideUsesSeen(roleCheck('issuance:manage'), {
        issuance: '1 credential config',
        presentation: '',
      })
    ).toEqual([]);
  });
});

describe('otherSideReason', () => {
  it('names the use, what the page found and the role, in the terms of the refusal', () => {
    expect(
      otherSideReason('This trust list', [
        { side: 'presentation', role: 'presentation:manage', by: '2 verification configs' },
      ])
    ).toBe(
      'This trust list is used for presentations (2 verification configs), so changing it also needs the presentation:manage role, which you do not have. tenant:admin includes it.'
    );
  });

  it('names both sides for a caller who manages neither', () => {
    expect(
      otherSideReason('This trust anchor', [
        { side: 'issuance', role: 'issuance:manage', by: 'the issuance configuration' },
        { side: 'presentation', role: 'presentation:manage', by: '1 verification config' },
      ])
    ).toBe(
      'This trust anchor is used for issuance (the issuance configuration) and presentations (1 verification config), so changing it also needs the issuance:manage and presentation:manage roles, which you do not have. tenant:admin includes them.'
    );
  });

  it('is empty without uses', () => {
    expect(otherSideReason('This trust list', [])).toBe('');
  });
});
