import type { Jwk } from "@owf/jose";
import type { SessionData } from "../../../../session/domain/session-data.js";
import type { IssuedStatusEntry } from "../../../status-list/domain/issued-status-entry.js";
import type { WalletUnitReference } from "../../../status-list/domain/wallet-unit-reference.js";
import { assertClaimsMatchConfiguration } from "../domain/credential-claims-validation.js";
import type { AppliedIssuancePolicy } from "../domain/credential-issuer-format.js";
import {
    type CredentialConfigVersionRecorder,
    NO_VERSION_RECORDING,
} from "../ports/credential-config-version-recorder.js";
import type { CredentialConfigurationRepository } from "../ports/credential-configuration.repository.js";
import type { IssuerFederationContext } from "../ports/credential-generation-context.js";
import type { IssuancePolicyLookup } from "../ports/issuance-policy-lookup.js";
import { buildClaims } from "../utils/derive.js";
import type { ClaimFieldDefinition } from "../utils/types.js";
import type { CredentialIssuerFormatRegistry } from "./credential-issuer-format-registry.js";

export class IssueCredential {
    constructor(
        private readonly configurations: Pick<
            CredentialConfigurationRepository,
            "getForTenant"
        >,
        private readonly federation: IssuerFederationContext,
        private readonly formats: CredentialIssuerFormatRegistry,
        private readonly policies: IssuancePolicyLookup,
        private readonly versions: CredentialConfigVersionRecorder = NO_VERSION_RECORDING,
    ) {}

    /**
     * Signs one credential with the claims the caller resolved from the
     * session's claim source (see `CredentialClaimsProvider`). Without claims,
     * no dynamic source applies and the static defaults are issued. The
     * current configuration is applied, also to a disabled one (existing
     * sessions and deferred transactions complete), and its version is
     * recorded on the session and in `credential.prepared`.
     */
    async execute(command: {
        credentialConfigurationId: string;
        holderKey?: Jwk;
        session: SessionData;
        preloadedClaims?: Record<string, unknown>;
        /** End of validity the source of the claims gave. */
        validUntil?: Date;
        issuanceSetId?: string;
        walletUnit?: WalletUnitReference;
        /** See `CredentialIssuanceContext.issuedStatusEntries`. */
        issuedStatusEntries?: IssuedStatusEntry[];
    }): Promise<string> {
        const { credentialConfigurationId, session } = command;
        const configuration = await this.configurations.getForTenant(
            session.tenantId,
            credentialConfigurationId,
        );
        const claims =
            command.preloadedClaims ??
            (buildClaims(
                configuration.fields as ClaimFieldDefinition[],
            ) as Record<string, unknown>);
        // Final claims from every source must match the configuration before signing.
        assertClaimsMatchConfiguration(configuration, claims);
        const issuancePolicy = await this.issuancePolicy(
            session,
            credentialConfigurationId,
            configuration.policyId,
        );
        // An own property only: a configuration ID such as `constructor`
        // must not read Object.prototype.
        const lifetimes = session.credentialLifetimes;
        const offerLifetimeSeconds =
            lifetimes && Object.hasOwn(lifetimes, credentialConfigurationId)
                ? lifetimes[credentialConfigurationId]
                : undefined;
        // Existing direct-generation behavior tolerates unavailable issuance settings.
        const federationEntityId = await this.federation
            .entityIdForTenant(session.tenantId)
            .catch(() => undefined);
        const credential = await this.formats
            .resolve(configuration.config.format)
            .issue({
                credentialConfiguration: configuration,
                holderKey: command.holderKey,
                session,
                claims,
                federationEntityId,
                federationTrustChain: () =>
                    this.federation.trustChainForTenant(session.tenantId),
                issuanceSetId: command.issuanceSetId,
                walletUnit: command.walletUnit,
                issuedStatusEntries: command.issuedStatusEntries,
                // Added by the format after the claims were validated: no claim
                // source can set it, since a configuration may not define it.
                ...(issuancePolicy ? { issuancePolicy } : {}),
                // Set by the offer, checked against the configuration when the
                // offer was created; the same for every credential of the
                // session, also batch, deferred and refreshed ones.
                ...(offerLifetimeSeconds === undefined
                    ? {}
                    : { offerLifetimeSeconds }),
                ...(command.validUntil
                    ? { sourceValidUntil: command.validUntil }
                    : {}),
            });
        await this.versions.record(
            session,
            credentialConfigurationId,
            configuration.version ?? 1,
        );
        return credential;
    }

    /**
     * The configuration's issuance policy: the version the session recorded
     * for it, so that the credential carries the version the session names
     * also when it is issued later (deferred), else the current one. A configuration whose policy is gone is not issued, also
     * when the session recorded it.
     */
    private async issuancePolicy(
        session: SessionData,
        credentialConfigurationId: string,
        policyId: string | null | undefined,
    ): Promise<AppliedIssuancePolicy | undefined> {
        if (!policyId) return undefined;
        const policy = await this.policies.current(session.tenantId, policyId);
        if (!policy) {
            throw new MissingIssuancePolicy(policyId);
        }
        const recorded = session.issuancePolicies?.find(
            (entry) =>
                entry.credentialConfigurationId === credentialConfigurationId &&
                entry.policyId === policyId,
        );
        return recorded
            ? { id: policyId, version: recorded.version, oid: recorded.oid }
            : { id: policy.id, version: policy.version, oid: policy.oid };
    }
}

/** The issuance policy a credential configuration references does not exist. */
export class MissingIssuancePolicy extends Error {
    constructor(readonly policyId: string) {
        super(
            `Issuance policy '${policyId}' of the credential configuration does not exist`,
        );
        this.name = "MissingIssuancePolicy";
    }
}
