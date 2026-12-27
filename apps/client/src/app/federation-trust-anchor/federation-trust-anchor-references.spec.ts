import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IssuanceConfigService } from '../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../services/jwt.service';
import { effectiveRoles } from '../services/role-grants';
import { FederationTrustAnchorReferences } from './federation-trust-anchor-references';
import { answerIssuerMetadata } from '../issuance/issuance-config/issuance-config.testing';

const entityId = 'https://ta.example';

describe('FederationTrustAnchorReferences', () => {
  /**
   * The references of a tenant whose issuance configuration names the trust anchor. `stored` is
   * what the issuer metadata tells about it: stored, none stored (false) or nothing ('unknown').
   */
  function setup(roles: string[], stored: boolean | 'unknown' = true) {
    TestBed.configureTestingModule({
      providers: [
        FederationTrustAnchorReferences,
        {
          provide: JwtService,
          useValue: {
            // Reads `roles` at each call, so a test can change what the caller holds.
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
            getTenantId: () => 'tenant',
          },
        },
        {
          provide: PresentationManagementService,
          useValue: { loadConfigurations: async () => [] },
        },
      ],
    });
    const issuanceConfigService = TestBed.inject(IssuanceConfigService);
    const isStored = answerIssuerMetadata(issuanceConfigService, stored);
    const getConfig = vi
      .spyOn(issuanceConfigService, 'getConfig')
      .mockResolvedValue({ federation: { trustAnchors: [{ entityId }] } } as never);
    return {
      references: TestBed.inject(FederationTrustAnchorReferences),
      getConfig,
      isStored,
      /** Changes what the issuer metadata says from now on. */
      answer: (now: boolean | 'unknown') => answerIssuerMetadata(issuanceConfigService, now),
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const managers = [
    [['tenant:admin']],
    [['issuance:manage']],
    [['issuance:manage', 'presentation:read']],
  ];

  it('finds the issuance configuration that names the trust anchor for a caller who only reads it', async () => {
    const { references, getConfig } = setup(['presentation:manage', 'issuance:read']);

    await references.load(entityId);

    expect(references.issuanceConfigLookup).toBe('read');
    expect(getConfig).toHaveBeenCalledOnce();
    expect(references.describe()).toBe('the issuance configuration');
    expect(references.otherSideNotice()).toContain('the issuance configuration');
  });

  // Such a caller's read stores nothing, so a proxy in front of the issuer metadata costs no answer.
  it('reads for a caller who does not manage the issuance configuration when it cannot tell whether one is stored', async () => {
    const { references, getConfig } = setup(['presentation:manage', 'issuance:read'], 'unknown');

    await references.load(entityId);

    expect(references.issuanceConfigLookup).toBe('read');
    expect(getConfig).toHaveBeenCalledOnce();
    expect(references.issuance).toEqual({ loading: false, failed: false, found: true });
    expect(references.otherSideNotice()).toContain('the issuance configuration');
  });

  it('knows from a refusal that the issuance configuration names the trust anchor, without a lookup', async () => {
    const { references } = setup(['tenant:admin'], 'unknown');
    await references.load(entityId);
    expect(references.issuanceReferenceToRemove).toBe(false);
    const refused = {
      statusCode: 409,
      errorCode: 'FEDERATION_TRUST_ANCHOR_IN_USE',
      message: 'Federation trust anchor "ta" is still named by the issuance configuration.',
    };

    references.keepRefusal({ ...refused, references: [{ kind: 'PresentationConfig', id: 'pid' }] });
    expect(references.issuanceReferenceToRemove).toBe(false);

    references.keepRefusal({ ...refused, references: [{ kind: 'IssuanceConfig' }] });
    expect(references.issuanceReferenceToRemove).toBe(true);

    // The next attempt forgets it.
    references.keepRefusal();
    expect(references.issuanceReferenceToRemove).toBe(false);
  });

  it('is complete only when it looked into both sides', async () => {
    const all = setup(['tenant:admin']);
    await all.references.load(entityId);
    expect(all.references.complete).toBe(true);
    TestBed.resetTestingModule();

    const notRead = setup(['tenant:admin'], 'unknown');
    await notRead.references.load(entityId);
    expect(notRead.references.complete).toBe(false);
    TestBed.resetTestingModule();

    const oneSide = setup(['issuance:manage']);
    await oneSide.references.load(entityId);
    expect(oneSide.references.complete).toBe(false);
    TestBed.resetTestingModule();

    // A tenant that only verifies: no issuance configuration is the whole answer for that side.
    const verifier = setup(['tenant:admin'], false);
    await verifier.references.load(entityId);
    expect(verifier.references.complete).toBe(true);
    TestBed.resetTestingModule();

    const failed = setup(['tenant:admin']);
    vi.spyOn(TestBed.inject(PresentationManagementService), 'loadConfigurations').mockRejectedValue(
      new Error('offline')
    );
    await failed.references.load(entityId);
    expect(failed.references.complete).toBe(false);
  });

  // Reading a stored configuration stores nothing, also for a caller who manages it.
  it.each(managers)('finds it in a stored issuance configuration as %j', async (roles) => {
    const { references, getConfig } = setup(roles);

    await references.load(entityId);

    expect(references.issuanceConfigLookup).toBe('read');
    expect(getConfig).toHaveBeenCalledOnce();
    expect(references.issuance).toEqual({ loading: false, failed: false, found: true });
    expect(references.describe()).toBe('the issuance configuration');
  });

  // GET /api/issuer/config stores the default configuration for a caller with issuance:manage.
  it.each(managers)(
    'does not read the issuance configuration of a tenant that has none stored as %j: nothing names the trust anchor',
    async (roles) => {
      const { references, getConfig } = setup(roles, false);

      await references.load(entityId);

      expect(references.issuanceConfigLookup).toBe('none-stored');
      expect(getConfig).not.toHaveBeenCalled();
      expect(references.issuance).toEqual({ loading: false, failed: false, found: false });
      expect(references.describe()).toBe('');
    }
  );

  it.each(managers)(
    'does not read the issuance configuration as %j when it cannot tell whether one is stored, and finds nothing in it',
    async (roles) => {
      const { references, getConfig } = setup(roles, 'unknown');

      await references.load(entityId);

      expect(references.issuanceConfigLookup).toBe('not-read');
      expect(getConfig).not.toHaveBeenCalled();
      expect(references.issuance).toEqual({ loading: false, failed: false, found: false });
      expect(references.describe()).toBe('');
    }
  );

  it('does not ask for the issuance configuration without the role to read it', async () => {
    const { references, getConfig, isStored } = setup(['presentation:manage']);

    await references.load(entityId);

    expect(references.issuanceConfigLookup).toBe('needs-read-role');
    expect(isStored).not.toHaveBeenCalled();
    expect(getConfig).not.toHaveBeenCalled();
    expect(references.describe()).toBe('');
  });

  it('drops what it found when a later lookup does not read the issuance configuration', async () => {
    const roles = ['presentation:manage', 'issuance:read'];
    const { references, getConfig, answer } = setup(roles);
    await references.load(entityId);
    expect(references.describe()).toBe('the issuance configuration');

    // Another sign-in in the same tab, now with the role that manages it, while the issuer
    // metadata does not answer.
    roles.push('issuance:manage');
    answer('unknown');
    await references.load(entityId);

    expect(getConfig).toHaveBeenCalledOnce();
    expect(references.issuanceConfigLookup).toBe('not-read');
    expect(references.describe()).toBe('');
    expect(references.otherSideNotice()).toBe('');
  });

  it('drops what an earlier lookup found when a later one fails', async () => {
    const { references, getConfig } = setup(['issuance:manage']);
    await references.load(entityId);
    expect(references.describe()).toBe('the issuance configuration');

    getConfig.mockRejectedValueOnce(new Error('offline'));
    await references.load(entityId);

    expect(references.issuance).toEqual({ loading: false, failed: true, found: false });
    expect(references.describe()).toBe('');
  });

  it('says that a lookup failed, and drops that with the next one', async () => {
    const { references, getConfig } = setup(['issuance:manage']);
    getConfig.mockRejectedValueOnce(new Error('offline'));
    await references.load(entityId);
    expect(references.issuance.failed).toBe(true);
    expect(references.issuanceConfigLookup).toBeUndefined();

    await references.load(entityId);

    expect(references.issuance).toEqual({ loading: false, failed: false, found: true });
    expect(references.issuanceConfigLookup).toBe('read');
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
