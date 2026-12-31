import { HttpModule, HttpService } from "@nestjs/axios";
import { Module, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    getRepositoryToken,
    InjectRepository,
    TypeOrmModule,
} from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { CryptoModule } from "../../../../crypto/crypto.module.js";
import { CryptoService } from "../../../../crypto/crypto.service.js";
import { KeyChainService } from "../../../../crypto/key/key-chain.service.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../../../event-register/ports/event-recorder.js";
import { SecretsModule } from "../../../../platform/secrets/secrets.module.js";
import { TenantSecretModule } from "../../../../platform/secrets/tenant-secrets/tenant-secret.module.js";
import { CreateSession } from "../../../../session/application/create-session.js";
import { SessionClaimsHolders } from "../../../../session/application/session-claims-holders.js";
import { SessionStore } from "../../../../session/application/session-store.js";
import { TxCodeAttempts } from "../../../../session/application/tx-code-attempts.js";
import { SessionModule } from "../../../../session/session.module.js";
import { SessionConfigService } from "../../../../session/session-config.service.js";
import { TrustModule } from "../../../../trust/trust.module.js";
import { WalletAttestationService } from "../../../../trust/wallet-attestation.service.js";
import { Oid4vpModule } from "../../../../verifier/oid4vp/oid4vp.module.js";
import { PresentationsModule } from "../../../../verifier/presentations/presentations.module.js";
import { OutboundUrlPolicyModule } from "../../../../webhook/outbound-url-policy.module.js";
import { OutboundUrlPolicyService } from "../../../../webhook/outbound-url-policy.service.js";
import { AuthenticSourcesModule } from "../../../authentic-sources/authentic-sources.module.js";
import { ConfigurationModule } from "../../../configuration/configuration.module.js";
import { CheckSubjectBinding } from "../../../configuration/credentials/application/check-subject-binding.js";
import {
    CREDENTIAL_CLAIMS_PROVIDER,
    type CredentialClaimsProvider,
} from "../../../configuration/credentials/domain/credential-claims.js";
import {
    CREDENTIAL_CONFIGURATION_REPOSITORY,
    type CredentialConfigurationRepository,
} from "../../../configuration/credentials/ports/credential-configuration.repository.js";
import { IssuanceService } from "../../../configuration/issuance/issuance.service.js";
import { WebhookEndpointSides } from "../../../configuration/webhook-endpoint/application/webhook-endpoint-sides.js";
import {
    WEBHOOK_ENDPOINT_OFFER_USE,
    type WebhookEndpointOfferUse,
} from "../../../configuration/webhook-endpoint/ports/webhook-endpoint-offer-use.js";
import { StatusListService } from "../../../status-list/status-list.service.js";
import { StatusListConfigService } from "../../../status-list/status-list-config.service.js";
import { RecordedIssuanceWebhookEndpoints } from "../adapters/recorded-issuance-webhook-endpoints.js";
import { RepositoryCredentialConfigurationAvailability } from "../adapters/repository-credential-configuration-availability.js";
import { CredentialNonceModule } from "../credential-nonce.module.js";
import { DpopProofModule } from "../dpop-proof.module.js";
import { InteractiveAuthSessionEntity } from "../entities/interactive-auth-session.entity.js";
import { OID4VCI_SETTINGS, type Oid4vciSettings } from "../oid4vci-settings.js";
import { CREDENTIAL_AUTHORIZATION_SERVER_BINDINGS } from "../ports/credential-authorization-server-bindings.js";
import {
    DISABLED_CREDENTIAL_CONFIGURATIONS,
    type DisabledCredentialConfigurations,
} from "../ports/disabled-credential-configurations.js";
import {
    DPOP_PROOF_REPLAY_REGISTRY,
    type DpopProofReplayRegistry,
} from "../ports/dpop-proof-replay-registry.js";
import {
    ISSUANCE_WEBHOOK_ENDPOINTS,
    type IssuanceWebhookEndpoints,
} from "../ports/issuance-webhook-endpoints.js";
import {
    UNKNOWN_CREDENTIAL_CONFIGURATIONS,
    type UnknownCredentialConfigurations,
} from "../ports/unknown-credential-configurations.js";
import {
    ConfiguredBuiltInAuthorizationServerConfiguration,
    CryptoOAuthAuthorizationServerFactory,
    KeyChainAccessTokenSigningKeys,
    WalletAttestationClientVerifier,
} from "./adapters/built-in-authorization-server.adapters.js";
import {
    CHAINED_AS_SESSION_CLEANUP_SETTINGS,
    ChainedAsSessionCleanupJob,
} from "./adapters/chained-as-session-cleanup.job.js";
import { JoseRefreshTokenSealer } from "./adapters/jose-refresh-token-sealer.js";
import { OtelTxCodeLockoutReporter } from "./adapters/otel-tx-code-lockout-reporter.js";
import { TypeOrmChainedAsSessionRepository } from "./adapters/typeorm-chained-as-session.repository.js";
import { TypeOrmChainedAsUpstreamClaimsRetention } from "./adapters/typeorm-chained-as-upstream-claims-retention.js";
import { TypeOrmInteractiveAuthSessionRepository } from "./adapters/typeorm-interactive-auth-session.repository.js";
import { TypeOrmRefreshGrantRepository } from "./adapters/typeorm-refresh-grant.repository.js";
import { AuthorizePushedRequest } from "./application/authorize-pushed-request.js";
import { BuildBuiltInAuthorizationServerMetadata } from "./application/build-built-in-authorization-server-metadata.js";
import { ExchangeAccessToken } from "./application/exchange-access-token.js";
import { HostedSealedRefresh } from "./application/hosted-sealed-refresh.js";
import { PushAuthorizationRequest } from "./application/push-authorization-request.js";
import { RevokeRefreshGrant } from "./application/revoke-refresh-grant.js";
import { ResolveSealedClaims } from "./application/sealed-refresh-claims.js";
import { AuthorizationServersController } from "./authorization-servers/authorization-servers.controller.js";
import { AuthorizationServersService } from "./authorization-servers/authorization-servers.service.js";
import { AuthorizeController } from "./authorize/authorize.controller.js";
import { AuthorizeService } from "./authorize/authorize.service.js";
import { InteractiveAuthorizationController } from "./authorize/interactive-authorization.controller.js";
import { InteractiveAuthorizationService } from "./authorize/interactive-authorization.service.js";
import { HttpOidcDiscoveryResolver } from "./chained-as/adapters/http-oidc-discovery-resolver.js";
import { HttpOidcKeyResolver } from "./chained-as/adapters/http-oidc-key-resolver.js";
import { HttpOidcTokenExchanger } from "./chained-as/adapters/http-oidc-token-exchanger.js";
import { ChainedAsController } from "./chained-as/chained-as.controller.js";
import { ChainedAsService } from "./chained-as/chained-as.service.js";
import { OIDC_DISCOVERY_RESOLVER } from "./chained-as/ports/oidc-discovery-resolver.js";
import { OIDC_KEY_RESOLVER } from "./chained-as/ports/oidc-key-resolver.js";
import { OIDC_TOKEN_EXCHANGER } from "./chained-as/ports/oidc-token-exchanger.js";
import {
    ACCESS_TOKEN_SIGNING_KEYS,
    type AccessTokenSigningKeys,
} from "./ports/access-token-signing-keys.js";
import {
    BUILT_IN_AUTHORIZATION_SERVER_CONFIGURATION,
    type BuiltInAuthorizationServerConfiguration,
} from "./ports/built-in-authorization-server-configuration.js";
import {
    CHAINED_AS_SESSION_REPOSITORY,
    type ChainedAsSessionRepository,
} from "./ports/chained-as-session.repository.js";
import {
    CLIENT_ATTESTATION_VERIFIER,
    type ClientAttestationVerifier,
} from "./ports/client-attestation-verifier.js";
import { INTERACTIVE_AUTH_SESSION_REPOSITORY } from "./ports/interactive-auth-session.repository.js";
import {
    OAUTH_AUTHORIZATION_SERVER_FACTORY,
    type OAuthAuthorizationServerFactory,
} from "./ports/oauth-authorization-server-factory.js";
import {
    REFRESH_GRANT_REPOSITORY,
    type RefreshGrantRepository,
} from "./ports/refresh-grant.repository.js";
import {
    REFRESH_GRANT_CREDENTIAL_STATUSES,
    type RefreshGrantCredentialStatuses,
} from "./ports/refresh-grant-credential-status.js";
import {
    REFRESH_TOKEN_SEALER,
    type RefreshTokenSealer,
} from "./ports/refresh-token-sealer.js";
import {
    TX_CODE_LOCKOUT_REPORTER,
    type TxCodeLockoutReporter,
} from "./ports/tx-code-lockout-reporter.js";
import { RefreshGrantsController } from "./refresh-grants/refresh-grants.controller.js";
import { ChainedAsSessionEntity } from "./shared/entities/chained-as-session.entity.js";
import { RefreshGrantEntity } from "./shared/entities/refresh-grant.entity.js";

/** Built-in authorization server: ports, use cases and typed settings. */
export const builtInAuthorizationServerProviders = [
    {
        provide: OID4VCI_SETTINGS,
        inject: [ConfigService],
        useFactory: (config: ConfigService): Oid4vciSettings => ({
            publicUrl: config.getOrThrow<string>("PUBLIC_URL"),
            internalUrl: config.get<string>("INTERNAL_URL"),
        }),
    },
    {
        provide: OAUTH_AUTHORIZATION_SERVER_FACTORY,
        inject: [CryptoService],
        useFactory: (crypto: CryptoService) =>
            new CryptoOAuthAuthorizationServerFactory(crypto),
    },
    {
        provide: BUILT_IN_AUTHORIZATION_SERVER_CONFIGURATION,
        inject: [
            IssuanceService,
            StatusListConfigService,
            SessionConfigService,
        ],
        useFactory: (
            issuance: IssuanceService,
            statusLists: StatusListConfigService,
            sessionConfig: SessionConfigService,
        ) =>
            new ConfiguredBuiltInAuthorizationServerConfiguration(
                issuance,
                statusLists,
                sessionConfig,
            ),
    },
    {
        provide: CLIENT_ATTESTATION_VERIFIER,
        inject: [WalletAttestationService],
        useFactory: (walletAttestation: WalletAttestationService) =>
            new WalletAttestationClientVerifier(walletAttestation),
    },
    {
        provide: ACCESS_TOKEN_SIGNING_KEYS,
        inject: [KeyChainService],
        useFactory: (keyChain: KeyChainService) =>
            new KeyChainAccessTokenSigningKeys(keyChain),
    },
    {
        provide: BuildBuiltInAuthorizationServerMetadata,
        inject: [
            BUILT_IN_AUTHORIZATION_SERVER_CONFIGURATION,
            OAUTH_AUTHORIZATION_SERVER_FACTORY,
            OID4VCI_SETTINGS,
        ],
        useFactory: (
            configuration: BuiltInAuthorizationServerConfiguration,
            servers: OAuthAuthorizationServerFactory,
            settings: Oid4vciSettings,
        ) =>
            new BuildBuiltInAuthorizationServerMetadata(
                configuration,
                servers,
                settings,
            ),
    },
    {
        provide: REFRESH_TOKEN_SEALER,
        useClass: JoseRefreshTokenSealer,
    },
    {
        provide: REFRESH_GRANT_REPOSITORY,
        inject: [getRepositoryToken(RefreshGrantEntity)],
        useFactory: (repository: Repository<RefreshGrantEntity>) =>
            new TypeOrmRefreshGrantRepository(repository),
    },
    {
        provide: REFRESH_GRANT_CREDENTIAL_STATUSES,
        inject: [StatusListService],
        useFactory: (
            statusLists: StatusListService,
        ): RefreshGrantCredentialStatuses => ({
            statuses: (tenantId, refreshGrantId) =>
                statusLists.refreshGrantStatuses(tenantId, refreshGrantId),
            sessionStatuses: (tenantId, sessionId) =>
                statusLists.sessionRefreshStatuses(tenantId, sessionId),
        }),
    },
    {
        provide: ResolveSealedClaims,
        inject: [
            CREDENTIAL_CLAIMS_PROVIDER,
            CREDENTIAL_CONFIGURATION_REPOSITORY,
            SessionStore,
            EVENT_RECORDER,
            ISSUANCE_WEBHOOK_ENDPOINTS,
        ],
        useFactory: (
            claims: CredentialClaimsProvider,
            configurations: CredentialConfigurationRepository,
            sessions: SessionStore,
            events: EventRecorder,
            endpoints: IssuanceWebhookEndpoints,
        ) =>
            new ResolveSealedClaims(
                claims,
                new CheckSubjectBinding(configurations, sessions, events),
                configurations,
                endpoints,
            ),
    },
    {
        provide: ISSUANCE_WEBHOOK_ENDPOINTS,
        inject: [WebhookEndpointSides, WEBHOOK_ENDPOINT_OFFER_USE],
        useFactory: (
            sides: WebhookEndpointSides,
            offerUse: WebhookEndpointOfferUse,
        ) => new RecordedIssuanceWebhookEndpoints(sides, offerUse),
    },
    {
        provide: HostedSealedRefresh,
        inject: [
            REFRESH_TOKEN_SEALER,
            ResolveSealedClaims,
            SessionStore,
            CreateSession,
            REFRESH_GRANT_CREDENTIAL_STATUSES,
        ],
        useFactory: (
            sealer: RefreshTokenSealer,
            claims: ResolveSealedClaims,
            sessions: SessionStore,
            createSession: CreateSession,
            statuses: RefreshGrantCredentialStatuses,
        ) =>
            new HostedSealedRefresh(
                sealer,
                claims,
                sessions,
                createSession,
                statuses,
            ),
    },
    {
        provide: TX_CODE_LOCKOUT_REPORTER,
        useClass: OtelTxCodeLockoutReporter,
    },
    {
        provide: ExchangeAccessToken,
        inject: [
            OAUTH_AUTHORIZATION_SERVER_FACTORY,
            SessionStore,
            TxCodeAttempts,
            BUILT_IN_AUTHORIZATION_SERVER_CONFIGURATION,
            BuildBuiltInAuthorizationServerMetadata,
            CLIENT_ATTESTATION_VERIFIER,
            ACCESS_TOKEN_SIGNING_KEYS,
            UNKNOWN_CREDENTIAL_CONFIGURATIONS,
            OID4VCI_SETTINGS,
            DPOP_PROOF_REPLAY_REGISTRY,
            EVENT_RECORDER,
            DISABLED_CREDENTIAL_CONFIGURATIONS,
            REFRESH_TOKEN_SEALER,
            REFRESH_GRANT_REPOSITORY,
            ResolveSealedClaims,
            CreateSession,
            REFRESH_GRANT_CREDENTIAL_STATUSES,
            TX_CODE_LOCKOUT_REPORTER,
        ],
        useFactory: (
            servers: OAuthAuthorizationServerFactory,
            sessions: SessionStore,
            txCodeAttempts: TxCodeAttempts,
            configuration: BuiltInAuthorizationServerConfiguration,
            metadata: BuildBuiltInAuthorizationServerMetadata,
            clientAttestation: ClientAttestationVerifier,
            signingKeys: AccessTokenSigningKeys,
            requestableConfigurations: UnknownCredentialConfigurations,
            settings: Oid4vciSettings,
            dpopProofs: DpopProofReplayRegistry,
            events: EventRecorder,
            disabledConfigurations: DisabledCredentialConfigurations,
            sealer: RefreshTokenSealer,
            grants: RefreshGrantRepository,
            claims: ResolveSealedClaims,
            createSession: CreateSession,
            statuses: RefreshGrantCredentialStatuses,
            txCodeLockouts: TxCodeLockoutReporter,
        ) =>
            new ExchangeAccessToken(
                servers,
                sessions,
                txCodeAttempts,
                configuration,
                metadata,
                clientAttestation,
                signingKeys,
                requestableConfigurations,
                settings,
                dpopProofs,
                events,
                disabledConfigurations,
                {
                    sealer,
                    grants,
                    claims,
                    sessions: createSession,
                    statuses,
                },
                txCodeLockouts,
            ),
    },
    {
        provide: RepositoryCredentialConfigurationAvailability,
        inject: [CREDENTIAL_CONFIGURATION_REPOSITORY],
        useFactory: (configurations: CredentialConfigurationRepository) =>
            new RepositoryCredentialConfigurationAvailability(configurations),
    },
    {
        provide: DISABLED_CREDENTIAL_CONFIGURATIONS,
        useExisting: RepositoryCredentialConfigurationAvailability,
    },
    {
        provide: UNKNOWN_CREDENTIAL_CONFIGURATIONS,
        useExisting: RepositoryCredentialConfigurationAvailability,
    },
    {
        provide: CREDENTIAL_AUTHORIZATION_SERVER_BINDINGS,
        useExisting: RepositoryCredentialConfigurationAvailability,
    },
    {
        provide: PushAuthorizationRequest,
        inject: [
            OAUTH_AUTHORIZATION_SERVER_FACTORY,
            SessionStore,
            CreateSession,
            BUILT_IN_AUTHORIZATION_SERVER_CONFIGURATION,
            BuildBuiltInAuthorizationServerMetadata,
            CLIENT_ATTESTATION_VERIFIER,
            DPOP_PROOF_REPLAY_REGISTRY,
            UNKNOWN_CREDENTIAL_CONFIGURATIONS,
            EVENT_RECORDER,
        ],
        // The inject list above names the constructor's arguments in order.
        useFactory: (
            ...dependencies: ConstructorParameters<
                typeof PushAuthorizationRequest
            >
        ) => new PushAuthorizationRequest(...dependencies),
    },
    {
        provide: AuthorizePushedRequest,
        inject: [SessionStore, OID4VCI_SETTINGS, EVENT_RECORDER],
        useFactory: (
            sessions: SessionStore,
            settings: Oid4vciSettings,
            events: EventRecorder,
        ) => new AuthorizePushedRequest(sessions, settings, events),
    },
];

/**
 * Authorization Module - Groups the OID4VCI authorization server implementations.
 *
 * Bundles the three authorization-server variants and their shared logic:
 * - `authorize` — the issuer-native OAuth 2.0 / OID4VCI authorization server
 *   (authorization code, pre-authorized code, refresh token, interactive auth).
 * - `authorization-servers` — managed OID4VP-backed authorization servers.
 * - `chained-as` — chained authorization server delegating to an upstream OIDC provider.
 *
 * The authorization-server services are exported so the surrounding issuance
 * components (e.g. metadata and well-known endpoints) can consume them.
 */
@Module({
    imports: [
        AuthenticSourcesModule,
        SecretsModule,
        TenantSecretModule,
        CryptoModule,
        ConfigurationModule,
        Oid4vpModule,
        PresentationsModule,
        SessionModule,
        CredentialNonceModule,
        DpopProofModule,
        HttpModule,
        TrustModule,
        OutboundUrlPolicyModule,
        TypeOrmModule.forFeature([
            InteractiveAuthSessionEntity,
            ChainedAsSessionEntity,
            RefreshGrantEntity,
        ]),
    ],
    controllers: [
        AuthorizeController,
        InteractiveAuthorizationController,
        ChainedAsController,
        AuthorizationServersController,
        RefreshGrantsController,
    ],
    providers: [
        ...builtInAuthorizationServerProviders,
        {
            provide: INTERACTIVE_AUTH_SESSION_REPOSITORY,
            inject: [getRepositoryToken(InteractiveAuthSessionEntity)],
            useFactory: (
                repository: Repository<InteractiveAuthSessionEntity>,
            ) => new TypeOrmInteractiveAuthSessionRepository(repository),
        },
        {
            provide: CHAINED_AS_SESSION_REPOSITORY,
            inject: [getRepositoryToken(ChainedAsSessionEntity)],
            useFactory: (repository: Repository<ChainedAsSessionEntity>) =>
                new TypeOrmChainedAsSessionRepository(repository),
        },
        ChainedAsSessionCleanupJob,
        {
            provide: CHAINED_AS_SESSION_CLEANUP_SETTINGS,
            inject: [ConfigService],
            // Runs on the session tidy-up interval.
            useFactory: (config: ConfigService) => ({
                cleanupIntervalMs:
                    config.getOrThrow<number>("SESSION_TIDY_UP_INTERVAL") *
                    1000,
            }),
        },
        AuthorizeService,
        InteractiveAuthorizationService,
        ChainedAsService,
        {
            provide: OIDC_DISCOVERY_RESOLVER,
            inject: [OutboundUrlPolicyService],
            useFactory: (outboundUrlPolicy: OutboundUrlPolicyService) =>
                new HttpOidcDiscoveryResolver(outboundUrlPolicy),
        },
        {
            provide: OIDC_KEY_RESOLVER,
            inject: [OutboundUrlPolicyService],
            useFactory: (outboundUrlPolicy: OutboundUrlPolicyService) =>
                new HttpOidcKeyResolver(outboundUrlPolicy),
        },
        {
            provide: OIDC_TOKEN_EXCHANGER,
            inject: [HttpService, OutboundUrlPolicyService],
            useFactory: (
                http: HttpService,
                outboundUrlPolicy: OutboundUrlPolicyService,
            ) => new HttpOidcTokenExchanger(http, outboundUrlPolicy),
        },
        AuthorizationServersService,
        {
            provide: RevokeRefreshGrant,
            inject: [
                SessionStore,
                REFRESH_GRANT_REPOSITORY,
                CHAINED_AS_SESSION_REPOSITORY,
            ],
            useFactory: (
                sessions: SessionStore,
                grants: RefreshGrantRepository,
                chainedSessions: ChainedAsSessionRepository,
            ) => new RevokeRefreshGrant(sessions, grants, chainedSessions),
        },
    ],
    exports: [
        OID4VCI_SETTINGS,
        DISABLED_CREDENTIAL_CONFIGURATIONS,
        // Offers and the credential endpoint read which authorization
        // servers a configuration names.
        CREDENTIAL_AUTHORIZATION_SERVER_BINDINGS,
        // The credential endpoint stops by the rule of the refresh check.
        REFRESH_GRANT_CREDENTIAL_STATUSES,
        // Credential offers keep their endpoint for the issuance side.
        ISSUANCE_WEBHOOK_ENDPOINTS,
        AuthorizeService,
        InteractiveAuthorizationService,
        ChainedAsService,
        AuthorizationServersService,
    ],
})
export class AuthorizationModule implements OnModuleInit {
    constructor(
        private readonly claimsHolders: SessionClaimsHolders,
        @InjectRepository(ChainedAsSessionEntity)
        private readonly chainedSessions: Repository<ChainedAsSessionEntity>,
    ) {}

    /** Retention removes the upstream claims with their sessions' claims. */
    onModuleInit(): void {
        this.claimsHolders.register(
            new TypeOrmChainedAsUpstreamClaimsRetention(this.chainedSessions),
        );
    }
}
