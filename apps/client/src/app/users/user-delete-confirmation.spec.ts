import { describe, expect, it } from 'vitest';

import { userDeleteQuestion } from './user-delete-confirmation';

describe('userDeleteQuestion', () => {
  it('says that an account EUDIPLO created is deleted for good', () => {
    const question = userDeleteQuestion({
      username: 'alice',
      createdByEudiplo: true,
      roles: ['audit:read'],
    });

    expect(question).toMatch(/^Delete user "alice"\?/);
    expect(question).toContain('deleted in Keycloak and cannot be restored');
  });

  it.each([true, false])(
    'says that an account can still manage tenants (created by EUDIPLO: %s)',
    (createdByEudiplo) => {
      const question = userDeleteQuestion({
        username: 'olga',
        createdByEudiplo,
        roles: ['tenants:manage'],
      });

      expect(question).toContain('stays in Keycloak with its roles');
      expect(question).toContain('can still manage all tenants');
      expect(question).not.toContain('cannot be restored');
    }
  );

  it('says that any other account stays in Keycloak', () => {
    const question = userDeleteQuestion({
      username: 'alice',
      createdByEudiplo: false,
      roles: ['audit:read'],
    });

    expect(question).toMatch(/^Delete user "alice"\?/);
    expect(question).toContain('stays in Keycloak and only loses access to this tenant');
    expect(question).not.toContain('cannot be restored');
  });
});
