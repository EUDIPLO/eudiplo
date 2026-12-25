import type { Injector } from '@angular/core';
import { otherSideReason, otherSideUsesSeen } from '../common/other-side';
import { CredentialConfigService } from '../issuance/credential-config/credential-config.service';
import { IssuanceConfigService } from '../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../services/jwt.service';
import type { Role } from '../services/role-grants';
import { type ConfigurationSide, SIDE_MANAGE_ROLE } from '../services/resource-roles';
import {
  type ManagedTrustList,
  type WalletProviderTrustListSource,
  credentialConfigReferencesTrustList,
  issuanceConfigReferencesTrustList,
  presentationConfigReferencesTrustList,
} from './trust-list-reference';

const SIDE_READ_ROLE = {
  issuance: 'issuance:read',
  presentation: 'presentation:read',
} as const satisfies Record<ConfigurationSide, string>;

function counted(count: number, noun: string): string {
  return count ? `${count} ${noun}${count === 1 ? '' : 's'}` : '';
}

/** What a page found referencing a trust list. */
export interface TrustListReferencesFound {
  credentialConfigs: number;
  /** Whether the issuance configuration checks wallet attestations against the list. */
  issuanceConfig: boolean;
  verificationConfigs: number;
}

/**
 * The references by the side they belong to, as a sentence names them, such as
 * "1 credential config and the issuance configuration"; '' for a side without any.
 */
export function trustListUsesBySide(
  found: TrustListReferencesFound
): Record<ConfigurationSide, string> {
  return {
    issuance: [
      counted(found.credentialConfigs, 'credential config'),
      found.issuanceConfig ? 'the issuance configuration' : '',
    ]
      .filter(Boolean)
      .join(' and '),
    presentation: counted(found.verificationConfigs, 'verification config'),
  };
}

/**
 * The sentence that says which side the caller does not manage references the list, so that
 * the backend refuses to update it; '' when no such side does.
 */
export function trustListOtherSideReason(
  hasRole: (role: Role) => boolean,
  uses: Record<ConfigurationSide, string>
): string {
  return otherSideReason('this trust list', otherSideUsesSeen(hasRole, uses));
}

/** What the issuance side holds that references the list. */
async function issuanceReferences(
  injector: Injector,
  list: ManagedTrustList
): Promise<Partial<TrustListReferencesFound>> {
  const [configs, issuanceConfig] = await Promise.all([
    injector.get(CredentialConfigService).loadConfigurations(),
    injector.get(IssuanceConfigService).getConfig() as Promise<
      WalletProviderTrustListSource | undefined
    >,
  ]);
  return {
    credentialConfigs: configs.filter((config) => credentialConfigReferencesTrustList(config, list))
      .length,
    issuanceConfig: issuanceConfigReferencesTrustList(issuanceConfig, list),
  };
}

/** What the presentation side holds that references the list. */
async function presentationReferences(
  injector: Injector,
  list: ManagedTrustList
): Promise<Partial<TrustListReferencesFound>> {
  const configs = await injector.get(PresentationManagementService).loadConfigurations();
  return {
    verificationConfigs: configs.filter((config) =>
      presentationConfigReferencesTrustList(config, list)
    ).length,
  };
}

/**
 * For the form of a stored trust list: the sentence that says which side the caller does not
 * manage references the list, so that the backend refuses the save; '' when none is found.
 *
 * Only a side the caller reads without managing is looked up, so a caller who manages both
 * sides sends no request, and none reads the issuance configuration with `issuance:manage`,
 * which would store the default one. A lookup that fails counts as nothing found: the backend
 * still refuses such a save and says why.
 */
export async function trustListOtherSideNotice(
  injector: Injector,
  list: ManagedTrustList
): Promise<string> {
  const jwt = injector.get(JwtService);
  const lookups: Record<ConfigurationSide, typeof issuanceReferences> = {
    issuance: issuanceReferences,
    presentation: presentationReferences,
  };
  const found: TrustListReferencesFound = {
    credentialConfigs: 0,
    issuanceConfig: false,
    verificationConfigs: 0,
  };
  await Promise.all(
    (Object.keys(lookups) as ConfigurationSide[])
      .filter((side) => !jwt.hasRole(SIDE_MANAGE_ROLE[side]) && jwt.hasRole(SIDE_READ_ROLE[side]))
      .map(async (side) => {
        Object.assign(found, await lookups[side](injector, list).catch(() => ({})));
      })
  );
  return trustListOtherSideReason((role) => jwt.hasRole(role), trustListUsesBySide(found));
}
