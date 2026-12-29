import { Logger, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../../event-register/ports/event-recorder.js";
import { SessionStore } from "../../../session/application/session-store.js";
import { SessionModule } from "../../../session/session.module.js";
import { FederationTrustService } from "../../../trust/federation-trust.service.js";
import { TrustModule } from "../../../trust/trust.module.js";
import { WebhookModule } from "../../../webhook/webhook.module.js";
import { WebhookService } from "../../../webhook/webhook.service.js";
import { AuthenticSourceClaimCalls } from "../../authentic-sources/application/authentic-source-claim-calls.js";
import { AuthenticSourcesModule } from "../../authentic-sources/authentic-sources.module.js";
import { StatusListModule } from "../../status-list/status-list.module.js";
import { AttributeProviderModule } from "../attribute-provider/attribute-provider.module.js";
import {
    ATTRIBUTE_PROVIDER_REPOSITORY,
    type AttributeProviderRepository,
} from "../attribute-provider/ports/attribute-provider.repository.js";
import { IssuanceService } from "../issuance/issuance.service.js";
import { IssuanceConfigModule } from "../issuance/issuance-config.module.js";
import { ServiceIssuancePolicyLookup } from "../issuance-policy/adapters/service-issuance-policy-lookup.js";
import { IssuancePolicyModule } from "../issuance-policy/issuance-policy.module.js";
import { IssuancePolicyService } from "../issuance-policy/issuance-policy.service.js";
import { ConfiguredClaimSourceCalls } from "./adapters/configured-claim-source-calls.js";
import { ConfiguredIssuerFederationContext } from "./adapters/issuer-federation-context.js";
import { MdocCredentialIssuerFormat } from "./adapters/mdoc-credential-issuer-format.js";
import { OtelCredentialMetrics } from "./adapters/otel-credential-metrics.js";
import { SdjwtvcCredentialIssuerFormat } from "./adapters/sdjwtvc-credential-issuer-format.js";
import { SessionStoreCredentialConfigVersionRecorder } from "./adapters/session-store-credential-config-version-recorder.js";
import { WebhookRemoteCredentialClaims } from "./adapters/webhook-remote-credential-claims.js";
import { ConfiguredCredentialClaimsProvider } from "./application/configured-credential-claims.provider.js";
import { CredentialIssuerFormatRegistry } from "./application/credential-issuer-format-registry.js";
import { IssueCredential } from "./application/issue-credential.js";
import { ResolveClaimSources } from "./application/resolve-claim-sources.js";
import { CredentialConfigModule } from "./credential-config.module.js";
import { CREDENTIAL_SETTINGS } from "./credential-settings.js";
import { CredentialsService } from "./credentials.service.js";
import { CREDENTIAL_CLAIMS_PROVIDER } from "./domain/credential-claims.js";
import { MdocIssuerService } from "./issuer/mdoc-issuer/mdoc-issuer.service.js";
import { SdjwtvcIssuerService } from "./issuer/sdjwtvc-issuer/sdjwtvc-issuer.service.js";
import {
    CLAIM_SOURCE_CALLS,
    type ClaimSourceCalls,
} from "./ports/claim-source-calls.js";
import {
    CREDENTIAL_CONFIG_VERSION_RECORDER,
    type CredentialConfigVersionRecorder,
} from "./ports/credential-config-version-recorder.js";
import {
    CREDENTIAL_CONFIGURATION_REPOSITORY,
    type CredentialConfigurationRepository,
} from "./ports/credential-configuration.repository.js";
import {
    ISSUER_FEDERATION_CONTEXT,
    type IssuerFederationContext,
} from "./ports/credential-generation-context.js";
import {
    ISSUANCE_POLICY_LOOKUP,
    type IssuancePolicyLookup,
} from "./ports/issuance-policy-lookup.js";
import {
    REMOTE_CREDENTIAL_CLAIMS,
    type RemoteCredentialClaims,
} from "./ports/remote-credential-claims.js";

@Module({
    imports: [
        AttributeProviderModule,
        AuthenticSourcesModule,
        CredentialConfigModule,
        IssuanceConfigModule,
        IssuancePolicyModule,
        SessionModule,
        StatusListModule,
        TrustModule,
        WebhookModule,
    ],
    providers: [
        CredentialsService,
        OtelCredentialMetrics,
        {
            provide: ISSUER_FEDERATION_CONTEXT,
            inject: [IssuanceService, FederationTrustService],
            useFactory: (
                issuance: IssuanceService,
                federation: FederationTrustService,
            ) => new ConfiguredIssuerFederationContext(issuance, federation),
        },
        {
            provide: ISSUANCE_POLICY_LOOKUP,
            inject: [IssuancePolicyService],
            useFactory: (policies: IssuancePolicyService) =>
                new ServiceIssuancePolicyLookup(policies),
        },
        {
            provide: CREDENTIAL_CONFIG_VERSION_RECORDER,
            inject: [SessionStore],
            useFactory: (sessions: SessionStore) =>
                new SessionStoreCredentialConfigVersionRecorder(sessions),
        },
        {
            provide: IssueCredential,
            inject: [
                CREDENTIAL_CONFIGURATION_REPOSITORY,
                ISSUER_FEDERATION_CONTEXT,
                CredentialIssuerFormatRegistry,
                ISSUANCE_POLICY_LOOKUP,
                CREDENTIAL_CONFIG_VERSION_RECORDER,
            ],
            useFactory: (
                configs: CredentialConfigurationRepository,
                federation: IssuerFederationContext,
                formats: CredentialIssuerFormatRegistry,
                policies: IssuancePolicyLookup,
                versions: CredentialConfigVersionRecorder,
            ) =>
                new IssueCredential(
                    configs,
                    federation,
                    formats,
                    policies,
                    versions,
                ),
        },
        {
            provide: CREDENTIAL_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService) => ({
                publicUrl: config.getOrThrow<string>("PUBLIC_URL"),
            }),
        },
        SdjwtvcIssuerService,
        MdocIssuerService,
        MdocCredentialIssuerFormat,
        SdjwtvcCredentialIssuerFormat,
        {
            provide: CredentialIssuerFormatRegistry,
            inject: [SdjwtvcCredentialIssuerFormat, MdocCredentialIssuerFormat],
            useFactory: (
                sdjwt: SdjwtvcCredentialIssuerFormat,
                mdoc: MdocCredentialIssuerFormat,
            ) => new CredentialIssuerFormatRegistry([sdjwt, mdoc]),
        },
        {
            provide: REMOTE_CREDENTIAL_CLAIMS,
            inject: [WebhookService],
            useFactory: (webhooks: WebhookService) =>
                new WebhookRemoteCredentialClaims(webhooks),
        },
        {
            provide: CLAIM_SOURCE_CALLS,
            inject: [
                ATTRIBUTE_PROVIDER_REPOSITORY,
                REMOTE_CREDENTIAL_CLAIMS,
                AuthenticSourceClaimCalls,
            ],
            useFactory: (
                providers: AttributeProviderRepository,
                remote: RemoteCredentialClaims,
                authenticSources: AuthenticSourceClaimCalls,
            ) =>
                new ConfiguredClaimSourceCalls(
                    providers,
                    remote,
                    authenticSources,
                ),
        },
        {
            provide: ResolveClaimSources,
            inject: [CLAIM_SOURCE_CALLS, EVENT_RECORDER],
            useFactory: (calls: ClaimSourceCalls, events: EventRecorder) =>
                new ResolveClaimSources(
                    calls,
                    events,
                    new Logger(ResolveClaimSources.name),
                ),
        },
        {
            provide: ConfiguredCredentialClaimsProvider,
            inject: [
                CREDENTIAL_CONFIGURATION_REPOSITORY,
                ATTRIBUTE_PROVIDER_REPOSITORY,
                REMOTE_CREDENTIAL_CLAIMS,
                ResolveClaimSources,
                EVENT_RECORDER,
            ],
            useFactory: (
                configs: CredentialConfigurationRepository,
                providers: AttributeProviderRepository,
                remote: RemoteCredentialClaims,
                claimSources: ResolveClaimSources,
                events: EventRecorder,
            ) =>
                new ConfiguredCredentialClaimsProvider(
                    configs,
                    providers,
                    remote,
                    claimSources,
                    events,
                    new Logger(ConfiguredCredentialClaimsProvider.name),
                ),
        },
        {
            provide: CREDENTIAL_CLAIMS_PROVIDER,
            useExisting: ConfiguredCredentialClaimsProvider,
        },
    ],
    exports: [
        CredentialsService,
        CREDENTIAL_CLAIMS_PROVIDER,
        ISSUANCE_POLICY_LOOKUP,
    ],
})
export class CredentialIssuanceModule {}
