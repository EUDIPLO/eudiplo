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

/** `error` of the backend's own error answers for a tenant's issuer metadata (`WellKnownException`). */
const WELL_KNOWN_ERROR = 'well_known_error';
/** `error_description` of that answer; older backends send it with status 500. */
const MISSING_CONFIG = /Issuance configuration for tenant .* not found/;

/**
 * `getStoredConfig()` rejects with this when a proxy answered the request for the tenant's
 * issuer metadata instead of the backend: it is unknown whether the tenant has an issuance
 * configuration, so nothing was read.
 */
export class IssuerMetadataUnanswered extends Error {
  constructor(status: number) {
    super(
      `the backend did not answer the request for the issuer metadata of the tenant (status ${status}), so it is unknown whether the tenant has issuer settings`
    );
  }
}

/**
 * How a page's lookup in the issuance configuration ended (`lookUpStoredConfig()`):
 * - `read`: it was read: the tenant has one, or a proxy kept the page from learning that and
 *   the caller's read stores nothing (`config` is then what the backend returns, which is its
 *   unsaved default for a tenant without one);
 * - `none-stored`: the tenant has none, so nothing references anything;
 * - `needs-read-role`: the caller lacks `issuance:read`;
 * - `not-read`: it is unknown whether the tenant has one, so it was not read, and the caller
 *   manages it and can look in Issuer Settings (`<app-issuance-config-not-read>`).
 */
export type IssuanceConfigLookup = 'read' | 'none-stored' | 'needs-read-role' | 'not-read';

/** The result of `lookUpStoredConfig()`; `config` only when it was read. */
export type IssuanceConfigLookupResult =
  | { lookup: 'read'; config: IssuanceConfig }
  | { lookup: Exclude<IssuanceConfigLookup, 'read'>; config?: undefined };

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

@Injectable({
  providedIn: 'root',
})
export class IssuanceConfigService {
  private readonly jwtService = inject(JwtService);

  /**
   * The issuance configuration, for a page where the user sets up or uses issuance: the issuer
   * settings and the offer form. For a caller with `issuance:manage` the backend stores the
   * default first when the tenant has none, so a page that only looks something up in the
   * configuration should call `getStoredConfig()`.
   */
  getConfig() {
    return issuanceConfigControllerGetIssuanceConfigurations().then((response) => response.data);
  }

  /**
   * The tenant's stored issuance configuration, or undefined when it has none, for a page that
   * only looks something up in it, such as the dashboard. Unlike `getConfig()` it never stores
   * the default, whatever the caller's roles: it reads only a configuration that exists.
   */
  async getStoredConfig(): Promise<IssuanceConfig | undefined> {
    const tenantId = this.jwtService.getTenantId();
    // Without a tenant there is nothing the read could store; the backend refuses it.
    if (tenantId === null || (await this.hasStoredConfig(tenantId))) return this.getConfig();
    return undefined;
  }

  /**
   * Whether the tenant has a stored issuance configuration, from its public issuer metadata:
   * the backend answers 404 until the configuration exists and builds the metadata from it
   * afterwards, which is the first thing it reads for that. No management endpoint says so without storing the default for a caller with
   * `issuance:manage`. Stricter than `isMissingIssuanceConfig` of the credential catalog, which
   * takes any 404 for a tenant that issues nothing: a wrong "none" here hides the settings, and a
   * wrong "exists" stores them.
   */
  private async hasStoredConfig(tenantId: string): Promise<boolean> {
    const { data, response, error } = await client.get({
      url: '/.well-known/openid-credential-issuer/issuers/{tenantId}',
      path: { tenantId },
      headers: { Accept: 'application/json' },
      throwOnError: false,
    });
    // Only the backend's own answers say so: a proxy can answer 200 with the Web Client's page
    // for a path it does not forward, and 404 for one it does not know.
    if (
      response?.ok &&
      typeof (data as { credential_issuer?: unknown } | undefined)?.credential_issuer === 'string'
    ) {
      return true;
    }
    const answer = error as { error?: unknown; error_description?: unknown } | undefined;
    if (response && answer?.error === WELL_KNOWN_ERROR) {
      // Older backends answer 500 for a missing configuration and name it in the description.
      const missing =
        response.status === 404 ||
        (typeof answer.error_description === 'string' &&
          MISSING_CONFIG.test(answer.error_description));
      // Any other error is metadata the backend cannot build from the stored configuration,
      // such as an authorization server it cannot reach: the configuration is there to read.
      return !missing;
    }
    // Not answered: the caller reports it like any other request the backend did not answer.
    if (!response) throw error;
    // Answered by a proxy: nothing is known, and a read could store the default. An error without
    // status code, as a retry helps once the proxy lets the request through.
    throw new IssuerMetadataUnanswered(response.status);
  }

  /**
   * `getStoredConfig()` for a page that looks for what the issuance configuration references,
   * such as a trust list or a federation trust anchor, and says where the answer is when it
   * could not look. Sends nothing without `issuance:read`. When a proxy answers for the issuer
   * metadata, so that it is unknown whether the tenant has a configuration, a caller with
   * `issuance:manage` gets `not-read` and the page points to Issuer Settings. Any other caller's
   * read stores nothing, so it is sent. Any other failure rejects.
   */
  async lookUpStoredConfig(): Promise<IssuanceConfigLookupResult> {
    if (!this.jwtService.hasRole(SIDE_READ_ROLE.issuance)) return { lookup: 'needs-read-role' };
    try {
      const config = await this.getStoredConfig();
      return config ? { lookup: 'read', config } : { lookup: 'none-stored' };
    } catch (error) {
      if (!(error instanceof IssuerMetadataUnanswered)) throw error;
      if (this.jwtService.hasRole(SIDE_MANAGE_ROLE.issuance)) return { lookup: 'not-read' };
      return { lookup: 'read', config: await this.getConfig() };
    }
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
