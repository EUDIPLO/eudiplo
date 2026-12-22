import { storedWebhook } from "../../../../webhook/domain/webhook-configuration.js";
import type { AttributeProviderRepository } from "../../attribute-provider/ports/attribute-provider.repository.js";
import { claimPathKey, readClaim } from "../domain/claim-source-values.js";
import { assertSourceSession } from "../domain/subject-binding.js";
import type {
    AttributeToVerify,
    AttributeVerifyAnswer,
    ClaimSourceAnswer,
    ClaimSourceCalls,
    ClaimSourceQuery,
} from "../ports/claim-source-calls.js";
import type { RemoteCredentialClaims } from "../ports/remote-credential-claims.js";
import type { ClaimSourceRef } from "../schemas/claim-sources.schema.js";

/** A source of the rules that the tenant has not configured. */
class ClaimSourceNotConfigured extends Error {
    constructor(source: ClaimSourceRef) {
        super(
            source.type === "etsi-119478"
                ? `Authentic source '${source.id}' is not configured`
                : `Attribute provider '${source.id}' not found`,
        );
        this.name = "ClaimSourceNotConfigured";
    }
}

/**
 * Calls the sources of claim source rules: attribute providers through the
 * HTTP attribute provider contract, authentic sources (`etsi-119478`)
 * through their connector.
 */
export class ConfiguredClaimSourceCalls implements ClaimSourceCalls {
    constructor(
        private readonly attributeProviders: Pick<
            AttributeProviderRepository,
            "findForTenant"
        >,
        private readonly remote: RemoteCredentialClaims,
        private readonly authenticSources?: ClaimSourceCalls,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    query(
        source: ClaimSourceRef,
        query: ClaimSourceQuery,
    ): Promise<ClaimSourceAnswer> {
        if (source.type === "etsi-119478") {
            if (!this.authenticSources)
                return Promise.reject(new ClaimSourceNotConfigured(source));
            return this.authenticSources.query(source, query);
        }
        return this.queryAttributeProvider(source, query);
    }

    verify(
        sourceId: string,
        query: Omit<ClaimSourceQuery, "paths">,
        attributes: AttributeToVerify[],
    ): Promise<AttributeVerifyAnswer> {
        if (!this.authenticSources)
            return Promise.reject(
                new ClaimSourceNotConfigured({
                    type: "etsi-119478",
                    id: sourceId,
                }),
            );
        return this.authenticSources.verify(sourceId, query, attributes);
    }

    private async queryAttributeProvider(
        source: ClaimSourceRef,
        query: ClaimSourceQuery,
    ): Promise<ClaimSourceAnswer> {
        const { session } = query;
        const provider = await this.attributeProviders.findForTenant(
            session.tenantId,
            source.id,
        );
        if (!provider) throw new ClaimSourceNotConfigured(source);
        const answeredAt = this.clock();
        const result = await this.remote.fetchClaims({
            webhook: storedWebhook("AttributeProvider", provider),
            session: session.id,
            ...(session.reference ? { reference: session.reference } : {}),
            credentialConfigurationId: query.credentialConfigurationId,
            identity: query.identity,
            credentials: query.credentials,
        });
        // An answer that names another session ends the request.
        assertSourceSession(session.id, result.session, false);
        if (result.deferred) return { status: "deferred", raw: result.raw };
        const values = new Map<string, unknown>();
        for (const path of query.paths) {
            const value = readClaim(result.claims, path);
            if (value !== undefined && value !== null)
                values.set(claimPathKey(path), value);
        }
        return {
            status: "answered",
            values,
            // An answer with an invalid retrieved_at is never recent enough
            // for a rule with maxAgeSeconds.
            retrievedAt:
                result.retrievedAt ??
                (result.invalidRetrievedAt ? new Date(0) : answeredAt),
            ...(result.validUntil ? { validUntil: result.validUntil } : {}),
            session: result.session,
            raw: result.raw,
        };
    }
}
