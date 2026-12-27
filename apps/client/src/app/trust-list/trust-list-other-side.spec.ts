import { Injector } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { CredentialConfigService } from '../issuance/credential-config/credential-config.service';
import { IssuanceConfigService } from '../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../services/jwt.service';
import { effectiveRoles } from '../services/role-grants';
import type { Role } from '../services/role-grants';
import {
  trustListOtherSideReason,
  trustListUses,
  trustListUsesSeen,
} from './trust-list-other-side';
import { answerIssuerMetadata } from '../issuance/issuance-config/issuance-config.testing';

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
          getTenantId: () => 'tenant',
        },
      },
      { provide: CredentialConfigService, useValue: { loadConfigurations: credentialConfigs } },
      // The real service, which decides whether the configuration is read at all.
      { provide: IssuanceConfigService },
      {
        provide: PresentationManagementService,
        useValue: { loadConfigurations: presentationConfigs },
      },
    ],
  });
  // The tenant has a stored issuance configuration, so a caller with the role reads it.
  answerIssuerMetadata(injector.get(IssuanceConfigService), true);
  vi.spyOn(injector.get(IssuanceConfigService), 'getConfig').mockImplementation(issuance as never);
  return { injector, credentialConfigs, issuance, presentationConfigs };
}

/** The notice the form shows for what `trustListUsesSeen` found, as the form builds it. */
async function trustListOtherSideNotice(injector: Injector, trustList: typeof list) {
  const jwt = injector.get(JwtService);
  return trustListOtherSideReason(
    (role: Role) => jwt.hasRole(role),
    await trustListUsesSeen(injector, trustList)
  );
}

describe('trustListUsesSeen', () => {
  it('names the verification configs of a side the caller reads but does not manage', async () => {
    const { injector, credentialConfigs, issuance } = setup(
      ['issuance:manage', 'presentation:read'],
      { presentationConfigs: async () => [verificationConfig, { id: 'other' }] }
    );

    expect(await trustListOtherSideNotice(injector, list)).toBe(
      'This trust list is used for presentations (1 verification config), so changing it also needs the presentation:manage role, which you do not have. tenant:admin includes it.'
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
      'This trust list is used for issuance (1 credential config and the issuance configuration), so changing it also needs the issuance:manage role, which you do not have. tenant:admin includes it.'
    );
  });

  // Such a caller's read stores nothing, so a proxy in front of the issuer metadata costs no answer.
  it('names the issuance configuration when a proxy answers for the issuer metadata', async () => {
    const { injector, issuance } = setup(['presentation:manage', 'issuance:read'], {
      issuanceConfig: async () => issuanceConfig,
    });
    answerIssuerMetadata(injector.get(IssuanceConfigService), 'unknown');

    expect(await trustListOtherSideNotice(injector, list)).toBe(
      'This trust list is used for issuance (the issuance configuration), so changing it also needs the issuance:manage role, which you do not have. tenant:admin includes it.'
    );
    expect(issuance).toHaveBeenCalledOnce();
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

  it('keeps what one request of a side found when the other request of that side fails', async () => {
    const { injector } = setup(['presentation:manage', 'issuance:read'], {
      credentialConfigs: async () => [credentialConfig],
      issuanceConfig: async () => {
        throw new Error('503');
      },
    });

    expect(await trustListUsesSeen(injector, list)).toEqual({
      issuance: '1 credential config',
      presentation: '',
    });
  });
});

describe('trustListUses', () => {
  it('names every kind of reference in one list', () => {
    expect(
      trustListUses({ credentialConfigs: 1, issuanceConfig: true, verificationConfigs: 2 })
    ).toBe('1 credential config, the issuance configuration and 2 verification configs');
    expect(
      trustListUses({ credentialConfigs: 0, issuanceConfig: false, verificationConfigs: 0 })
    ).toBe('');
  });
});
