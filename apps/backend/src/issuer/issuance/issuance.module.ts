import { HttpModule } from "@nestjs/axios";
import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { TypeOrmModule } from "@nestjs/typeorm";
import { MetricService, TraceService } from "nestjs-otel";
import { v4 } from "uuid";
import { AuditLogModule } from "../../audit-log/audit-log.module.js";
import { AuditLogService } from "../../audit-log/audit-log.service.js";
import { CryptoModule } from "../../crypto/crypto.module.js";
import { EncryptionService } from "../../crypto/encryption/encryption.service.js";
import { KeyChainService } from "../../crypto/key/key-chain.service.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../event-register/ports/event-recorder.js";
import { SecretsModule } from "../../platform/secrets/secrets.module.js";
import { ChangeSessionState } from "../../session/application/change-session-state.js";
import { CreateSession } from "../../session/application/create-session.js";
import { ResolveExternalAuthorizationSession } from "../../session/application/resolve-external-authorization-session.js";
import { SessionStore } from "../../session/application/session-store.js";
import { SessionModule } from "../../session/session.module.js";
import { FederationTrustService } from "../../trust/federation-trust.service.js";
import {
    FEDERATION_ENTITY_PROVIDER,
    type FederationEntityProvider,
} from "../../trust/ports/federation-entity-provider.js";
import { TrustModule } from "../../trust/trust.module.js";
import { TrustStoreService } from "../../trust/trust-store.service.js";
import { WalletAttestationService } from "../../trust/wallet-attestation.service.js";
import { X509ValidationService } from "../../trust/x509-validation.service.js";
import { Oid4vpModule } from "../../verifier/oid4vp/oid4vp.module.js";
import { VerifierMetadataService } from "../../verifier/oid4vp/verifier-metadata.service.js";
import { PresentationsModule } from "../../verifier/presentations/presentations.module.js";
import { OutboundUrlPolicyService } from "../../webhook/outbound-url-policy.service.js";
import { WebhookModule } from "../../webhook/webhook.module.js";
import { ConfigurationModule } from "../configuration/configuration.module.js";
import { CheckSubjectBinding } from "../configuration/credentials/application/check-subject-binding.js";
import { CredentialsService } from "../configuration/credentials/credentials.service.js";
import {
    CREDENTIAL_CLAIMS_PROVIDER,
    type CredentialClaimsProvider,
} from "../configuration/credentials/domain/credential-claims.js";
import {
    CREDENTIAL_CONFIGURATION_REPOSITORY,
    type CredentialConfigurationRepository,
} from "../configuration/credentials/ports/credential-configuration.repository.js";
import {
    ISSUANCE_POLICY_LOOKUP,
    type IssuancePolicyLookup,
} from "../configuration/credentials/ports/issuance-policy-lookup.js";
import { IssuanceService } from "../configuration/issuance/issuance.service.js";
import {
    WEBHOOK_ENDPOINT_REPOSITORY,
    type WebhookEndpointRepository,
} from "../configuration/webhook-endpoint/ports/webhook-endpoint.repository.js";
import { WebhookEndpointModule } from "../configuration/webhook-endpoint/webhook-endpoint.module.js";
import { StatusListModule } from "../status-list/status-list.module.js";
import { StatusListService } from "../status-list/status-list.service.js";
import { ConfiguredEntityConfigurationSources } from "./federation-entity/adapters/configured-entity-configuration-sources.js";
import { PublishEntityConfiguration } from "./federation-entity/application/publish-entity-configuration.js";
import { FederationEntityController } from "./federation-entity/federation-entity.controller.js";
import {
    ENTITY_CONFIGURATION_SOURCES,
    type EntityConfigurationSources,
} from "./federation-entity/ports/entity-configuration-sources.js";
import { CredentialOfferController } from "./offer/credential-offer.controller.js";
import { ConfiguredCredentialAuthorizationSources } from "./oid4vci/adapters/configured-credential-authorization-sources.js";
import { ConfiguredIssuerMetadataSources } from "./oid4vci/adapters/configured-issuer-metadata-sources.js";
import { ConfiguredIssuerRegistrationCertificateProvider } from "./oid4vci/adapters/configured-issuer-registration-certificate-provider.js";
import { OpenIdCredentialOfferProtocol } from "./oid4vci/adapters/credential-offer-protocol.js";
import { CredentialsServiceBatchIssuer } from "./oid4vci/adapters/credentials-service-batch-issuer.js";
import { CredentialsServiceDeferredCredentialIssuer } from "./oid4vci/adapters/credentials-service-deferred-credential-issuer.js";
import { DeferredDecisionRecorder } from "./oid4vci/adapters/deferred-decision-recorder.js";
import { DeferredTransactionCleanupJob } from "./oid4vci/adapters/deferred-transaction-cleanup.job.js";
import { EventEmitterDeferredTransactionEvents } from "./oid4vci/adapters/event-emitter-deferred-transaction-events.js";
import { HostedAuthorizationServerMetadataAdapter } from "./oid4vci/adapters/hosted-authorization-server-metadata.adapter.js";
import { HttpExternalAuthorizationServerMetadataResolver } from "./oid4vci/adapters/http-external-authorization-server-metadata-resolver.js";
import { OpenIdCredentialProofVerifier } from "./oid4vci/adapters/openid-credential-proof-verifier.js";
import { TypeOrmDeferredTransactionRepository } from "./oid4vci/adapters/typeorm-deferred-transaction.repository.js";
import { WebhookCredentialNotificationPublisher } from "./oid4vci/adapters/webhook-credential-notification-publisher.js";
import { BuildIssuerMetadata } from "./oid4vci/application/build-issuer-metadata.js";
import { CompleteDeferredCredential } from "./oid4vci/application/complete-deferred-credential.js";
import { CorrelateCredentialTokenSession } from "./oid4vci/application/correlate-credential-token-session.js";
import { CreateCredentialOffer } from "./oid4vci/application/create-credential-offer.js";
import {
    ApproveDeferredCredential,
    RejectDeferredCredential,
} from "./oid4vci/application/decide-deferred-credential.js";
import { FailDeferredCredential } from "./oid4vci/application/fail-deferred-credential.js";
import { HandleCredentialNotification } from "./oid4vci/application/handle-credential-notification.js";
import { IssueCredentialsForKeys } from "./oid4vci/application/issue-credentials-for-keys.js";
import { IssueCredentialsFromProofs } from "./oid4vci/application/issue-credentials-from-proofs.js";
import { IssueDeferredCredential } from "./oid4vci/application/issue-deferred-credential.js";
import {
    GetDeferredTransaction,
    ListDeferredTransactions,
} from "./oid4vci/application/list-deferred-transactions.js";
import { RecordCredentialNotification } from "./oid4vci/application/record-credential-notification.js";
import { ResolveAuthorizedCredentialConfiguration } from "./oid4vci/application/resolve-authorized-credential-configuration.js";
import { ResolveCredentialProofs } from "./oid4vci/application/resolve-credential-proofs.js";
import { ResolveCredentialSession } from "./oid4vci/application/resolve-credential-session.js";
import { ResolveDeferredCredentialRetrieval } from "./oid4vci/application/resolve-deferred-credential-retrieval.js";
import { ResolveSessionCredentialConfigVersions } from "./oid4vci/application/resolve-session-credential-config-versions.js";
import { ResolveSessionCredentialLifetimes } from "./oid4vci/application/resolve-session-credential-lifetimes.js";
import { ResolveSessionIssuancePolicies } from "./oid4vci/application/resolve-session-issuance-policies.js";
import { RetrieveCredentialOffer } from "./oid4vci/application/retrieve-credential-offer.js";
import { SelectAuthorizationServer } from "./oid4vci/application/select-authorization-server.js";
import { AuthorizationModule } from "./oid4vci/authorization/authorization.module.js";
import { AuthorizationServersService } from "./oid4vci/authorization/authorization-servers/authorization-servers.service.js";
import { AuthorizeService } from "./oid4vci/authorization/authorize/authorize.service.js";
import { ChainedAsService } from "./oid4vci/authorization/chained-as/chained-as.service.js";
import {
    REFRESH_GRANT_CREDENTIAL_STATUSES,
    type RefreshGrantCredentialStatuses,
} from "./oid4vci/authorization/ports/refresh-grant-credential-status.js";
import { CredentialAccessTokenVerifier } from "./oid4vci/credential-access-token.verifier.js";
import { CredentialNonceModule } from "./oid4vci/credential-nonce.module.js";
import { CredentialOfferReferenceController } from "./oid4vci/credential-offer-reference.controller.js";
import { DeferredController } from "./oid4vci/deferred.controller.js";
import { DeferredCredentialService } from "./oid4vci/deferred-credential.service.js";
import { DpopProofModule } from "./oid4vci/dpop-proof.module.js";
import { DeferredTransactionEntity } from "./oid4vci/entities/deferred-transaction.entity.js";
import { Oid4vciMetadataController } from "./oid4vci/metadata/oid4vci-metadata.controller.js";
import { NonceService } from "./oid4vci/nonce.service.js";
import { Oid4vciController } from "./oid4vci/oid4vci.controller.js";
import { Oid4vciService } from "./oid4vci/oid4vci.service.js";
import { Oid4vciSdkFactory } from "./oid4vci/oid4vci-sdk.factory.js";
import {
    OID4VCI_SETTINGS,
    type Oid4vciSettings,
} from "./oid4vci/oid4vci-settings.js";
import {
    EXTERNAL_AUTHORIZATION_SERVER_METADATA_RESOLVER,
    type ExternalAuthorizationServerMetadataResolver,
    HOSTED_AUTHORIZATION_SERVER_METADATA,
    type HostedAuthorizationServerMetadata,
} from "./oid4vci/ports/authorization-server-metadata.js";
import {
    CREDENTIAL_AUTHORIZATION_SERVER_BINDINGS,
    type CredentialAuthorizationServerBindings,
} from "./oid4vci/ports/credential-authorization-server-bindings.js";
import {
    CREDENTIAL_AUTHORIZATION_SOURCES,
    type CredentialAuthorizationSources,
} from "./oid4vci/ports/credential-authorization-sources.js";
import { CREDENTIAL_BATCH_ISSUER } from "./oid4vci/ports/credential-batch-issuer.js";
import type { CredentialNotificationPublisher } from "./oid4vci/ports/credential-notification-publisher.js";
import { CREDENTIAL_NOTIFICATION_PUBLISHER } from "./oid4vci/ports/credential-notification-publisher.js";
import {
    CREDENTIAL_OFFER_PROTOCOL,
    type CredentialOfferProtocol,
} from "./oid4vci/ports/credential-offer-protocol.js";
import {
    CREDENTIAL_PROOF_VERIFIER,
    type CredentialProofVerifier,
} from "./oid4vci/ports/credential-proof-verifier.js";
import {
    DEFERRED_APPROVAL_SETTINGS,
    DEFERRED_DECISION_LOG,
    type DeferredApprovalSettings,
    type DeferredDecisionLog,
} from "./oid4vci/ports/deferred-approval.ports.js";
import {
    DEFERRED_TRANSACTION_REPOSITORY,
    type DeferredTransactionRepository,
} from "./oid4vci/ports/deferred-transaction.repository.js";
import {
    DEFERRED_TRANSACTION_EVENTS,
    type DeferredTransactionEvents,
} from "./oid4vci/ports/deferred-transaction-events.js";
import {
    DISABLED_CREDENTIAL_CONFIGURATIONS,
    type DisabledCredentialConfigurations,
} from "./oid4vci/ports/disabled-credential-configurations.js";
import {
    ISSUANCE_WEBHOOK_ENDPOINTS,
    type IssuanceWebhookEndpoints,
} from "./oid4vci/ports/issuance-webhook-endpoints.js";
import {
    ISSUER_METADATA_SOURCES,
    type IssuerMetadataSources,
} from "./oid4vci/ports/issuer-metadata-sources.js";
import {
    ISSUER_REGISTRATION_CERTIFICATE_PROVIDER,
    type IssuerRegistrationCertificateProvider,
} from "./oid4vci/ports/issuer-registration-certificate-provider.js";
import { WellKnownController } from "./oid4vci/well-known/well-known.controller.js";
import { WellKnownService } from "./oid4vci/well-known/well-known.service.js";

/**
 * Issuance Module - Handles credential issuance operations
 *
 * Responsibilities:
 * - Creating credential offers
 * - OID4VCI protocol implementation
 * - Authorization and token management
 * - Credential issuance workflows
 */
/** What an offer resolves and marks before its session is stored. */
const OFFER_PREPARATION = Symbol("OFFER_PREPARATION");
interface OfferPreparation {
    issuancePolicies: ResolveSessionIssuancePolicies;
    credentialLifetimes: ResolveSessionCredentialLifetimes;
    credentialConfigVersions: ResolveSessionCredentialConfigVersions;
    endpoints: IssuanceWebhookEndpoints;
}

@Module({
    imports: [
        AuditLogModule,
        SecretsModule,
        CryptoModule,
        ConfigurationModule,
        WebhookEndpointModule,
        Oid4vpModule,
        PresentationsModule,
        SessionModule,
        HttpModule,
        TrustModule,
        WebhookModule,
        StatusListModule,
        AuthorizationModule,
        CredentialNonceModule,
        DpopProofModule,
        TypeOrmModule.forFeature([DeferredTransactionEntity]),
    ],
    controllers: [
        CredentialOfferReferenceController,
        Oid4vciController,
        CredentialOfferController,
        DeferredController,
        Oid4vciMetadataController,
        WellKnownController,
        FederationEntityController,
    ],
    providers: [
        {
            provide: RetrieveCredentialOffer,
            inject: [
                SessionStore,
                ConfigService,
                DISABLED_CREDENTIAL_CONFIGURATIONS,
            ],
            useFactory: (
                sessions: SessionStore,
                config: ConfigService,
                disabled: DisabledCredentialConfigurations,
            ) =>
                new RetrieveCredentialOffer(
                    sessions,
                    {
                        allowMultipleConsumption: config.getOrThrow<boolean>(
                            "ISSUER_MULTI_CONSUMPTION",
                        ),
                    },
                    disabled,
                ),
        },
        {
            provide: RecordCredentialNotification,
            inject: [SessionStore],
            useFactory: (sessions: SessionStore) =>
                new RecordCredentialNotification(sessions),
        },
        Oid4vciSdkFactory,
        CredentialAccessTokenVerifier,
        {
            provide: EXTERNAL_AUTHORIZATION_SERVER_METADATA_RESOLVER,
            inject: [
                OutboundUrlPolicyService,
                FederationTrustService,
                { token: MetricService, optional: true },
            ],
            useFactory: (
                outboundUrlPolicy: OutboundUrlPolicyService,
                federation: FederationTrustService,
                metrics?: MetricService,
            ) =>
                new HttpExternalAuthorizationServerMetadataResolver(
                    outboundUrlPolicy,
                    federation,
                    metrics,
                ),
        },
        {
            provide: HOSTED_AUTHORIZATION_SERVER_METADATA,
            inject: [
                AuthorizeService,
                AuthorizationServersService,
                ChainedAsService,
            ],
            useFactory: (
                builtIn: AuthorizeService,
                oid4vp: AuthorizationServersService,
                chainedAs: ChainedAsService,
            ) =>
                new HostedAuthorizationServerMetadataAdapter(
                    builtIn,
                    oid4vp,
                    chainedAs,
                ),
        },
        {
            provide: ISSUER_METADATA_SOURCES,
            inject: [CredentialsService, EncryptionService],
            useFactory: (
                credentials: CredentialsService,
                encryption: EncryptionService,
            ) => new ConfiguredIssuerMetadataSources(credentials, encryption),
        },
        {
            provide: ISSUER_REGISTRATION_CERTIFICATE_PROVIDER,
            useFactory: () =>
                new ConfiguredIssuerRegistrationCertificateProvider(),
        },
        {
            provide: BuildIssuerMetadata,
            inject: [
                IssuanceService,
                HOSTED_AUTHORIZATION_SERVER_METADATA,
                EXTERNAL_AUTHORIZATION_SERVER_METADATA_RESOLVER,
                ISSUER_METADATA_SOURCES,
                ISSUER_REGISTRATION_CERTIFICATE_PROVIDER,
                OID4VCI_SETTINGS,
            ],
            useFactory: (
                issuance: IssuanceService,
                hosted: HostedAuthorizationServerMetadata,
                external: ExternalAuthorizationServerMetadataResolver,
                sources: IssuerMetadataSources,
                certificates: IssuerRegistrationCertificateProvider,
                settings: Oid4vciSettings,
            ) =>
                new BuildIssuerMetadata(
                    {
                        getForTenant: (tenantId) =>
                            issuance.getIssuanceConfiguration(tenantId),
                    },
                    hosted,
                    external,
                    sources,
                    certificates,
                    settings.publicUrl,
                ),
        },
        {
            provide: ENTITY_CONFIGURATION_SOURCES,
            inject: [
                IssuanceService,
                BuildIssuerMetadata,
                Oid4vciSdkFactory,
                KeyChainService,
                VerifierMetadataService,
                OutboundUrlPolicyService,
            ],
            useFactory: (
                issuance: IssuanceService,
                issuerMetadata: BuildIssuerMetadata,
                sdk: Oid4vciSdkFactory,
                keyChains: KeyChainService,
                verifierMetadata: VerifierMetadataService,
                outboundUrlPolicy: OutboundUrlPolicyService,
            ) =>
                new ConfiguredEntityConfigurationSources(
                    issuance,
                    issuerMetadata,
                    sdk,
                    keyChains,
                    verifierMetadata,
                    () => outboundUrlPolicy.allowHttp(),
                ),
        },
        {
            provide: PublishEntityConfiguration,
            inject: [ENTITY_CONFIGURATION_SOURCES, FEDERATION_ENTITY_PROVIDER],
            useFactory: (
                sources: EntityConfigurationSources,
                provider: FederationEntityProvider,
            ) => new PublishEntityConfiguration(sources, provider),
        },
        {
            provide: SelectAuthorizationServer,
            inject: [
                IssuanceService,
                OID4VCI_SETTINGS,
                CREDENTIAL_AUTHORIZATION_SERVER_BINDINGS,
            ],
            useFactory: (
                issuance: IssuanceService,
                settings: Oid4vciSettings,
                bindings: CredentialAuthorizationServerBindings,
            ) =>
                new SelectAuthorizationServer(
                    {
                        getForTenant: (tenantId) =>
                            issuance.getIssuanceConfiguration(tenantId),
                    },
                    settings.publicUrl,
                    bindings,
                ),
        },
        {
            provide: CREDENTIAL_OFFER_PROTOCOL,
            inject: [
                Oid4vciSdkFactory,
                BuildIssuerMetadata,
                CredentialsService,
                TraceService,
                OID4VCI_SETTINGS,
            ],
            useFactory: (
                sdk: Oid4vciSdkFactory,
                metadata: BuildIssuerMetadata,
                credentials: CredentialsService,
                trace: TraceService,
                settings: Oid4vciSettings,
            ) =>
                new OpenIdCredentialOfferProtocol(
                    sdk,
                    metadata,
                    credentials,
                    trace,
                    settings,
                ),
        },
        {
            provide: ResolveSessionIssuancePolicies,
            inject: [
                CREDENTIAL_CONFIGURATION_REPOSITORY,
                ISSUANCE_POLICY_LOOKUP,
            ],
            useFactory: (
                configurations: CredentialConfigurationRepository,
                policies: IssuancePolicyLookup,
            ) => new ResolveSessionIssuancePolicies(configurations, policies),
        },
        {
            provide: ResolveSessionCredentialLifetimes,
            inject: [
                CREDENTIAL_CONFIGURATION_REPOSITORY,
                ISSUANCE_POLICY_LOOKUP,
            ],
            useFactory: (
                configurations: CredentialConfigurationRepository,
                policies: IssuancePolicyLookup,
            ) =>
                new ResolveSessionCredentialLifetimes(configurations, policies),
        },
        {
            provide: OFFER_PREPARATION,
            inject: [
                ResolveSessionIssuancePolicies,
                ResolveSessionCredentialLifetimes,
                CREDENTIAL_CONFIGURATION_REPOSITORY,
                ISSUANCE_WEBHOOK_ENDPOINTS,
            ],
            useFactory: (
                issuancePolicies: ResolveSessionIssuancePolicies,
                credentialLifetimes: ResolveSessionCredentialLifetimes,
                configurations: CredentialConfigurationRepository,
                endpoints: IssuanceWebhookEndpoints,
            ): OfferPreparation => ({
                issuancePolicies,
                credentialLifetimes,
                // Refuses offers of disabled configurations.
                credentialConfigVersions:
                    new ResolveSessionCredentialConfigVersions(configurations),
                endpoints,
            }),
        },
        {
            provide: CreateCredentialOffer,
            inject: [
                CreateSession,
                SessionStore,
                SelectAuthorizationServer,
                CREDENTIAL_OFFER_PROTOCOL,
                IssuanceService,
                OFFER_PREPARATION,
                EVENT_RECORDER,
            ],
            useFactory: (
                sessions: CreateSession,
                update: SessionStore,
                authorizationServers: SelectAuthorizationServer,
                protocol: CredentialOfferProtocol,
                issuance: IssuanceService,
                {
                    issuancePolicies,
                    credentialLifetimes,
                    credentialConfigVersions,
                    endpoints,
                }: OfferPreparation,
                events: EventRecorder,
            ) =>
                new CreateCredentialOffer(
                    sessions,
                    update,
                    authorizationServers,
                    protocol,
                    v4,
                    {
                        getForTenant: (tenantId) =>
                            issuance.getIssuanceConfiguration(tenantId),
                    },
                    issuancePolicies,
                    credentialLifetimes,
                    credentialConfigVersions,
                    endpoints,
                    events,
                ),
        },
        {
            provide: CREDENTIAL_BATCH_ISSUER,
            inject: [CredentialsService],
            useFactory: (credentials: CredentialsService) =>
                new CredentialsServiceBatchIssuer(credentials),
        },
        {
            provide: IssueCredentialsForKeys,
            inject: [CREDENTIAL_BATCH_ISSUER],
            useFactory: (issuer: CredentialsServiceBatchIssuer) =>
                new IssueCredentialsForKeys(issuer),
        },
        {
            provide: DEFERRED_TRANSACTION_REPOSITORY,
            useClass: TypeOrmDeferredTransactionRepository,
        },
        DeferredTransactionCleanupJob,
        {
            provide: CredentialsServiceDeferredCredentialIssuer,
            inject: [CredentialsService],
            useFactory: (credentials: CredentialsService) =>
                new CredentialsServiceDeferredCredentialIssuer(credentials),
        },
        {
            provide: DEFERRED_APPROVAL_SETTINGS,
            inject: [CredentialsService],
            useFactory: (
                credentials: CredentialsService,
            ): DeferredApprovalSettings => ({
                approvalFor: (tenantId, id) =>
                    credentials.approvalFor(tenantId, id),
                assertClaimsValid: (tenantId, id, claims) =>
                    credentials.validateClaimsForCredential(
                        id,
                        claims,
                        tenantId,
                    ),
            }),
        },
        {
            provide: DEFERRED_DECISION_LOG,
            inject: [
                AuditLogService,
                EVENT_RECORDER,
                DEFERRED_TRANSACTION_EVENTS,
            ],
            useFactory: (
                auditLog: AuditLogService,
                events: EventRecorder,
                transactionEvents: DeferredTransactionEvents,
            ) =>
                new DeferredDecisionRecorder(
                    auditLog,
                    events,
                    transactionEvents,
                ),
        },
        {
            provide: CheckSubjectBinding,
            inject: [
                CREDENTIAL_CONFIGURATION_REPOSITORY,
                SessionStore,
                EVENT_RECORDER,
            ],
            useFactory: (
                configurations: CredentialConfigurationRepository,
                sessions: SessionStore,
                events: EventRecorder,
            ) => new CheckSubjectBinding(configurations, sessions, events),
        },
        {
            provide: IssueDeferredCredential,
            inject: [
                DEFERRED_TRANSACTION_REPOSITORY,
                SessionStore,
                CredentialsServiceDeferredCredentialIssuer,
                StatusListService,
                EVENT_RECORDER,
                DEFERRED_TRANSACTION_EVENTS,
            ],
            useFactory: (
                transactions: DeferredTransactionRepository,
                sessions: SessionStore,
                issuer: CredentialsServiceDeferredCredentialIssuer,
                statusEntries: StatusListService,
                events: EventRecorder,
                transactionEvents: DeferredTransactionEvents,
            ) =>
                new IssueDeferredCredential(
                    transactions,
                    sessions,
                    issuer,
                    statusEntries,
                    events,
                    transactionEvents,
                ),
        },
        {
            provide: CompleteDeferredCredential,
            inject: [
                DEFERRED_TRANSACTION_REPOSITORY,
                SessionStore,
                DEFERRED_APPROVAL_SETTINGS,
                IssueDeferredCredential,
                CheckSubjectBinding,
                EVENT_RECORDER,
                DEFERRED_TRANSACTION_EVENTS,
            ],
            useFactory: (
                transactions: DeferredTransactionRepository,
                sessions: SessionStore,
                settings: DeferredApprovalSettings,
                issue: IssueDeferredCredential,
                subjectBinding: CheckSubjectBinding,
                events: EventRecorder,
                transactionEvents: DeferredTransactionEvents,
            ) =>
                new CompleteDeferredCredential(
                    transactions,
                    sessions,
                    settings,
                    issue,
                    subjectBinding,
                    events,
                    transactionEvents,
                ),
        },
        {
            provide: ApproveDeferredCredential,
            inject: [
                DEFERRED_TRANSACTION_REPOSITORY,
                SessionStore,
                IssueDeferredCredential,
                DEFERRED_DECISION_LOG,
            ],
            useFactory: (
                transactions: DeferredTransactionRepository,
                sessions: SessionStore,
                issue: IssueDeferredCredential,
                decisions: DeferredDecisionLog,
            ) =>
                new ApproveDeferredCredential(
                    transactions,
                    sessions,
                    issue,
                    decisions,
                ),
        },
        {
            provide: RejectDeferredCredential,
            inject: [
                DEFERRED_TRANSACTION_REPOSITORY,
                SessionStore,
                DEFERRED_DECISION_LOG,
            ],
            useFactory: (
                transactions: DeferredTransactionRepository,
                sessions: SessionStore,
                decisions: DeferredDecisionLog,
            ) =>
                new RejectDeferredCredential(transactions, sessions, decisions),
        },
        {
            provide: ListDeferredTransactions,
            inject: [DEFERRED_TRANSACTION_REPOSITORY],
            useFactory: (transactions: DeferredTransactionRepository) =>
                new ListDeferredTransactions(transactions),
        },
        {
            provide: GetDeferredTransaction,
            inject: [DEFERRED_TRANSACTION_REPOSITORY, SessionStore],
            useFactory: (
                transactions: DeferredTransactionRepository,
                sessions: SessionStore,
            ) => new GetDeferredTransaction(transactions, sessions),
        },
        {
            provide: FailDeferredCredential,
            inject: [
                DEFERRED_TRANSACTION_REPOSITORY,
                EVENT_RECORDER,
                DEFERRED_TRANSACTION_EVENTS,
            ],
            useFactory: (
                transactions: DeferredTransactionRepository,
                events: EventRecorder,
                transactionEvents: DeferredTransactionEvents,
            ) =>
                new FailDeferredCredential(
                    transactions,
                    events,
                    transactionEvents,
                ),
        },
        {
            provide: DEFERRED_TRANSACTION_EVENTS,
            inject: [EventEmitter2],
            useFactory: (emitter: EventEmitter2): DeferredTransactionEvents =>
                new EventEmitterDeferredTransactionEvents(emitter),
        },
        ResolveDeferredCredentialRetrieval,
        ResolveAuthorizedCredentialConfiguration,
        ResolveCredentialProofs,
        {
            provide: CREDENTIAL_NOTIFICATION_PUBLISHER,
            useClass: WebhookCredentialNotificationPublisher,
        },
        DeferredCredentialService,
        NonceService,
        Oid4vciService,
        {
            provide: CREDENTIAL_PROOF_VERIFIER,
            inject: [
                Oid4vciSdkFactory,
                BuildIssuerMetadata,
                TrustStoreService,
                X509ValidationService,
                WalletAttestationService,
            ],
            useFactory: (
                sdk: Oid4vciSdkFactory,
                metadata: BuildIssuerMetadata,
                trust: TrustStoreService,
                x509: X509ValidationService,
                walletAttestations: WalletAttestationService,
            ) =>
                new OpenIdCredentialProofVerifier(
                    sdk,
                    metadata,
                    trust,
                    x509,
                    walletAttestations,
                ),
        },
        {
            provide: IssueCredentialsFromProofs,
            inject: [
                CREDENTIAL_PROOF_VERIFIER,
                IssueCredentialsForKeys,
                EVENT_RECORDER,
            ],
            useFactory: (
                verifier: CredentialProofVerifier,
                issuer: IssueCredentialsForKeys,
                events: EventRecorder,
            ) => new IssueCredentialsFromProofs(verifier, issuer, events),
        },
        {
            provide: HandleCredentialNotification,
            inject: [
                RecordCredentialNotification,
                WEBHOOK_ENDPOINT_REPOSITORY,
                CREDENTIAL_NOTIFICATION_PUBLISHER,
                ChangeSessionState,
            ],
            useFactory: (
                record: RecordCredentialNotification,
                endpoints: WebhookEndpointRepository,
                publisher: CredentialNotificationPublisher,
                state: ChangeSessionState,
            ) =>
                new HandleCredentialNotification(
                    record,
                    endpoints,
                    publisher,
                    state,
                ),
        },
        {
            provide: CREDENTIAL_AUTHORIZATION_SOURCES,
            inject: [
                AuthorizeService,
                AuthorizationServersService,
                ChainedAsService,
                IssuanceService,
                OID4VCI_SETTINGS,
            ],
            useFactory: (
                authorization: AuthorizeService,
                servers: AuthorizationServersService,
                chained: ChainedAsService,
                issuance: IssuanceService,
                settings: Oid4vciSettings,
            ) =>
                new ConfiguredCredentialAuthorizationSources(
                    authorization,
                    servers,
                    chained,
                    issuance,
                    settings,
                ),
        },
        {
            provide: CorrelateCredentialTokenSession,
            inject: [
                CREDENTIAL_AUTHORIZATION_SOURCES,
                SessionStore,
                CREDENTIAL_AUTHORIZATION_SERVER_BINDINGS,
            ],
            useFactory: (
                sources: CredentialAuthorizationSources,
                sessions: SessionStore,
                bindings: CredentialAuthorizationServerBindings,
            ) =>
                new CorrelateCredentialTokenSession(
                    sources,
                    sessions,
                    bindings,
                ),
        },
        {
            provide: ResolveCredentialSession,
            inject: [
                CorrelateCredentialTokenSession,
                CREDENTIAL_AUTHORIZATION_SOURCES,
                SessionStore,
                ResolveExternalAuthorizationSession,
                CREDENTIAL_CLAIMS_PROVIDER,
                CheckSubjectBinding,
                REFRESH_GRANT_CREDENTIAL_STATUSES,
            ],
            useFactory: (
                correlation: CorrelateCredentialTokenSession,
                sources: CredentialAuthorizationSources,
                sessions: SessionStore,
                externalSessions: ResolveExternalAuthorizationSession,
                claims: CredentialClaimsProvider,
                subjectBinding: CheckSubjectBinding,
                statuses: RefreshGrantCredentialStatuses,
            ) =>
                new ResolveCredentialSession(
                    correlation,
                    sources,
                    sessions,
                    externalSessions,
                    claims,
                    subjectBinding,
                    statuses,
                ),
        },
        WellKnownService,
    ],
    exports: [AuthorizationModule],
})
export class IssuanceModule {}
