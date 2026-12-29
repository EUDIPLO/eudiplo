import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { MetricService } from "nestjs-otel";
import { describe, expect, it, vi } from "vitest";
import { CryptoService } from "../../../../crypto/crypto.service.js";
import { KeyChainService } from "../../../../crypto/key/key-chain.service.js";
import {
    EVENT_RECORDER,
    NO_EVENTS,
} from "../../../../event-register/ports/event-recorder.js";
import { ENCRYPTION_KEY_PROVIDER } from "../../../../platform/data-encryption/providers/encryption-key-provider.interface.js";
import { CreateSession } from "../../../../session/application/create-session.js";
import { SessionStore } from "../../../../session/application/session-store.js";
import { TxCodeAttempts } from "../../../../session/application/tx-code-attempts.js";
import { SessionConfigService } from "../../../../session/session-config.service.js";
import { WalletAttestationService } from "../../../../trust/wallet-attestation.service.js";
import { CREDENTIAL_CLAIMS_PROVIDER } from "../../../configuration/credentials/domain/credential-claims.js";
import { CREDENTIAL_CONFIGURATION_REPOSITORY } from "../../../configuration/credentials/ports/credential-configuration.repository.js";
import { IssuanceService } from "../../../configuration/issuance/issuance.service.js";
import { WebhookEndpointSides } from "../../../configuration/webhook-endpoint/application/webhook-endpoint-sides.js";
import { WEBHOOK_ENDPOINT_OFFER_USE } from "../../../configuration/webhook-endpoint/ports/webhook-endpoint-offer-use.js";
import { StatusListService } from "../../../status-list/status-list.service.js";
import { StatusListConfigService } from "../../../status-list/status-list-config.service.js";
import { RecordedIssuanceWebhookEndpoints } from "../adapters/recorded-issuance-webhook-endpoints.js";
import { RepositoryCredentialConfigurationAvailability } from "../adapters/repository-credential-configuration-availability.js";
import { OID4VCI_SETTINGS } from "../oid4vci-settings.js";
import { DISABLED_CREDENTIAL_CONFIGURATIONS } from "../ports/disabled-credential-configurations.js";
import { DPOP_PROOF_REPLAY_REGISTRY } from "../ports/dpop-proof-replay-registry.js";
import { ISSUANCE_WEBHOOK_ENDPOINTS } from "../ports/issuance-webhook-endpoints.js";
import { OtelTxCodeLockoutReporter } from "./adapters/otel-tx-code-lockout-reporter.js";
import { AuthorizePushedRequest } from "./application/authorize-pushed-request.js";
import { BuildBuiltInAuthorizationServerMetadata } from "./application/build-built-in-authorization-server-metadata.js";
import { ExchangeAccessToken } from "./application/exchange-access-token.js";
import { HostedSealedRefresh } from "./application/hosted-sealed-refresh.js";
import { PushAuthorizationRequest } from "./application/push-authorization-request.js";
import { ResolveSealedClaims } from "./application/sealed-refresh-claims.js";
import { builtInAuthorizationServerProviders } from "./authorization.module.js";
import { RefreshGrantEntity } from "./shared/entities/refresh-grant.entity.js";

describe("AuthorizationModule wiring", () => {
    it("constructs the built-in authorization server use cases from their ports", async () => {
        const statusLists = {
            refreshGrantStatuses: vi.fn().mockResolvedValue([1]),
            sessionRefreshStatuses: vi.fn().mockResolvedValue([2]),
        };
        const dpopProofs = { register: vi.fn() };
        const events = { ...NO_EVENTS };
        const lockouts = { add: vi.fn() };
        const getCounter = vi.fn(() => lockouts);
        const endpointSides = {
            claimUnrecorded: vi.fn().mockResolvedValue(false),
        };
        const moduleRef = await Test.createTestingModule({
            providers: [
                ...builtInAuthorizationServerProviders,
                { provide: WebhookEndpointSides, useValue: endpointSides },
                {
                    provide: ConfigService,
                    useValue: {
                        getOrThrow: () => "https://issuer.example",
                        get: () => undefined,
                    },
                },
                {
                    provide: CryptoService,
                    useValue: { getCallbackContext: vi.fn(() => ({})) },
                },
                {
                    provide: IssuanceService,
                    useValue: {
                        getIssuanceConfiguration: vi
                            .fn()
                            .mockResolvedValue({ authorizationServers: [] }),
                    },
                },
                {
                    provide: StatusListConfigService,
                    useValue: {
                        getEffectiveConfig: vi
                            .fn()
                            .mockResolvedValue({ enableAggregation: true }),
                    },
                },
                {
                    provide: SessionConfigService,
                    useValue: {
                        getEffectiveTtlSeconds: vi
                            .fn()
                            .mockResolvedValue(86400),
                    },
                },
                {
                    provide: MetricService,
                    useValue: { getCounter },
                },
                { provide: WalletAttestationService, useValue: {} },
                { provide: KeyChainService, useValue: {} },
                { provide: SessionStore, useValue: {} },
                { provide: TxCodeAttempts, useValue: {} },
                { provide: CreateSession, useValue: {} },
                { provide: DPOP_PROOF_REPLAY_REGISTRY, useValue: dpopProofs },
                { provide: EVENT_RECORDER, useValue: events },
                {
                    provide: CREDENTIAL_CONFIGURATION_REPOSITORY,
                    useValue: { listForTenant: vi.fn() },
                },
                {
                    provide: getRepositoryToken(RefreshGrantEntity),
                    useValue: {},
                },
                {
                    provide: ENCRYPTION_KEY_PROVIDER,
                    useValue: { name: "test", getKey: vi.fn() },
                },
                { provide: CREDENTIAL_CLAIMS_PROVIDER, useValue: {} },
                { provide: StatusListService, useValue: statusLists },
                {
                    provide: WEBHOOK_ENDPOINT_OFFER_USE,
                    useValue: { mark: vi.fn() },
                },
            ],
        }).compile();

        // Sealed refresh tokens (`refreshTokenClaims: "token"`) are wired.
        expect(moduleRef.get(ExchangeAccessToken)).toHaveProperty(
            "sealed.sessions",
            moduleRef.get(CreateSession),
        );
        expect(moduleRef.get(HostedSealedRefresh)).toBeInstanceOf(
            HostedSealedRefresh,
        );
        const { txCodeLockouts } = moduleRef.get(ExchangeAccessToken) as any;
        expect(txCodeLockouts).toBeInstanceOf(OtelTxCodeLockoutReporter);
        expect(getCounter).toHaveBeenCalledWith(
            "eudiplo_tx_code_lockouts",
            expect.anything(),
        );
        txCodeLockouts.locked("t");
        expect(lockouts.add).toHaveBeenCalledExactlyOnceWith(1, {
            tenant_id: "t",
        });
        // Both servers check the grant's credentials with the status lists.
        for (const checker of [
            (moduleRef.get(HostedSealedRefresh) as any).statuses,
            (moduleRef.get(ExchangeAccessToken) as any).sealed.statuses,
        ]) {
            await expect(checker.statuses("t", "g")).resolves.toEqual([1]);
            await expect(checker.sessionStatuses("t", "s")).resolves.toEqual([
                2,
            ]);
        }
        expect(statusLists.refreshGrantStatuses).toHaveBeenCalledWith("t", "g");
        expect(statusLists.sessionRefreshStatuses).toHaveBeenCalledWith(
            "t",
            "s",
        );

        // A refresh token names a webhook endpoint only when the recorded
        // sides let the issuance side use it. Both servers ask the same
        // use case.
        const sealedClaims = moduleRef.get(ResolveSealedClaims);
        expect(moduleRef.get(ExchangeAccessToken)).toHaveProperty(
            "sealed.claims",
            sealedClaims,
        );
        expect(moduleRef.get(HostedSealedRefresh)).toHaveProperty(
            "claims",
            sealedClaims,
        );
        const endpoints = moduleRef.get(ISSUANCE_WEBHOOK_ENDPOINTS);
        expect(endpoints).toBeInstanceOf(RecordedIssuanceWebhookEndpoints);
        await expect(
            moduleRef.get(ResolveSealedClaims).markedEndpoint("t", "hook"),
        ).resolves.toBeUndefined();
        expect(endpointSides.claimUnrecorded).toHaveBeenCalledWith(
            "t",
            "hook",
            "issuance",
            { type: "system", display: "Refresh token" },
        );

        expect(moduleRef.get(OID4VCI_SETTINGS)).toEqual({
            publicUrl: "https://issuer.example",
            internalUrl: undefined,
        });
        expect(moduleRef.get(ExchangeAccessToken)).toBeInstanceOf(
            ExchangeAccessToken,
        );
        // A refresh checks for disabled credential configurations.
        expect(moduleRef.get(ExchangeAccessToken)).toHaveProperty(
            "disabledConfigurations",
            expect.any(RepositoryCredentialConfigurationAvailability),
        );
        expect(moduleRef.get(PushAuthorizationRequest)).toBeInstanceOf(
            PushAuthorizationRequest,
        );
        // Both endpoints that verify DPoP proofs track their jti.
        expect(moduleRef.get(ExchangeAccessToken)).toHaveProperty(
            "dpopProofs",
            dpopProofs,
        );
        expect(moduleRef.get(PushAuthorizationRequest)).toHaveProperty(
            "dpopProofs",
            dpopProofs,
        );
        // One lookup answers both which configurations are disabled and
        // which IDs a PAR may not name.
        expect(moduleRef.get(PushAuthorizationRequest)).toHaveProperty(
            "unknownConfigurations",
            moduleRef.get(RepositoryCredentialConfigurationAvailability),
        );
        expect(moduleRef.get(DISABLED_CREDENTIAL_CONFIGURATIONS)).toBe(
            moduleRef.get(RepositoryCredentialConfigurationAvailability),
        );
        expect(moduleRef.get(AuthorizePushedRequest)).toBeInstanceOf(
            AuthorizePushedRequest,
        );
        // The use cases that record evidence get the event register.
        for (const useCase of [
            ExchangeAccessToken,
            AuthorizePushedRequest,
            PushAuthorizationRequest,
        ])
            expect(moduleRef.get(useCase)).toHaveProperty("events", events);
        await expect(
            moduleRef
                .get(BuildBuiltInAuthorizationServerMetadata)
                .execute("t1"),
        ).resolves.toMatchObject({
            issuer: "https://issuer.example/issuers/t1",
            status_list_aggregation_endpoint:
                "https://issuer.example/issuers/t1/status-management/status-list-aggregation",
        });
    });
});
