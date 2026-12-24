import { EVENT_REASONS } from "../../../../event-register/domain/event-reasons.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import {
    storedWebhook,
    type WebhookConfiguration,
} from "../../../../webhook/domain/webhook-configuration.js";
import type { AttributeProviderRepository } from "../../attribute-provider/ports/attribute-provider.repository.js";
import type {
    CredentialClaimsProvider,
    CredentialClaimsRequest,
    CredentialClaimsResult,
} from "../domain/credential-claims.js";
import { CredentialClaimsResolutionError } from "../domain/credential-claims.js";
import { assertSourceSession } from "../domain/subject-binding.js";
import type { CredentialConfigurationRepository } from "../ports/credential-configuration.repository.js";
import type { RemoteCredentialClaims } from "../ports/remote-credential-claims.js";
import { buildClaims } from "../utils/derive.js";
import type { ClaimFieldDefinition } from "../utils/types.js";
import type {
    ClaimSourceLogger,
    ResolveClaimSources,
} from "./resolve-claim-sources.js";

/** The single source of a configuration without claim source rules. */
type SingleSource =
    { type: "attributeProvider"; id: string } | { type: "webhook"; id: null };

export class ConfiguredCredentialClaimsProvider
    implements CredentialClaimsProvider
{
    constructor(
        private readonly credentialConfigs: Pick<
            CredentialConfigurationRepository,
            "findForTenant"
        >,
        private readonly attributeProviders: Pick<
            AttributeProviderRepository,
            "findForTenant"
        >,
        private readonly remoteClaims: RemoteCredentialClaims,
        private readonly claimSources?: Pick<ResolveClaimSources, "execute">,
        private readonly events: EventRecorder = NO_EVENTS,
        private readonly logger: ClaimSourceLogger = { warn: () => undefined },
    ) {}

    async resolveClaims({
        credentialConfigurationId,
        session,
        identity,
        credentials,
        requireProvider,
    }: CredentialClaimsRequest): Promise<CredentialClaimsResult | undefined> {
        const source =
            session.credentialPayload?.credentialClaims?.[
                credentialConfigurationId
            ];

        if (source?.type === "inline") {
            return {
                deferred: false,
                claims: source.claims,
                ...(source.validUntil
                    ? { validUntil: new Date(source.validUntil) }
                    : {}),
            };
        }

        let webhook: WebhookConfiguration | undefined;
        let single: SingleSource | undefined;
        if (source?.type === "webhook") {
            webhook = source.webhook;
            single = { type: "webhook", id: null };
        } else if (source?.type === "attributeProvider") {
            webhook = await this.resolveAttributeProvider(
                source.attributeProviderId,
                session.tenantId,
            );
            single = {
                type: "attributeProvider",
                id: source.attributeProviderId,
            };
        } else {
            const config = await this.credentialConfigs.findForTenant(
                session.tenantId,
                credentialConfigurationId,
            );
            if (!config) {
                throw new CredentialClaimsResolutionError(
                    "credential_configuration_not_found",
                    `Credential configuration '${credentialConfigurationId}' not found`,
                );
            }
            if (config.claimSources) {
                // Never fall back to a single source: the rules name the
                // permitted sources.
                if (!this.claimSources) {
                    throw new CredentialClaimsResolutionError(
                        "claims_unavailable",
                        `Claim source rules of credential configuration '${credentialConfigurationId}' are not supported here`,
                    );
                }
                return this.claimSources.execute({
                    session,
                    credentialConfigurationId,
                    rules: config.claimSources,
                    defaults: buildClaims(
                        config.fields as ClaimFieldDefinition[],
                    ),
                    identity,
                    credentials,
                });
            }
            if (config.attributeProviderId) {
                webhook = await this.resolveAttributeProvider(
                    config.attributeProviderId,
                    session.tenantId,
                );
                single = {
                    type: "attributeProvider",
                    id: config.attributeProviderId,
                };
            }
        }

        if (!webhook) {
            if (requireProvider) {
                throw new CredentialClaimsResolutionError(
                    "provider_required",
                    `Authorization code flow requires an attribute provider to be configured on credential '${credentialConfigurationId}' ` +
                        `or provided at offer time.`,
                );
            }
            return undefined;
        }

        let answer: Awaited<ReturnType<RemoteCredentialClaims["fetchClaims"]>>;
        try {
            answer = await this.remoteClaims.fetchClaims({
                webhook,
                session: session.id,
                ...(session.reference ? { reference: session.reference } : {}),
                credentialConfigurationId,
                identity,
                credentials,
            });
        } catch (error) {
            await this.recordCall(
                session,
                credentialConfigurationId,
                single,
                undefined,
                error,
            );
            throw error;
        }
        const {
            raw: _raw,
            retrievedAt: _retrievedAt,
            invalidRetrievedAt: _invalid,
            ...result
        } = answer;
        await this.recordCall(
            session,
            credentialConfigurationId,
            single,
            answer,
        );
        // An answer that names another session is refused, whether or not
        // the configuration checks the subject binding.
        assertSourceSession(session.id, result.session, false);
        // Without claim source rules, sources are not merged: an answer
        // without claims for this configuration fails instead of falling
        // back to the static defaults.
        if (!result.deferred && !isClaimsObject(result.claims)) {
            throw new CredentialClaimsResolutionError(
                "claims_missing",
                `The claim source returned no claims for credential configuration '${credentialConfigurationId}'`,
            );
        }
        return result;
    }

    /**
     * Records the call of the single source as `claim_source.called`,
     * without claim values: on failure quietly, so that the source's error
     * is the one reported.
     */
    private async recordCall(
        session: SessionData,
        credentialConfigurationId: string,
        source: SingleSource | undefined,
        answer:
            | Awaited<ReturnType<RemoteCredentialClaims["fetchClaims"]>>
            | undefined,
        error?: unknown,
    ): Promise<void> {
        const base = {
            tenantId: session.tenantId,
            type: "claim_source.called" as const,
            sessionId: session.id,
            reference: session.reference ?? null,
        };
        const details = {
            credentialConfigurationId,
            sourceType: source?.type ?? "webhook",
            sourceId: source?.id ?? null,
            interface: "claims",
            results: null,
            attestedBy: null,
        };
        if (!answer) {
            const cause =
                error instanceof Error ? error.message : String(error);
            // The token endpoint goes on without the claims, so no other line
            // names the session with the cause.
            this.logger.warn(
                `[${session.tenantId}] Claim source ${details.sourceType}${source?.id ? ` '${source.id}'` : ""} (claims) failed: sessionId=${session.id}, credentialConfigurationId=${credentialConfigurationId}, error=${JSON.stringify(cause)}`,
            );
            await this.events.recordQuietly({
                ...base,
                outcome: "failure",
                reason: EVENT_REASONS.claimSourceFailed,
                diagnosis: cause,
                details: {
                    ...details,
                    status: "failed",
                    retrievedAt: null,
                    claims: [],
                    answerDigest: null,
                },
            });
            return;
        }
        await this.events.record({
            ...base,
            details: {
                ...details,
                status: answer.deferred ? "deferred" : "answered",
                retrievedAt: answer.deferred
                    ? null
                    : (answer.retrievedAt ?? new Date()).toISOString(),
                claims: isClaimsObject(answer.claims)
                    ? Object.keys(answer.claims)
                    : [],
                answerDigest: await this.events.keyedDigest(
                    session.tenantId,
                    answer.raw ?? null,
                ),
            },
        });
    }

    private async resolveAttributeProvider(
        id: string,
        tenantId: string,
    ): Promise<WebhookConfiguration> {
        const provider = await this.attributeProviders.findForTenant(
            tenantId,
            id,
        );
        if (!provider) {
            throw new CredentialClaimsResolutionError(
                "attribute_provider_not_found",
                `Attribute provider '${id}' not found`,
            );
        }
        return storedWebhook("AttributeProvider", provider);
    }
}

function isClaimsObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
