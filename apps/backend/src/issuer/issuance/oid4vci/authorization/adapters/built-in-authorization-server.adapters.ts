import { Oauth2AuthorizationServer } from "@openid4vc/oauth2";
import { type Jwk } from "@owf/jose";
import type { CryptoService } from "../../../../../crypto/crypto.service.js";
import { toPublicJwk } from "../../../../../crypto/key/domain/public-jwk.js";
import type { KeyChainService } from "../../../../../crypto/key/key-chain.service.js";
import type { WalletInstanceStatus } from "../../../../../session/domain/session-data.js";
import type { SessionConfigService } from "../../../../../session/session-config.service.js";
import type {
    RevocationCheckMode,
    TrustListRef,
} from "../../../../../trust/types.js";
import type {
    WalletAttestationService,
    WalletAttestationStatusReference,
} from "../../../../../trust/wallet-attestation.service.js";
import type { IssuanceService } from "../../../../configuration/issuance/issuance.service.js";
import {
    MAX_WALLET_UNIT_STATUS_INDEX,
    walletUnitReference,
} from "../../../../status-list/domain/wallet-unit-reference.js";
import type { StatusListConfigService } from "../../../../status-list/status-list-config.service.js";
import type { AccessTokenSigningKeys } from "../ports/access-token-signing-keys.js";
import type { BuiltInAuthorizationServerConfiguration } from "../ports/built-in-authorization-server-configuration.js";
import type {
    ClientAttestation,
    ClientAttestationVerifier,
} from "../ports/client-attestation-verifier.js";
import type { OAuthAuthorizationServerFactory } from "../ports/oauth-authorization-server-factory.js";

/** OAuth library authorization server backed by the tenant's crypto callbacks. */
export class CryptoOAuthAuthorizationServerFactory
    implements OAuthAuthorizationServerFactory
{
    constructor(private readonly crypto: CryptoService) {}

    forTenant(
        tenantId: string,
        sessionId?: string,
        keyChainIds?: Readonly<Record<string, string>>,
    ) {
        return new Oauth2AuthorizationServer({
            callbacks: this.crypto.getCallbackContext(
                tenantId,
                sessionId,
                keyChainIds,
            ),
            allowedSkewInSeconds: this.crypto.allowedSkewInSeconds,
        });
    }
}

/** Reads issuance and status list configuration for the built-in authorization server. */
export class ConfiguredBuiltInAuthorizationServerConfiguration
    implements BuiltInAuthorizationServerConfiguration
{
    constructor(
        private readonly issuance: IssuanceService,
        private readonly statusLists: StatusListConfigService,
        private readonly sessionConfig: Pick<
            SessionConfigService,
            "getEffectiveTtlSeconds"
        >,
    ) {}

    issuanceConfiguration(tenantId: string) {
        return this.issuance.getIssuanceConfiguration(tenantId);
    }

    async statusListAggregationEnabled(tenantId: string) {
        const config = await this.statusLists.getEffectiveConfig(tenantId);
        return !!config.enableAggregation;
    }

    sessionTtlSeconds(tenantId: string) {
        return this.sessionConfig.getEffectiveTtlSeconds(tenantId);
    }
}

/**
 * The status entries of an accepted wallet attestation as the session keeps
 * them, or undefined without one. A status list index that cannot be
 * recorded is left out (reachable only when the status check is disabled;
 * the check rejects an index outside the list); an identifier list entry of
 * the same attestation is still kept.
 */
function toWalletInstanceStatus(
    reference: WalletAttestationStatusReference | undefined,
): WalletInstanceStatus | undefined {
    if (!reference) return undefined;
    const { statusList, ...rest } = reference;
    return walletUnitReference(
        statusList && statusList.idx > MAX_WALLET_UNIT_STATUS_INDEX
            ? rest
            : reference,
        reference.certificates,
    );
}

/** Wallet attestation verification of the trust capability. */
export class WalletAttestationClientVerifier
    implements ClientAttestationVerifier
{
    constructor(private readonly walletAttestation: WalletAttestationService) {}

    async verify(
        tenantId: string,
        attestation: ClientAttestation | undefined,
        expectedAudience: string,
        required: boolean,
        trustLists: TrustListRef[],
        statusCheckMode: RevocationCheckMode,
    ) {
        return toWalletInstanceStatus(
            await this.walletAttestation.verifyWalletAttestation(
                tenantId,
                attestation,
                expectedAudience,
                required,
                trustLists,
                statusCheckMode,
            ),
        );
    }
}

/** Access token signing keys from the tenant key chain. */
export class KeyChainAccessTokenSigningKeys implements AccessTokenSigningKeys {
    constructor(private readonly keyChain: KeyChainService) {}

    async resolve(tenantId: string, keyId?: string) {
        const keyChain = await this.keyChain.resolveAuthorizationServerKeyChain(
            tenantId,
            keyId,
        );
        return {
            keyId: keyChain.id,
            publicJwk: toPublicJwk(keyChain.activeJwk) as Jwk,
        };
    }
}
