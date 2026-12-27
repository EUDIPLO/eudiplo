import { inject, Injectable } from '@angular/core';
import {
  client,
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
 * How {@link IssuanceConfigService.getStoredConfig} answered a page that works with the issuance
 * configuration without showing or editing it, such as one that looks for what it references
 * (a trust list, a federation trust anchor) or the dashboard:
 *
 * - `read`: it was read, with a request that stored nothing.
 * - `none-stored`: the tenant has no stored issuance configuration, so there is nothing to read
 *   and nothing in it references anything.
 * - `needs-read-role`: the caller lacks `issuance:read`.
 * - `would-store-default`: the caller has `issuance:manage`, with which
 *   `GET /api/issuer/config` stores the default configuration for a tenant that has none, and
 *   the issuer metadata did not tell whether the tenant has one. The page does not read it: it
 *   says so with `<app-issuance-config-not-read>`, which links to the issuance configuration,
 *   and leaves the answer to the backend, which names a reference when it refuses a change.
 */
export type IssuanceConfigLookup =
  'read' | 'none-stored' | 'needs-read-role' | 'would-store-default';

/** The answer of {@link IssuanceConfigService.getStoredConfig}; `config` only for `read`. */
export type StoredIssuanceConfig =
  | { lookup: 'read'; config: IssuanceConfig }
  | { lookup: Exclude<IssuanceConfigLookup, 'read'>; config?: undefined };

/**
 * `error` of the 404 the issuer metadata endpoint answers for a tenant without a stored
 * issuance configuration (`WellKnownException` in the backend). Another 404, such as one of a
 * proxy that does not route the path, says nothing about the tenant.
 */
const WELL_KNOWN_ERROR = 'well_known_error';

@Injectable({
  providedIn: 'root',
})
export class IssuanceConfigService {
  private readonly jwtService = inject(JwtService);

  /**
   * The issuance configuration, for a page that shows or edits it and for the two forms that
   * need its settings to work (offer, credential configuration). With `issuance:manage` the
   * request stores the default configuration for a tenant that has none, so any other page
   * uses {@link getStoredConfig}.
   */
  getConfig() {
    return issuanceConfigControllerGetIssuanceConfigurations().then((response) => response.data);
  }

  /**
   * Whether the tenant has a stored issuance configuration, from its public issuer metadata.
   * The backend answers 404 until one is stored. The request changes nothing. Undefined when
   * the answer does not tell: no tenant, an answer that is not the backend's, such as the page
   * a web server sends for an unknown path, or the backend's 500, which it sends for a broken
   * setup behind a stored configuration but also when the lookup itself fails. Rejects when
   * the request gets no answer, as any other request to an unreachable backend.
   */
  async isStored(): Promise<boolean | undefined> {
    const tenantId = this.jwtService.getTenantId();
    if (!tenantId) return undefined;
    const { data, response, error } = await client.get<unknown, unknown, false>({
      url: '/.well-known/openid-credential-issuer/issuers/{tenantId}',
      path: { tenantId },
      headers: { Accept: 'application/json' },
      // A cached 404 would hide a configuration stored since.
      cache: 'no-store',
      throwOnError: false,
    });
    if (!response) throw error;
    if (response.ok) {
      // The metadata of this tenant, which only the backend sends.
      const issuer = (data as { credential_issuer?: unknown } | undefined)?.credential_issuer;
      return typeof issuer === 'string' && issuer.endsWith(`/issuers/${tenantId}`)
        ? true
        : undefined;
    }
    // Only the backend's own 404 tells: a proxy's says nothing about the tenant.
    const code = (error as { error?: unknown } | undefined)?.error;
    return response.status === 404 && code === WELL_KNOWN_ERROR ? false : undefined;
  }

  /**
   * The issuance configuration for a page that does not show or edit it, read only when that
   * stores nothing: after {@link isStored} found one, or, when that did not tell, for a caller
   * without `issuance:manage`, whose request stores nothing. A tenant without a stored one is
   * not read at all. A request that fails rejects.
   */
  async getStoredConfig(): Promise<StoredIssuanceConfig> {
    if (!this.jwtService.hasRole(SIDE_READ_ROLE.issuance)) return { lookup: 'needs-read-role' };
    const stored = await this.isStored();
    if (stored === false) return { lookup: 'none-stored' };
    if (stored === undefined && this.jwtService.hasRole(SIDE_MANAGE_ROLE.issuance)) {
      return { lookup: 'would-store-default' };
    }
    return { lookup: 'read', config: await this.getConfig() };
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
