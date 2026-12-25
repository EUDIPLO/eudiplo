import { Injector } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { CredentialConfigService } from '../issuance/credential-config/credential-config.service';
import { IssuanceConfigService } from '../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../services/jwt.service';
import { effectiveRoles } from '../services/role-grants';
import { trustListOtherSideNotice } from './trust-list-other-side';

const list = { id: 'membership-issuers', tenantId: 'membership-demo' };

const credentialConfig = {
  id: 'membership-card',
  schemaMeta: { trustedAuthorities: [{ trustListId: list.id }] },
};
const verificationConfig = {
  id: 'door-check',
  dcql_query: {
    credentials: [
      { trusted_authorities: [{ type: 'etsi_tl', values: [{ trustListId: list.id }] }] },
    ],
  },
};
const issuanceConfig = { walletProviderTrustLists: [{ trustListId: list.id }] };

/** An injector whose services answer what the tenant stores, for a caller with `roles`. */
function setup(
  roles: string[],
  stored: {
    credentialConfigs?: () => Promise<unknown[]>;
    issuanceConfig?: () => Promise<unknown>;
    presentationConfigs?: () => Promise<unknown[]>;
  } = {}
) {
  const held = effectiveRoles(roles);
  const credentialConfigs = vi.fn(stored.credentialConfigs ?? (async () => []));
  const issuance = vi.fn(stored.issuanceConfig ?? (async () => undefined));
  const presentationConfigs = vi.fn(stored.presentationConfigs ?? (async () => []));
  const injector = Injector.create({
    providers: [
      {
        provide: JwtService,
        useValue: {
          hasRole: (role: string | string[]) => [role].flat().some((r) => held.includes(r)),
        },
      },
      { provide: CredentialConfigService, useValue: { loadConfigurations: credentialConfigs } },
      { provide: IssuanceConfigService, useValue: { getConfig: issuance } },
      {
        provide: PresentationManagementService,
        useValue: { loadConfigurations: presentationConfigs },
      },
    ],
  });
  return { injector, credentialConfigs, issuance, presentationConfigs };
}

describe('trustListOtherSideNotice', () => {
  it('names the verification configs of a side the caller reads but does not manage', async () => {
    const { injector, credentialConfigs, issuance } = setup(
      ['issuance:manage', 'presentation:read'],
      { presentationConfigs: async () => [verificationConfig, { id: 'other' }] }
    );

    expect(await trustListOtherSideNotice(injector, list)).toBe(
      'The presentation side uses this trust list (1 verification config), so changing it also needs the presentation:manage role, which you do not have. tenant:admin includes it.'
    );
    // The caller's own side is not looked up.
    expect(credentialConfigs).not.toHaveBeenCalled();
    expect(issuance).not.toHaveBeenCalled();
  });

  it('names credential configs and the issuance configuration for the issuance side', async () => {
    const { injector } = setup(['presentation:manage', 'issuance:read'], {
      credentialConfigs: async () => [credentialConfig],
      issuanceConfig: async () => issuanceConfig,
    });

    expect(await trustListOtherSideNotice(injector, list)).toBe(
      'The issuance side uses this trust list (1 credential config and the issuance configuration), so changing it also needs the issuance:manage role, which you do not have. tenant:admin includes it.'
    );
  });

  it('asks nothing of the backend for a caller who manages both sides', async () => {
    const { injector, credentialConfigs, issuance, presentationConfigs } = setup(['tenant:admin'], {
      credentialConfigs: async () => [credentialConfig],
      presentationConfigs: async () => [verificationConfig],
    });

    expect(await trustListOtherSideNotice(injector, list)).toBe('');
    expect(credentialConfigs).not.toHaveBeenCalled();
    expect(issuance).not.toHaveBeenCalled();
    expect(presentationConfigs).not.toHaveBeenCalled();
  });

  it('says nothing about a side it cannot read, or whose lookup failed', async () => {
    const unreadable = setup(['issuance:manage'], {
      presentationConfigs: async () => [verificationConfig],
    });
    expect(await trustListOtherSideNotice(unreadable.injector, list)).toBe('');
    expect(unreadable.presentationConfigs).not.toHaveBeenCalled();

    const failed = setup(['issuance:manage', 'presentation:read'], {
      presentationConfigs: async () => {
        throw new Error('503');
      },
    });
    expect(await trustListOtherSideNotice(failed.injector, list)).toBe('');
  });
});
