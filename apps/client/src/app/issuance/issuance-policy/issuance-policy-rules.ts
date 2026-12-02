import type { IssuancePolicyRulesDto } from '@eudiplo/sdk-core';
import { formatDuration } from '../../utils/duration';
import { KEY_ATTESTATION_LEVELS } from '../credential-config/credential-config.types';

export type IssuancePolicyRules = IssuancePolicyRulesDto;
export type IssuanceMode = NonNullable<IssuancePolicyRules['issuanceMode']>;

/** The OID of a policy, as the backend accepts it: dotted decimal under arc 0, 1 or 2. */
export const POLICY_OID_PATTERN = /^[0-2](\.(0|[1-9]\d*))+$/;

/** The ID of a policy, as the backend accepts it. */
export const POLICY_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * Key storage levels of a key attestation (`key_storage`) that a policy can accept: the levels the
 * credential config form offers, so a policy never asks for a level no configuration can require.
 */
export const KEY_STORAGE_LEVELS: readonly { value: string; label: string }[] =
  KEY_ATTESTATION_LEVELS;

/** How credentials under a policy are issued, as the mode select names them. */
export const ISSUANCE_MODES: readonly { value: IssuanceMode; label: string; hint: string }[] = [
  {
    value: 'immediate',
    label: 'Immediate',
    hint: 'A credential request that would be deferred is refused; credential configurations may not require approval.',
  },
  {
    value: 'deferred',
    label: 'Deferred',
    hint: 'Requires an attribute provider, which decides when the credential is ready.',
  },
  {
    value: 'deferred-with-approval',
    label: 'Deferred with approval',
    hint: 'Requires approval on the credential configuration: every credential waits for a person with the issuance:approve role.',
  },
];

/** One rule of a policy as the show page lists it. */
export interface RuleLine {
  label: string;
  value: string;
}

function keyStorageLabel(value: string): string {
  return KEY_STORAGE_LEVELS.find((level) => level.value === value)?.label ?? value;
}

/**
 * The rules a policy sets, in the order of the form; a rule left out does not
 * restrict anything and is not listed.
 */
export function describeRules(rules: IssuancePolicyRules | undefined | null): RuleLine[] {
  if (!rules) return [];
  const lines: RuleLine[] = [];
  if (rules.requiredPresentationConfigId)
    lines.push({
      label: 'Required presentation',
      value: rules.requiredPresentationConfigId,
    });
  if (rules.walletAttestationRequired !== undefined)
    lines.push({
      label: 'Wallet attestation',
      value: rules.walletAttestationRequired ? 'Required' : 'Not required',
    });
  if (rules.acceptedWalletProviderTrustListIds?.length)
    lines.push({
      label: 'Accepted wallet provider trust lists',
      value: rules.acceptedWalletProviderTrustListIds.join(', '),
    });
  if (rules.keyAttestationRequired !== undefined)
    lines.push({
      label: 'Key attestation',
      value: rules.keyAttestationRequired ? 'Required' : 'Not required',
    });
  if (rules.acceptedKeyStorageLevels?.length)
    lines.push({
      label: 'Accepted key storage levels',
      value: rules.acceptedKeyStorageLevels.map(keyStorageLabel).join(', '),
    });
  if (rules.maxCredentialLifetimeSeconds !== undefined)
    lines.push({
      label: 'Longest credential lifetime',
      value: formatDuration(rules.maxCredentialLifetimeSeconds),
    });
  if (rules.statusManagementRequired !== undefined)
    lines.push({
      label: 'Status management',
      value: rules.statusManagementRequired ? 'Required' : 'Not required',
    });
  if (rules.issuanceMode)
    lines.push({
      label: 'Issuance mode',
      value:
        ISSUANCE_MODES.find((mode) => mode.value === rules.issuanceMode)?.label ??
        rules.issuanceMode,
    });
  return lines;
}
