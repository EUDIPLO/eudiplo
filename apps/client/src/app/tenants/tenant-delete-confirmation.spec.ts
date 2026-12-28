import { afterEach, describe, expect, it, vi } from 'vitest';

import { confirmTenantDelete, tenantDeleteQuestion } from './tenant-delete-confirmation';

describe('tenantDeleteQuestion', () => {
  it('names the tenant by name and ID, says what is deleted and asks for the ID', () => {
    const question = tenantDeleteQuestion({ id: 'acme', name: 'ACME Corp' }, null);

    expect(question).toMatch(/^Delete tenant "ACME Corp" \(acme\) and all its data\?/);
    expect(question).toContain('key chains, configurations, API clients, sessions');
    expect(question).toContain(
      'With Keycloak, its API clients and the user accounts EUDIPLO created'
    );
    expect(question).toContain(
      'Other users, and those who have roles in other applications there or manage tenants, keep their account'
    );
    expect(question).toContain('This cannot be undone.');
    expect(question).toMatch(/Type the tenant ID "acme" to confirm\.$/);
  });

  it('names a tenant whose name is its ID once', () => {
    expect(tenantDeleteQuestion({ id: 'acme', name: 'acme' }, null)).toMatch(
      /^Delete tenant "acme" and all its data\?/
    );
  });

  it.each([
    ['builtin', false, false],
    ['keycloak', true, false],
    ['generic', false, true],
  ] as const)(
    'with auth mode %s says what happens at the identity provider',
    (mode, keycloak, claim) => {
      const question = tenantDeleteQuestion({ id: 'acme' }, mode);

      expect(question.includes('deleted in Keycloak')).toBe(keycloak);
      expect(question.includes('the user accounts EUDIPLO created')).toBe(keycloak);
      expect(question.includes('keep their account and only lose this tenant')).toBe(keycloak);
      expect(question.includes('remove the claim there')).toBe(claim);
      expect(question.includes('configurations, API clients')).toBe(!claim);
      expect(question).toContain('This cannot be undone.');
    }
  );
});

describe('confirmTenantDelete', () => {
  const tenant = { id: 'acme', name: 'ACME Corp' };
  const snackBar = () => ({ open: vi.fn() });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('confirms when the ID is typed, also with surrounding spaces', () => {
    vi.stubGlobal('prompt', () => ' acme ');

    expect(confirmTenantDelete(snackBar() as never, tenant, 'builtin')).toBe(true);
  });

  it('does not confirm a cancel, and says nothing', () => {
    vi.stubGlobal('prompt', () => null);
    const bar = snackBar();

    expect(confirmTenantDelete(bar as never, tenant, 'builtin')).toBe(false);
    expect(bar.open).not.toHaveBeenCalled();
  });

  it('does not confirm the name or another ID, and says so', () => {
    vi.stubGlobal('prompt', () => 'ACME Corp');
    const bar = snackBar();

    expect(confirmTenantDelete(bar as never, tenant, 'builtin')).toBe(false);
    expect(bar.open.mock.lastCall?.[0]).toBe(
      'The ID you typed is not "acme". The tenant was not deleted.'
    );
  });
});
