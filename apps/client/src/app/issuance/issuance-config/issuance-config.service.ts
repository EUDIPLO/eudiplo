import { inject, Injectable } from '@angular/core';
import {
  type IssuanceConfig,
  issuanceConfigControllerGetIssuanceConfigurations,
  issuanceConfigControllerStoreIssuanceConfiguration,
  credentialOfferControllerGetOffer,
  type OfferRequestDto,
  UpdateIssuanceDto,
} from '@eudiplo/sdk-core';
import { JwtService } from '../../services/jwt.service';
import { SIDE_MANAGE_ROLE, SIDE_READ_ROLE } from '../../services/resource-roles';

/**
 * Access token lifetime (seconds) applied when an authorization server has no
 * `token.lifetimeSeconds`. The built-in AS issues short-lived (FAPI-style) access tokens.
 */
export function defaultAccessTokenLifetimeSeconds(type: string | undefined): number {
  return type === 'built-in' ? 300 : 3600;
}

/** How the status list of a presented wallet attestation is checked. */
export type WalletAttestationStatusCheckMode = NonNullable<
  IssuanceConfig['walletAttestationStatusCheckMode']
>;

/** An authorization server's status check mode for the API: `inherit` is sent as unset. */
export function statusCheckModeOverride(
  value: WalletAttestationStatusCheckMode | 'inherit' | null | undefined
): WalletAttestationStatusCheckMode | undefined {
  return value && value !== 'inherit' ? value : undefined;
}

/**
 * `token.refreshTokenClaims` for the API: `token` only while refresh tokens
 * are issued, so that a refresh token carries the claims; the default
 * (`session`) is sent as unset.
 */
export function sealedRefreshTokenClaims(
  token: { refreshTokenEnabled?: boolean | null; refreshTokenClaims?: string | null } | undefined
): 'token' | undefined {
  return token?.refreshTokenEnabled !== false && token?.refreshTokenClaims === 'token'
    ? 'token'
    : undefined;
}

/** Display text of the status check mode that applies; unset applies best effort. */
export function statusCheckModeLabel(
  value: WalletAttestationStatusCheckMode | null | undefined
): string {
  switch (value) {
    case 'strict':
      return 'Strict';
    case 'disabled':
      return 'Disabled';
    default:
      return 'Best effort';
  }
}

/**
 * Whether a page reads the issuance configuration only to find out what it references, such as
 * a trust list or a federation trust anchor:
 *
 * - `read`: the caller reads it without managing it, so the request changes nothing.
 * - `needs-read-role`: the caller lacks `issuance:read`.
 * - `would-store-default`: the caller has `issuance:manage`, and with that role
 *   `GET /api/issuer/config` stores the default configuration for a tenant that has none. The
 *   page does not look: it says so with `<app-issuance-config-not-read>`, which links to the
 *   issuance configuration, and leaves the answer to the backend, which names the reference
 *   when it refuses a change.
 */
export type IssuanceConfigReferenceLookup = 'read' | 'needs-read-role' | 'would-store-default';

@Injectable({
  providedIn: 'root',
})
export class IssuanceConfigService {
  private readonly jwtService = inject(JwtService);

  /**
   * The issuance configuration, for a page that shows or edits it or works with its settings.
   * With `issuance:manage` the request stores the default configuration for a tenant that has
   * none, so a page that only looks for a reference uses {@link getConfigForReferences}.
   */
  getConfig() {
    return issuanceConfigControllerGetIssuanceConfigurations().then((response) => response.data);
  }

  /** Whether {@link getConfigForReferences} reads the configuration, and why not. */
  get referenceLookup(): IssuanceConfigReferenceLookup {
    if (!this.jwtService.hasRole(SIDE_READ_ROLE.issuance)) return 'needs-read-role';
    return this.jwtService.hasRole(SIDE_MANAGE_ROLE.issuance) ? 'would-store-default' : 'read';
  }

  /**
   * The issuance configuration for a page that only looks for what it references. Unless
   * {@link referenceLookup} is `read`, it sends no request and resolves to undefined.
   */
  async getConfigForReferences(): Promise<IssuanceConfig | undefined> {
    return this.referenceLookup === 'read' ? this.getConfig() : undefined;
  }

  /**
   * Save or update an issuance configuration
   */
  saveConfiguration(config: UpdateIssuanceDto) {
    return issuanceConfigControllerStoreIssuanceConfiguration({ body: config }).then(
      (response) => response.data
    );
  }

  getOffer(values: OfferRequestDto) {
    return credentialOfferControllerGetOffer({ body: values }).then((response) => response.data);
  }
}
