import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import type { CreateSession } from "../../../../session/application/create-session.js";
import type { SessionStore } from "../../../../session/application/session-store.js";
import type { SessionOfferRequest } from "../../../../session/domain/session-data.js";
import type { IssuanceConfigRepository } from "../../../configuration/issuance/ports/issuance-config.repository.js";
import { hashAuthorizationCode } from "../authorization/domain/token-grant-rules.js";
import { actorKey } from "../domain/deferred-approval.js";
import type { CredentialOfferProtocol } from "../ports/credential-offer-protocol.js";
import type {
    IssuanceWebhookEndpoints,
    OfferCreator,
} from "../ports/issuance-webhook-endpoints.js";
import { BuildCredentialOfferGrants } from "./build-credential-offer-grants.js";
import type { ResolveSessionCredentialConfigVersions } from "./resolve-session-credential-config-versions.js";
import type { ResolveSessionCredentialLifetimes } from "./resolve-session-credential-lifetimes.js";
import type { ResolveSessionIssuancePolicies } from "./resolve-session-issuance-policies.js";
import type { SelectAuthorizationServer } from "./select-authorization-server.js";

export class CreateCredentialOffer {
    constructor(
        private readonly sessions: Pick<CreateSession, "execute">,
        private readonly update: Pick<SessionStore, "updateForTenant">,
        private readonly authorizationServers: Pick<
            SelectAuthorizationServer,
            "execute"
        >,
        private readonly protocol: CredentialOfferProtocol,
        private readonly newId: () => string,
        private readonly issuanceConfigs: Pick<
            IssuanceConfigRepository,
            "getForTenant"
        >,
        private readonly issuancePolicies: Pick<
            ResolveSessionIssuancePolicies,
            "execute"
        >,
        private readonly credentialLifetimes: Pick<
            ResolveSessionCredentialLifetimes,
            "execute"
        >,
        private readonly credentialConfigVersions: Pick<
            ResolveSessionCredentialConfigVersions,
            "execute"
        >,
        private readonly endpoints: Pick<
            IssuanceWebhookEndpoints,
            "claimForOffer"
        >,
        private readonly events: EventRecorder = NO_EVENTS,
    ) {}
    /**
     * @throws WebhookEndpointOfOtherSide when the offer names a webhook
     * endpoint that is recorded for the presentation side alone and
     * `creator` does not manage that side
     */
    async execute(
        tenantId: string,
        request: SessionOfferRequest,
        /** Who creates the offer, with the sides they manage. */
        creator: OfferCreator,
    ): Promise<{ session: string; uri: string }> {
        // Disabled configurations are refused before anything is stored.
        const credentialConfigVersions =
            await this.credentialConfigVersions.execute(
                tenantId,
                request.credentialConfigurationIds,
            );
        const id = this.newId();
        // The wallet names the session with this reference, never with its ID:
        // the management API, webhooks and the audit log show the ID to others.
        const walletNonce = this.newId();
        const selection = await this.authorizationServers.execute(
            tenantId,
            request.authorization_server,
            request.flow,
            request.credentialConfigurationIds,
        );
        const authorizationCode =
            request.flow === "pre_authorized_code" ? this.newId() : undefined;
        const grants = new BuildCredentialOfferGrants().execute({
            flow: request.flow,
            issuerState: walletNonce,
            authorizationCode,
            txCode: request.tx_code,
            txCodeDescription: request.tx_code_description,
            authorizationServer: selection.nameInOffer
                ? selection.issuer
                : undefined,
        });
        await Promise.all(
            Object.entries(request.credentialClaims ?? {}).map(
                ([configurationId, source]) =>
                    source.type === "inline"
                        ? this.protocol.validateClaims(
                              tenantId,
                              configurationId,
                              source.claims,
                          )
                        : Promise.resolve(),
            ),
        );
        // The request overrides the configured lifetime; without both the
        // offer does not expire (only the session retention removes it).
        const lifetimeSeconds =
            request.offerLifetimeSeconds ??
            (await this.issuanceConfigs.getForTenant(tenantId))
                .offerLifetimeSeconds;
        const issuancePolicies = await this.issuancePolicies.execute(
            tenantId,
            request.credentialConfigurationIds,
            request.flow === "pre_authorized_code",
        );
        const credentialLifetimes = await this.credentialLifetimes.execute(
            tenantId,
            request.credentialLifetimeSeconds,
        );
        // Before the session exists: from now on the endpoint belongs to
        // issuance, also once the session is deleted. Last before the
        // session: a refused offer stores nothing. An ID without an
        // endpoint is not kept; the session protects it while it is
        // stored, and sealing a refresh token keeps it or leaves it out.
        if (request.webhookEndpointId) {
            await this.endpoints.claimForOffer(
                tenantId,
                request.webhookEndpointId,
                creator,
            );
        }
        const session = await this.sessions.execute({
            id,
            walletNonce,
            tenantId,
            credentialPayload: request,
            credentialConfigurationIds: request.credentialConfigurationIds,
            ...(issuancePolicies?.length ? { issuancePolicies } : {}),
            ...(credentialLifetimes ? { credentialLifetimes } : {}),
            credentialConfigVersions,
            reference: request.reference,
            // `user:<subject>` or `client:<client ID>`.
            createdBy: actorKey(creator.actor) ?? undefined,
            // The offer carries the code; the lookup column only its hash.
            authorization_code:
                authorizationCode && hashAuthorizationCode(authorizationCode),
            webhookEndpointId: request.webhookEndpointId,
            authorizationServerId: selection.sessionServerId,
            ...(lifetimeSeconds
                ? {
                      expiresAt: new Date(Date.now() + lifetimeSeconds * 1000),
                  }
                : {}),
        });
        const offer = await this.protocol.encode(
            session,
            request.credentialConfigurationIds,
            grants,
        );
        await this.update.updateForTenant(tenantId, id, {
            offer: offer.object,
            offerUrl: offer.uri,
        });
        await this.events.record({
            tenantId,
            type: "offer.created",
            sessionId: session.id,
            reference: request.reference ?? null,
            details: {
                credentialConfigurationIds: request.credentialConfigurationIds,
                flow: request.flow,
                txCode: Boolean(request.tx_code),
                authorizationServer: selection.issuer ?? null,
                credentialConfigVersions,
                ...(issuancePolicies.length > 0
                    ? {
                          issuancePolicies: issuancePolicies.map((entry) => ({
                              credentialConfigurationId:
                                  entry.credentialConfigurationId,
                              policyId: entry.policyId,
                              version: entry.version,
                          })),
                      }
                    : {}),
                ...(credentialLifetimes
                    ? { credentialLifetimeSeconds: credentialLifetimes }
                    : {}),
            },
        });
        return { session: session.id, uri: offer.uri };
    }
}
