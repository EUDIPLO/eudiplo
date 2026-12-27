import { effectiveRoles } from './role-grants';
import { describe, expect, it } from 'vitest';
import { sidesNotManaged } from './resource-roles';

const holds = (roles: string[]) => (role: string) => effectiveRoles(roles).includes(role);

describe('sidesNotManaged', () => {
  it('names the sides whose manage role the caller lacks, each once', () => {
    expect(
      sidesNotManaged(holds(['issuance:manage']), ['presentation', 'issuance', 'presentation'])
    ).toEqual(['presentation']);
    expect(sidesNotManaged(holds(['presentation:read']), ['presentation', 'issuance'])).toEqual([
      'issuance',
      'presentation',
    ]);
  });

  it('names none for tenant:admin, which includes both manage roles', () => {
    expect(sidesNotManaged(holds(['tenant:admin']), ['issuance', 'presentation'])).toEqual([]);
  });
});
