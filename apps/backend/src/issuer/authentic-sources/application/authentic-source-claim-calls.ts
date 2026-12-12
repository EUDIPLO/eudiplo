import type { EventRecorder } from "../../../event-register/ports/event-recorder.js";
import {
    keyedSubjectBindingRecord,
    subjectBindingCheckedEvent,
} from "../../configuration/credentials/application/check-subject-binding.js";
import { claimPathKey } from "../../configuration/credentials/domain/claim-source-values.js";
import {
    evaluateSubjectBinding,
    SubjectBindingRejected,
} from "../../configuration/credentials/domain/subject-binding.js";
import type {
    AttributeToVerify,
    AttributeVerifyAnswer,
    ClaimSourceAnswer,
    ClaimSourceCalls,
    ClaimSourceQuery,
} from "../../configuration/credentials/ports/claim-source-calls.js";
import type { ClaimSourceRef } from "../../configuration/credentials/schemas/claim-sources.schema.js";
import type { AuthenticSourceConfig } from "../../configuration/issuance/schemas/authentic-source.schema.js";
import {
    type AuthenticSourceAuthorization,
    AuthenticSourceNotAuthorized,
} from "../domain/authentic-source-authorization.js";
import { providerNames } from "../domain/etsi-119478.js";
import type { AuthenticSourceAuthorizations } from "../ports/authentic-source-authorizations.js";
import type { AuthenticSourceClient } from "../ports/authentic-source-client.js";
import type { AuthenticSourceConfigs } from "../ports/authentic-source-configs.js";

/**
 * Authentic sources (ETSI TS 119 478) as sources of claim source rules: I3
 * Retrieve supplies claims, I2 Verify checks them. Both use the token the
 * person granted in the authorization step of this session, after the
 * holder binding confirmed that the person who signed in is the wallet
 * holder.
 */
export class AuthenticSourceClaimCalls implements ClaimSourceCalls {
    constructor(
        private readonly configs: AuthenticSourceConfigs,
        private readonly authorizations: AuthenticSourceAuthorizations,
        private readonly client: AuthenticSourceClient,
        private readonly events: EventRecorder,
        private readonly clock: () => Date = () => new Date(),
    ) {}

    async query(
        ref: ClaimSourceRef,
        query: ClaimSourceQuery,
    ): Promise<ClaimSourceAnswer> {
        const source = await this.source(query.session.tenantId, ref.id);
        if (!source.retrieveEndpoint) {
            throw new Error(
                `authentic source "${source.id}" has no retrieveEndpoint`,
            );
        }
        const wanted = new Map(
            (source.attributes ?? [])
                .filter((attribute) =>
                    query.paths.some(
                        (path) =>
                            claimPathKey(path) === claimPathKey(attribute.path),
                    ),
                )
                .map((attribute) => [attribute.attributeIdentifier, attribute]),
        );
        if (wanted.size === 0) {
            return {
                status: "answered",
                values: new Map(),
                retrievedAt: this.clock(),
                session: query.session.id,
                raw: null,
            };
        }
        const authorization = await this.authorized(source, query);
        if (authorization === "held") return { status: "held" };
        const answer = await this.client.retrieve(source, authorization.token, [
            ...wanted.keys(),
        ]);
        await this.keepNonce(authorization, answer.token);
        const values = new Map<string, unknown>();
        for (const attribute of answer.body.attributes ?? []) {
            const mapping = wanted.get(attribute.attributeIdentifier);
            if (!mapping) continue;
            const value =
                mapping.member === undefined
                    ? attribute.attributeValue
                    : Object.hasOwn(attribute.attributeValue, mapping.member)
                      ? attribute.attributeValue[mapping.member]
                      : undefined;
            if (value !== undefined && value !== null)
                values.set(claimPathKey(mapping.path), value);
        }
        return {
            status: "answered",
            values,
            retrievedAt: this.clock(),
            // The token is stored for this session only.
            session: query.session.id,
            raw: answer.raw,
            attestedBy: providerNames(answer.body),
        };
    }

    async verify(
        sourceId: string,
        query: Omit<ClaimSourceQuery, "paths">,
        attributes: AttributeToVerify[],
    ): Promise<AttributeVerifyAnswer> {
        const source = await this.source(query.session.tenantId, sourceId);
        if (!source.verifyEndpoint) {
            throw new Error(
                `authentic source "${source.id}" has no verifyEndpoint`,
            );
        }
        const authorization = await this.authorized(source, query);
        if (authorization === "held") return { status: "held" };
        const answer = await this.client.verify(
            source,
            authorization.token,
            attributes,
        );
        await this.keepNonce(authorization, answer.token);
        return {
            status: "answered",
            results: (answer.body.attributeVerificationResults ?? []).map(
                (result) => ({
                    attributeIdentifier: result.attributeIdentifier,
                    attributeVerificationResult:
                        result.attributeVerificationResult,
                    ...(result.attributeValue
                        ? { attributeValue: result.attributeValue }
                        : {}),
                }),
            ),
            raw: answer.raw,
            attestedBy: providerNames(answer.body),
        };
    }

    private async source(
        tenantId: string,
        sourceId: string,
    ): Promise<AuthenticSourceConfig> {
        const source = await this.configs.find(tenantId, sourceId);
        if (!source) {
            throw new Error(`Authentic source '${sourceId}' is not configured`);
        }
        return source;
    }

    /**
     * The session's token at the source, once the holder binding confirmed
     * that the person who signed in is the wallet holder; "held" when the
     * rule's action is `defer`.
     * @throws AuthenticSourceNotAuthorized without a usable token
     * @throws SubjectBindingRejected when the rule's action is `reject`
     */
    private async authorized(
        source: AuthenticSourceConfig,
        query: Omit<ClaimSourceQuery, "paths">,
    ): Promise<AuthenticSourceAuthorization | "held"> {
        const { session } = query;
        const now = this.clock();
        const authorization = await this.authorizations.findAuthorized(
            session.tenantId,
            session.id,
            source.id,
            now,
        );
        if (!authorization) throw new AuthenticSourceNotAuthorized(source.id);
        const rule = source.holderBinding;
        if (rule === "none") return authorization;
        const record = await keyedSubjectBindingRecord(
            this.events,
            session.tenantId,
            evaluateSubjectBinding({
                rule,
                presented: session.credentials,
                claims: authorization.token.holder,
                sessionId: session.id,
                credentialConfigurationId: query.credentialConfigurationId,
                stage: "authentic_source",
                now,
            }),
        );
        const event = subjectBindingCheckedEvent(session, record, source.id);
        if (record.action === "reject") {
            await this.events.recordQuietly(event);
            throw new SubjectBindingRejected(record);
        }
        await this.events.record(event);
        return record.action === "defer" ? "held" : authorization;
    }

    private async keepNonce(
        authorization: AuthenticSourceAuthorization,
        token: AuthenticSourceAuthorization["token"],
    ): Promise<void> {
        if (token.dpopNonce !== authorization.token.dpopNonce)
            await this.authorizations.updateToken(authorization.id, token);
    }
}
