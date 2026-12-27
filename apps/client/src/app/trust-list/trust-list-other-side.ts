import type { Injector } from '@angular/core';
import { otherSideReason, otherSideUsesSeen } from '../common/other-side';
import { CredentialConfigService } from '../issuance/credential-config/credential-config.service';
import {
  type IssuanceConfigLookup,
  IssuanceConfigService,
} from '../issuance/issuance-config/issuance-config.service';
import { PresentationManagementService } from '../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../services/jwt.service';
import type { Role } from '../services/role-grants';
import {
  type ConfigurationSide,
  SIDE_MANAGE_ROLE,
  SIDE_READ_ROLE,
} from '../services/resource-roles';
import { joinList } from '../utils/join-list';
import {
  type ManagedTrustList,
  type WalletProviderTrustListSource,
  credentialConfigReferencesTrustList,
  issuanceConfigReferencesTrustList,
  presentationConfigReferencesTrustList,
} from './trust-list-reference';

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

/** The references as a sentence names them, by the side they belong to. */
function referenceNames(found: TrustListReferencesFound): Record<ConfigurationSide, string[]> {
  return {
    issuance: [
      counted(found.credentialConfigs, 'credential config'),
      found.issuanceConfig ? 'the issuance configuration' : '',
    ].filter(Boolean),
    presentation: [counted(found.verificationConfigs, 'verification config')].filter(Boolean),
  };
}

/**
 * The references by the side they belong to, such as "1 credential config and the issuance
 * configuration"; '' for a side without any.
 */
export function trustListUsesBySide(
  found: TrustListReferencesFound
): Record<ConfigurationSide, string> {
  const names = referenceNames(found);
  return { issuance: joinList(names.issuance), presentation: joinList(names.presentation) };
}

/** All of them in one list, such as "1 credential config, the issuance configuration and 2 verification configs". */
export function trustListUses(found: TrustListReferencesFound): string {
  const names = referenceNames(found);
  return joinList([...names.issuance, ...names.presentation]);
}

/**
 * The sentence that says which side the caller does not manage references the list, so that
 * the backend refuses to update it; '' when no such side does.
 */
export function trustListOtherSideReason(
  hasRole: (role: Role) => boolean,
  uses: Record<ConfigurationSide, string>
): string {
  return otherSideReason('This trust list', otherSideUsesSeen(hasRole, uses));
}

/**
 * What the issuance side holds that references the list; a request that fails finds nothing,
 * and so does the issuance configuration when it is not read
 * (`IssuanceConfigService.lookUpStoredConfig`).
 */
async function issuanceReferences(
  injector: Injector,
  list: ManagedTrustList
): Promise<Partial<TrustListReferencesFound>> {
  const [configs, issuanceConfig] = await Promise.all([
    injector
      .get(CredentialConfigService)
      .loadConfigurations()
      .catch(() => []),
    lookUpIssuanceConfigReference(injector.get(IssuanceConfigService), list).catch(() => undefined),
  ]);
  return {
    credentialConfigs: configs.filter((config) => credentialConfigReferencesTrustList(config, list))
      .length,
    issuanceConfig: issuanceConfig?.references ?? false,
  };
}

/**
 * Whether the stored issuance configuration checks wallet attestations against the list, and
 * how the lookup ended (`IssuanceConfigService.lookUpStoredConfig`). Rejects when the read fails.
 */
export async function lookUpIssuanceConfigReference(
  issuanceConfigService: IssuanceConfigService,
  list: ManagedTrustList
): Promise<{ lookup: IssuanceConfigLookup; references: boolean }> {
  const { lookup, config } = await issuanceConfigService.lookUpStoredConfig();
  return {
    lookup,
    references: issuanceConfigReferencesTrustList(
      config as WalletProviderTrustListSource | undefined,
      list
    ),
  };
}

/** What the presentation side holds that references the list; a request that fails finds nothing. */
async function presentationReferences(
  injector: Injector,
  list: ManagedTrustList
): Promise<Partial<TrustListReferencesFound>> {
  const configs = await injector
    .get(PresentationManagementService)
    .loadConfigurations()
    .catch(() => []);
  return {
    verificationConfigs: configs.filter((config) =>
      presentationConfigReferencesTrustList(config, list)
    ).length,
  };
}

/**
 * For the form of a stored trust list: what references the list on the sides the caller reads
 * without managing, by side, for {@link trustListOtherSideReason}.
 *
 * Only such a side is looked up, so a caller who manages both sides sends no request.
 * A request that fails counts as nothing found: the backend still refuses such a save and says
 * why.
 */
export async function trustListUsesSeen(
  injector: Injector,
  list: ManagedTrustList
): Promise<Record<ConfigurationSide, string>> {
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
        Object.assign(found, await lookups[side](injector, list));
      })
  );
  return trustListUsesBySide(found);
}
