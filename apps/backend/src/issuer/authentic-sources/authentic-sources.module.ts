import { HttpModule, HttpService } from "@nestjs/axios";
import { Module, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    getRepositoryToken,
    InjectRepository,
    TypeOrmModule,
} from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { KeyChainService } from "../../crypto/key/key-chain.service.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../event-register/ports/event-recorder.js";
import { SessionClaimsHolders } from "../../session/application/session-claims-holders.js";
import { SessionModule } from "../../session/session.module.js";
import { outboundFetch } from "../../webhook/outbound-fetch.js";
import { OutboundUrlPolicyModule } from "../../webhook/outbound-url-policy.module.js";
import { OutboundUrlPolicyService } from "../../webhook/outbound-url-policy.service.js";
import { IssuanceConfig } from "../configuration/issuance/entities/issuance-config.entity.js";
import { builtInAuthorizationServerIssuer } from "../issuance/oid4vci/authorization/application/build-built-in-authorization-server-metadata.js";
import { InteractiveAuthSessionEntity } from "../issuance/oid4vci/entities/interactive-auth-session.entity.js";
import { Etsi119478Client } from "./adapters/etsi-119478-client.js";
import { IssuanceConfigAuthenticSourceConfigs } from "./adapters/issuance-config-authentic-source-configs.js";
import { TypeOrmAuthenticSourceAuthorizations } from "./adapters/typeorm-authentic-source-authorizations.js";
import { TypeOrmAuthenticSourceRetention } from "./adapters/typeorm-authentic-source-retention.js";
import { TypeOrmAuthenticSourceSteps } from "./adapters/typeorm-authentic-source-steps.js";
import { AuthenticSourceClaimCalls } from "./application/authentic-source-claim-calls.js";
import { BeginAuthenticSourceAuthorization } from "./application/begin-authentic-source-authorization.js";
import { CompleteAuthenticSourceAuthorization } from "./application/complete-authentic-source-authorization.js";
import {
    AUTHENTIC_SOURCE_CALLBACK_URL,
    type AuthenticSourceCallbackUrl,
    authenticSourceCallbackUrl,
} from "./authentic-source-callback-url.js";
import {
    AUTHENTIC_SOURCE_ISSUER,
    type AuthenticSourceIssuer,
} from "./authentic-source-issuer.js";
import { AuthenticSourcesController } from "./authentic-sources.controller.js";
import { AuthenticSourceAuthorizationEntity } from "./entities/authentic-source-authorization.entity.js";
import {
    AUTHENTIC_SOURCE_AUTHORIZATIONS,
    type AuthenticSourceAuthorizations,
} from "./ports/authentic-source-authorizations.js";
import {
    AUTHENTIC_SOURCE_CLIENT,
    type AuthenticSourceClient,
} from "./ports/authentic-source-client.js";
import {
    AUTHENTIC_SOURCE_CONFIGS,
    type AuthenticSourceConfigs,
} from "./ports/authentic-source-configs.js";
import {
    AUTHENTIC_SOURCE_STEPS,
    type AuthenticSourceSteps,
} from "./ports/authentic-source-steps.js";

/** Time limit of one request to an authentic source. */
const TIMEOUT_MS = 10_000;
/** Largest answer read from an authentic source. */
const MAX_BYTES = 1024 * 1024;

/**
 * ETSI TS 119 478 authentic sources: the authorization step in which the
 * person signs in at the authentic source, the stored DPoP-bound tokens,
 * and the I2 Verify and I3 Retrieve calls of claim source rules.
 */
@Module({
    imports: [
        HttpModule,
        OutboundUrlPolicyModule,
        SessionModule,
        TypeOrmModule.forFeature([
            AuthenticSourceAuthorizationEntity,
            IssuanceConfig,
            InteractiveAuthSessionEntity,
        ]),
    ],
    controllers: [AuthenticSourcesController],
    providers: [
        {
            provide: AUTHENTIC_SOURCE_CALLBACK_URL,
            inject: [ConfigService],
            useFactory: (config: ConfigService) =>
                authenticSourceCallbackUrl(
                    config.getOrThrow<string>("PUBLIC_URL"),
                ),
        },
        {
            // The issuer of the built-in authorization server's metadata.
            provide: AUTHENTIC_SOURCE_ISSUER,
            inject: [ConfigService],
            useFactory: (config: ConfigService): AuthenticSourceIssuer => {
                const settings = {
                    publicUrl: config.getOrThrow<string>("PUBLIC_URL"),
                };
                return (tenantId) =>
                    builtInAuthorizationServerIssuer(settings, tenantId);
            },
        },
        {
            provide: AUTHENTIC_SOURCE_AUTHORIZATIONS,
            inject: [getRepositoryToken(AuthenticSourceAuthorizationEntity)],
            useFactory: (
                rows: Repository<AuthenticSourceAuthorizationEntity>,
            ) => new TypeOrmAuthenticSourceAuthorizations(rows),
        },
        {
            provide: AUTHENTIC_SOURCE_CONFIGS,
            inject: [getRepositoryToken(IssuanceConfig)],
            useFactory: (configs: Repository<IssuanceConfig>) =>
                new IssuanceConfigAuthenticSourceConfigs(configs),
        },
        {
            provide: AUTHENTIC_SOURCE_STEPS,
            inject: [getRepositoryToken(InteractiveAuthSessionEntity)],
            useFactory: (sessions: Repository<InteractiveAuthSessionEntity>) =>
                new TypeOrmAuthenticSourceSteps(sessions),
        },
        {
            provide: AUTHENTIC_SOURCE_CLIENT,
            inject: [HttpService, OutboundUrlPolicyService, KeyChainService],
            useFactory: (
                http: HttpService,
                policy: OutboundUrlPolicyService,
                keyChains: KeyChainService,
            ) =>
                new Etsi119478Client(
                    outboundFetch(http, policy, {
                        timeoutMs: TIMEOUT_MS,
                        maxBytes: MAX_BYTES,
                    }),
                    keyChains,
                ),
        },
        {
            provide: BeginAuthenticSourceAuthorization,
            inject: [
                AUTHENTIC_SOURCE_STEPS,
                AUTHENTIC_SOURCE_CONFIGS,
                AUTHENTIC_SOURCE_AUTHORIZATIONS,
                AUTHENTIC_SOURCE_CLIENT,
                AUTHENTIC_SOURCE_CALLBACK_URL,
            ],
            useFactory: (
                steps: AuthenticSourceSteps,
                configs: AuthenticSourceConfigs,
                authorizations: AuthenticSourceAuthorizations,
                client: AuthenticSourceClient,
                callbackUrl: AuthenticSourceCallbackUrl,
            ) =>
                new BeginAuthenticSourceAuthorization(
                    steps,
                    configs,
                    authorizations,
                    client,
                    callbackUrl,
                ),
        },
        {
            provide: CompleteAuthenticSourceAuthorization,
            inject: [
                AUTHENTIC_SOURCE_CONFIGS,
                AUTHENTIC_SOURCE_AUTHORIZATIONS,
                AUTHENTIC_SOURCE_CLIENT,
                AUTHENTIC_SOURCE_STEPS,
                EVENT_RECORDER,
                AUTHENTIC_SOURCE_CALLBACK_URL,
            ],
            useFactory: (
                configs: AuthenticSourceConfigs,
                authorizations: AuthenticSourceAuthorizations,
                client: AuthenticSourceClient,
                steps: AuthenticSourceSteps,
                events: EventRecorder,
                callbackUrl: AuthenticSourceCallbackUrl,
            ) =>
                new CompleteAuthenticSourceAuthorization(
                    configs,
                    authorizations,
                    client,
                    steps,
                    events,
                    callbackUrl,
                ),
        },
        {
            provide: AuthenticSourceClaimCalls,
            inject: [
                AUTHENTIC_SOURCE_CONFIGS,
                AUTHENTIC_SOURCE_AUTHORIZATIONS,
                AUTHENTIC_SOURCE_CLIENT,
                EVENT_RECORDER,
            ],
            useFactory: (
                configs: AuthenticSourceConfigs,
                authorizations: AuthenticSourceAuthorizations,
                client: AuthenticSourceClient,
                events: EventRecorder,
            ) =>
                new AuthenticSourceClaimCalls(
                    configs,
                    authorizations,
                    client,
                    events,
                ),
        },
    ],
    exports: [
        AuthenticSourceClaimCalls,
        BeginAuthenticSourceAuthorization,
        AUTHENTIC_SOURCE_CALLBACK_URL,
    ],
})
export class AuthenticSourcesModule implements OnModuleInit {
    constructor(
        private readonly claimsHolders: SessionClaimsHolders,
        @InjectRepository(AuthenticSourceAuthorizationEntity)
        private readonly authorizations: Repository<AuthenticSourceAuthorizationEntity>,
    ) {}

    /** Retention removes the authorizations with their sessions' claims. */
    onModuleInit(): void {
        this.claimsHolders.register(
            new TypeOrmAuthenticSourceRetention(this.authorizations),
        );
    }
}
