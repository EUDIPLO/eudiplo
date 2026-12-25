import { describe, expect, it } from 'vitest';
import {
  changeErrorMessage,
  otherSideReason,
  otherSideRefusal,
  otherSideUsesOf,
  otherSideUsesSeen,
} from './other-side';
import { effectiveRoles } from '../services/role-grants';

/** The 403 the backend answers when a side the caller does not manage uses the resource. */
const refusal = {
  statusCode: 403,
  errorCode: 'USED_BY_OTHER_SIDE',
  code: 'USED_BY_OTHER_SIDE',
  message:
    'Webhook endpoint "hook" is used by the presentation side, so changing it needs presentation:manage as well (tenant:admin includes both)',
  sides: ['presentation'],
  requiredRoles: ['presentation:manage'],
};

const holds = (roles: string[]) => (role: string) => effectiveRoles(roles).includes(role);

describe('otherSideUsesOf', () => {
  it('reads the sides and roles of a USED_BY_OTHER_SIDE answer', () => {
    expect(otherSideUsesOf(refusal)).toEqual([
      { side: 'presentation', role: 'presentation:manage' },
    ]);
  });

  it('reads an answer of a backend that sends the code as `code` alone', () => {
    const older: Record<string, unknown> = { ...refusal };
    delete older['errorCode'];
    expect(otherSideUsesOf(older)).toHaveLength(1);
  });

  it('falls back to the manage role of a side the answer names no role for', () => {
    expect(otherSideUsesOf({ ...refusal, sides: ['issuance'], requiredRoles: undefined })).toEqual([
      { side: 'issuance', role: 'issuance:manage' },
    ]);
  });

  it('is empty for another refusal, an unknown side and an error without a body', () => {
    expect(otherSideUsesOf({ statusCode: 403, message: 'Forbidden' })).toEqual([]);
    expect(otherSideUsesOf({ ...refusal, sides: ['wallet'] })).toEqual([]);
    expect(otherSideUsesOf(new TypeError('Failed to fetch'))).toEqual([]);
    expect(otherSideUsesOf(undefined)).toEqual([]);
  });
});

describe('otherSideUsesSeen', () => {
  const seen = { issuance: '1 credential config', presentation: '2 verification configs' };

  it('keeps the uses of the side the caller does not manage', () => {
    expect(otherSideUsesSeen(holds(['issuance:manage', 'presentation:read']), seen)).toEqual([
      { side: 'presentation', role: 'presentation:manage', by: '2 verification configs' },
    ]);
  });

  it('is empty when the caller manages every side that uses it, or none uses it', () => {
    expect(otherSideUsesSeen(holds(['tenant:admin']), seen)).toEqual([]);
    expect(
      otherSideUsesSeen(holds(['issuance:manage']), {
        issuance: '1 credential config',
        presentation: '',
      })
    ).toEqual([]);
  });
});

describe('otherSideReason', () => {
  it('names the side, what uses the resource and the role the change needs', () => {
    expect(
      otherSideReason('this trust list', [
        { side: 'presentation', role: 'presentation:manage', by: '2 verification configs' },
      ])
    ).toBe(
      'The presentation side uses this trust list (2 verification configs), so changing it also needs the presentation:manage role, which you do not have. tenant:admin includes it.'
    );
  });

  it('names both sides and another action', () => {
    expect(
      otherSideReason(
        'this webhook endpoint',
        [
          { side: 'issuance', role: 'issuance:manage' },
          { side: 'presentation', role: 'presentation:manage' },
        ],
        'deleting it'
      )
    ).toBe(
      'The issuance and presentation sides use this webhook endpoint, so deleting it also needs the issuance:manage and presentation:manage roles, which you do not have. tenant:admin includes them.'
    );
  });

  it('is empty without uses', () => {
    expect(otherSideReason('this trust list', [])).toBe('');
  });
});

describe('otherSideRefusal and changeErrorMessage', () => {
  it('words a USED_BY_OTHER_SIDE answer from its sides and roles, not from its message', () => {
    const message = otherSideRefusal(
      refusal,
      'Failed to delete webhook endpoint',
      'this webhook endpoint',
      'deleting it'
    );
    expect(message).toBe(
      'Failed to delete webhook endpoint: the presentation side uses this webhook endpoint, so deleting it also needs the presentation:manage role, which you do not have. tenant:admin includes it.'
    );
    expect(message).not.toContain('"hook"');
  });

  it('leaves any other error to the usual message', () => {
    const conflict = { statusCode: 409, message: 'Still referenced' };
    expect(otherSideRefusal(conflict, 'Failed to save', 'this trust list')).toBeUndefined();
    expect(changeErrorMessage(conflict, 'Failed to save', 'this trust list')).toBe(
      'Failed to save: Still referenced'
    );
    expect(changeErrorMessage(refusal, 'Failed to save', 'this trust list')).toContain(
      'the presentation side uses this trust list'
    );
  });
});
