import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IssuanceConfigService } from '../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../services/jwt.service';
import { effectiveRoles } from '../services/role-grants';
import { FederationTrustAnchorReferences } from './federation-trust-anchor-references';

const entityId = 'https://ta.example';

describe('FederationTrustAnchorReferences', () => {
  /** The references of a tenant whose issuance configuration names the trust anchor. */
  function setup(roles: string[]) {
    TestBed.configureTestingModule({
      providers: [
        FederationTrustAnchorReferences,
        {
          provide: JwtService,
          useValue: {
            // Reads `roles` at each call, so a test can change what the caller holds.
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
          },
        },
        {
          provide: PresentationManagementService,
          useValue: { loadConfigurations: async () => [] },
        },
      ],
    });
    const getConfig = vi
      .spyOn(TestBed.inject(IssuanceConfigService), 'getConfig')
      .mockResolvedValue({ federation: { trustAnchors: [{ entityId }] } } as never);
    return { references: TestBed.inject(FederationTrustAnchorReferences), getConfig };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('finds the issuance configuration that names the trust anchor for a caller who only reads it', async () => {
    const { references, getConfig } = setup(['presentation:manage', 'issuance:read']);

    await references.load(entityId);

    expect(references.issuanceConfigLookup).toBe('read');
    expect(getConfig).toHaveBeenCalledOnce();
    expect(references.describe()).toBe('the issuance configuration');
    expect(references.otherSideNotice()).toContain('the issuance configuration');
  });

  // GET /api/issuer/config stores the default configuration for a caller with issuance:manage.
  it.each([[['tenant:admin']], [['issuance:manage']], [['issuance:manage', 'presentation:read']]])(
    'does not read the issuance configuration as %j, and finds nothing in it',
    async (roles) => {
      const { references, getConfig } = setup(roles);

      await references.load(entityId);

      expect(references.issuanceConfigLookup).toBe('would-store-default');
      expect(getConfig).not.toHaveBeenCalled();
      expect(references.issuance).toEqual({ loading: false, failed: false, found: false });
      expect(references.describe()).toBe('');
    }
  );

  it('does not read the issuance configuration without the role to read it', async () => {
    const { references, getConfig } = setup(['presentation:manage']);

    await references.load(entityId);

    expect(references.issuanceConfigLookup).toBe('needs-read-role');
    expect(getConfig).not.toHaveBeenCalled();
    expect(references.describe()).toBe('');
  });

  it('drops what it found once the caller manages the issuance configuration', async () => {
    const roles = ['presentation:manage', 'issuance:read'];
    const { references, getConfig } = setup(roles);
    await references.load(entityId);
    expect(references.describe()).toBe('the issuance configuration');

    // Another sign-in in the same tab, now with the role that manages it.
    roles.push('issuance:manage');
    await references.load(entityId);

    expect(getConfig).toHaveBeenCalledOnce();
    expect(references.describe()).toBe('');
    expect(references.otherSideNotice()).toBe('');
  });

  it('drops a failed lookup once the caller manages the issuance configuration', async () => {
    const roles = ['issuance:read'];
    const { references, getConfig } = setup(roles);
    getConfig.mockRejectedValueOnce(new Error('offline'));
    await references.load(entityId);
    expect(references.issuance.failed).toBe(true);

    roles.push('issuance:manage');
    await references.load(entityId);

    expect(references.issuance.failed).toBe(false);
  });

  it('keeps what the backend said when it refused for the configurations that name the trust anchor', () => {
    const { references } = setup(['tenant:admin']);

    references.keepRefusal({
      statusCode: 409,
      errorCode: 'FEDERATION_TRUST_ANCHOR_IN_USE',
      message: 'Still named by the issuance configuration.',
    });
    expect(references.refusal).toBe('Still named by the issuance configuration.');

    // Another failure says nothing about the configurations, and neither does a new attempt.
    references.keepRefusal({ statusCode: 409, message: 'Entity ID already registered' });
    expect(references.refusal).toBe('');

    // The backend throws with `code`; the client reads either name.
    references.keepRefusal({
      statusCode: 409,
      code: 'FEDERATION_TRUST_ANCHOR_IN_USE',
      message: 'In use.',
    });
    expect(references.refusal).toBe('In use.');
    references.keepRefusal();
    expect(references.refusal).toBe('');

    // Without a sentence from the backend, the page still says why.
    references.keepRefusal({ statusCode: 409, code: 'FEDERATION_TRUST_ANCHOR_IN_USE' });
    expect(references.refusal).toBe('Configurations still name this trust anchor.');
  });
});
