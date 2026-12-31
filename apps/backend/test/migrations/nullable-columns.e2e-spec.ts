import { describe, expect } from "vitest";
import { AddAccessKeyChainIdToSession1784900000000 } from "../../src/database/migrations/1784900000000-AddAccessKeyChainIdToSession.js";
import { AddCancelReasonToSession1785100000000 } from "../../src/database/migrations/1785100000000-AddCancelReasonToSession.js";
import { AddStatusUpdatedAtToStatusMapping1785700000000 } from "../../src/database/migrations/1785700000000-AddStatusUpdatedAtToStatusMapping.js";
import { AddAllowedOriginsToPresentationConfig1786000000000 } from "../../src/database/migrations/1786000000000-AddAllowedOriginsToPresentationConfig.js";
import { AddAllowUntrustedIssuersToPresentationConfig1787000000000 } from "../../src/database/migrations/1787000000000-AddAllowUntrustedIssuersToPresentationConfig.js";
import { AddRetiredKeysToKeyChain1787100000000 } from "../../src/database/migrations/1787100000000-AddRetiredKeysToKeyChain.js";
import { AddAllowOveraskingToPresentationConfig1787200000000 } from "../../src/database/migrations/1787200000000-AddAllowOveraskingToPresentationConfig.js";
import { AddEventsToWebhookEndpoint1787400000000 } from "../../src/database/migrations/1787400000000-AddEventsToWebhookEndpoint.js";
import { AddCredentialStatusChanges1787560000000 } from "../../src/database/migrations/1787560000000-AddCredentialStatusChanges.js";
import { AddIssuancePolicy1787800000000 } from "../../src/database/migrations/1787800000000-AddIssuancePolicy.js";
import { AddSubjectBinding1787900000000 } from "../../src/database/migrations/1787900000000-AddSubjectBinding.js";
import { AddDeferredApproval1788000000000 } from "../../src/database/migrations/1788000000000-AddDeferredApproval.js";
import { AddCredentialHeadersToKeyChain1788100000000 } from "../../src/database/migrations/1788100000000-AddCredentialHeadersToKeyChain.js";
import { AddSessionCredentialLifetimes1788200000000 } from "../../src/database/migrations/1788200000000-AddSessionCredentialLifetimes.js";
import { AddCredentialConfigVersions1788300000000 } from "../../src/database/migrations/1788300000000-AddCredentialConfigVersions.js";
import { AddStatusListPublication1788400000000 } from "../../src/database/migrations/1788400000000-AddStatusListPublication.js";
import { AddTenantStatusListPublication1788400000001 } from "../../src/database/migrations/1788400000001-AddTenantStatusListPublication.js";
import { AddSignedMetadataToIssuanceConfig1788500000000 } from "../../src/database/migrations/1788500000000-AddSignedMetadataToIssuanceConfig.js";
import { AddClientSecretRef1788900000000 } from "../../src/database/migrations/1788900000000-AddClientSecretRef.js";
import { AddClaimSources1789100000000 } from "../../src/database/migrations/1789100000000-AddClaimSources.js";
import { AddAuthenticSources1789200000000 } from "../../src/database/migrations/1789200000000-AddAuthenticSources.js";
import { AddOidcSubjectKey1789300000000 } from "../../src/database/migrations/1789300000000-AddOidcSubjectKey.js";
import { AddSessionClaimsExpireAt1789900000000 } from "../../src/database/migrations/1789900000000-AddSessionClaimsExpireAt.js";
import { AddSessionLastIssuanceError1790100000000 } from "../../src/database/migrations/1790100000000-AddSessionLastIssuanceError.js";
import { AddDeferredClaimsValidUntil1790200000000 } from "../../src/database/migrations/1790200000000-AddDeferredClaimsValidUntil.js";
import { AddSessionRequestedConfigurationIds1790300000000 } from "../../src/database/migrations/1790300000000-AddSessionRequestedConfigurationIds.js";
import { AddCredentialTimeGranularity1790600000000 } from "../../src/database/migrations/1790600000000-AddCredentialTimeGranularity.js";
import { AddDropUnrequestedClaimsToPresentationConfig1790700000000 } from "../../src/database/migrations/1790700000000-AddDropUnrequestedClaimsToPresentationConfig.js";
import { AddCredentialAuthorizationServers1790800000000 } from "../../src/database/migrations/1790800000000-AddCredentialAuthorizationServers.js";
import { AddChainedSessionAuthorizationServerId1790900000000 } from "../../src/database/migrations/1790900000000-AddChainedSessionAuthorizationServerId.js";
import {
    describeNullableColumn,
    describeNullableSessionColumn,
} from "./nullable-column.js";
import { useSharedPostgres } from "./postgres.js";

// All PostgreSQL suites of this file share one container (./postgres.ts).
useSharedPostgres();

describe("Migration tests: nullable-columns", () => {
    describeNullableColumn(
        "AddAllowedOriginsToPresentationConfig1786000000000",
        new AddAllowedOriginsToPresentationConfig1786000000000(),
        {
            table: "presentation_config",
            column: "allowedOrigins",
            entities: async () => {
                const [
                    { PresentationConfig },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/verifier/presentations/entities/presentation-config.entity.js"
                    ),
                    import(
                        "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    PresentationConfig,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "presentation_config" ("id", "tenantId", "dcql_query") VALUES ('pid', 't', '{"credentials":[]}')`,
            ],
            row: `"id" = 'pid'`,
        },
    );

    describeNullableColumn(
        "AddAllowUntrustedIssuersToPresentationConfig1787000000000",
        new AddAllowUntrustedIssuersToPresentationConfig1787000000000(),
        {
            table: "presentation_config",
            column: "allowUntrustedIssuers",
            entities: async () => {
                const [
                    { PresentationConfig },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/verifier/presentations/entities/presentation-config.entity.js"
                    ),
                    import(
                        "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    PresentationConfig,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "presentation_config" ("id", "tenantId", "dcql_query") VALUES ('pid', 't', '{"credentials":[]}')`,
            ],
            row: `"id" = 'pid'`,
            defaultValue: { sqlite: 0, postgres: false },
        },
    );

    describeNullableColumn(
        "AddRetiredKeysToKeyChain1787100000000",
        new AddRetiredKeysToKeyChain1787100000000(),
        {
            table: "key_chain",
            column: "retiredKeys",
            entities: async () => {
                const [
                    { KeyChainEntity },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import("../../src/crypto/key/entities/key-chain.entity.js"),
                    import(
                        "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    KeyChainEntity,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "key_chain" ("id", "tenantId", "usageType", "activeJwk", "activeCertificate", "previousJwk", "previousCertificate") VALUES ('k', 't', 'attestation', 'active-ciphertext', 'active-pem', 'previous-ciphertext', 'previous-pem')`,
            ],
            row: `"id" = 'k'`,
        },
    );

    describeNullableColumn(
        "AddSignedMetadataToIssuanceConfig1788500000000",
        new AddSignedMetadataToIssuanceConfig1788500000000(),
        {
            table: "issuance_config",
            column: "signedMetadata",
            entities: async () => {
                const [{ IssuanceConfig }, { TenantEntity }, { ClientEntity }] =
                    await Promise.all([
                        import(
                            "../../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                        ),
                        import(
                            "../../src/auth/tenant/entities/tenant.entity.js"
                        ),
                        import(
                            "../../src/auth/client/entities/client.entity.js"
                        ),
                    ]);
                return [IssuanceConfig, TenantEntity, ClientEntity];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "issuance_config" ("tenantId") VALUES ('t')`,
            ],
            row: `"tenantId" = 't'`,
        },
    );

    describeNullableColumn(
        "AddCredentialHeadersToKeyChain1788100000000",
        new AddCredentialHeadersToKeyChain1788100000000(),
        {
            table: "key_chain",
            column: "credentialHeaders",
            entities: async () => {
                const [
                    { KeyChainEntity },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import("../../src/crypto/key/entities/key-chain.entity.js"),
                    import(
                        "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    KeyChainEntity,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "key_chain" ("id", "tenantId", "usageType", "activeJwk", "activeCertificate", "previousJwk", "previousCertificate") VALUES ('k', 't', 'attestation', 'active-ciphertext', 'active-pem', 'previous-ciphertext', 'previous-pem')`,
            ],
            row: `"id" = 'k'`,
        },
    );

    describeNullableColumn(
        "AddAllowOveraskingToPresentationConfig1787200000000",
        new AddAllowOveraskingToPresentationConfig1787200000000(),
        {
            table: "presentation_config",
            column: "allowOverasking",
            entities: async () => {
                const [
                    { PresentationConfig },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/verifier/presentations/entities/presentation-config.entity.js"
                    ),
                    import(
                        "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    PresentationConfig,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "presentation_config" ("id", "tenantId", "dcql_query") VALUES ('pid', 't', '{"credentials":[]}')`,
            ],
            row: `"id" = 'pid'`,
            defaultValue: { sqlite: 0, postgres: false },
        },
    );

    describeNullableColumn(
        "AddDropUnrequestedClaimsToPresentationConfig1790700000000",
        new AddDropUnrequestedClaimsToPresentationConfig1790700000000(),
        {
            table: "presentation_config",
            column: "dropUnrequestedClaims",
            entities: async () => {
                const [
                    { PresentationConfig },
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/verifier/presentations/entities/presentation-config.entity.js"
                    ),
                    import(
                        "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    PresentationConfig,
                    WebhookEndpointEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "presentation_config" ("id", "tenantId", "dcql_query") VALUES ('pid', 't', '{"credentials":[]}')`,
            ],
            row: `"id" = 'pid'`,
            defaultValue: { sqlite: 0, postgres: false },
        },
    );

    describeNullableColumn(
        "AddEventsToWebhookEndpoint1787400000000",
        new AddEventsToWebhookEndpoint1787400000000(),
        {
            table: "webhook_endpoint_entity",
            column: "events",
            entities: async () => {
                const [
                    { WebhookEndpointEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [WebhookEndpointEntity, TenantEntity, ClientEntity];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "webhook_endpoint_entity" ("id", "tenantId", "name", "url", "auth") VALUES ('orders', 't', 'Orders', 'https://orders.example/hook', '{"type":"none"}')`,
            ],
            row: `"id" = 'orders'`,
        },
    );

    const sessionEntities = async () => {
        const [
            { Session },
            { SessionLogEntry },
            { TenantEntity },
            { ClientEntity },
        ] = await Promise.all([
            import("../../src/session/entities/session.entity.js"),
            import("../../src/session/entities/session-log-entry.entity.js"),
            import("../../src/auth/tenant/entities/tenant.entity.js"),
            import("../../src/auth/client/entities/client.entity.js"),
        ]);
        return [Session, SessionLogEntry, TenantEntity, ClientEntity];
    };
    const sessionSeed = [
        `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
        `INSERT INTO "session" ("id", "tenantId", "notifications") VALUES ('00000000-0000-4000-8000-000000000001', 't', '[]')`,
    ];
    for (const column of [
        "issuancePolicies",
        "completedPresentationConfigIds",
    ]) {
        describeNullableColumn(
            `AddIssuancePolicy1787800000000 (session.${column})`,
            new AddIssuancePolicy1787800000000(),
            {
                table: "session",
                column,
                entities: sessionEntities,
                seed: sessionSeed,
                row: `"id" = '00000000-0000-4000-8000-000000000001'`,
            },
        );
    }

    const credentialConfigEntities = async () =>
        Promise.all([
            import("../../src/auth/tenant/entities/tenant.entity.js").then(
                (m) => m.TenantEntity,
            ),
            import("../../src/auth/client/entities/client.entity.js").then(
                (m) => m.ClientEntity,
            ),
            import("../../src/crypto/key/entities/key-chain.entity.js").then(
                (m) => m.KeyChainEntity,
            ),
            import(
                "../../src/issuer/configuration/attribute-provider/entities/attribute-provider.entity.js"
            ).then((m) => m.AttributeProviderEntity),
            import(
                "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js"
            ).then((m) => m.WebhookEndpointEntity),
            import(
                "../../src/issuer/configuration/credentials/entities/credential.entity.js"
            ).then((m) => m.CredentialConfig),
            import(
                "../../src/issuer/configuration/issuance-policy/entities/issuance-policy.entity.js"
            ).then((m) => m.IssuancePolicyEntity),
            import(
                "../../src/issuer/configuration/issuance-policy/entities/issuance-policy-version.entity.js"
            ).then((m) => m.IssuancePolicyVersionEntity),
            import(
                "../../src/issuer/configuration/credentials/entities/credential-config-version.entity.js"
            ).then((m) => m.CredentialConfigVersionEntity),
        ]);

    describeNullableColumn(
        "AddIssuancePolicy1787800000000 (credential_config.policyId)",
        new AddIssuancePolicy1787800000000(),
        {
            table: "credential_config",
            column: "policyId",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            row: `"id" = 'pid'`,
            // The tables come with the same migration: they match the
            // entities and are removed again.
            afterUp: async (dataSource) => {
                await dataSource.query(
                    `INSERT INTO "issuance_policy_entity" ("id", "tenantId", "oid", "rules", "version") VALUES ('qeaa', 't', '1.2.3', '{}', 1)`,
                );
                await dataSource.query(
                    `INSERT INTO "issuance_policy_version_entity" ("tenantId", "policyId", "version", "oid", "rules") VALUES ('t', 'qeaa', 1, '1.2.3', '{}')`,
                );
                // One row per policy ID and version.
                await expect(
                    dataSource.query(
                        `INSERT INTO "issuance_policy_version_entity" ("tenantId", "policyId", "version", "oid", "rules") VALUES ('t', 'qeaa', 1, '1.2.4', '{}')`,
                    ),
                ).rejects.toThrow();
                const [version] = await dataSource.query(
                    `SELECT "createdAt" FROM "issuance_policy_version_entity"`,
                );
                expect(version.createdAt).toBeTruthy();
            },
        },
    );

    for (const [column, defaultValue] of [
        ["version", { sqlite: 1, postgres: 1 }],
        ["disabled", { sqlite: 0, postgres: false }],
    ] as const) {
        describeNullableColumn(
            `AddCredentialConfigVersions1788300000000 (credential_config.${column})`,
            new AddCredentialConfigVersions1788300000000(),
            {
                table: "credential_config",
                column,
                entities: credentialConfigEntities,
                seed: [
                    `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                    `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
                ],
                row: `"id" = 'pid'`,
                defaultValue,
                // The version table comes with the same migration: one row
                // per configuration ID and version, kept per tenant.
                afterUp: async (dataSource) => {
                    await dataSource.query(
                        `INSERT INTO "credential_config_version_entity" ("tenantId", "credentialConfigId", "version", "content") VALUES ('t', 'pid', 1, '{}')`,
                    );
                    await expect(
                        dataSource.query(
                            `INSERT INTO "credential_config_version_entity" ("tenantId", "credentialConfigId", "version", "content") VALUES ('t', 'pid', 1, '{"lifeTime":1}')`,
                        ),
                    ).rejects.toThrow();
                    const [version] = await dataSource.query(
                        `SELECT "createdAt" FROM "credential_config_version_entity"`,
                    );
                    expect(version.createdAt).toBeTruthy();
                    await dataSource.query(
                        `DELETE FROM "credential_config_version_entity"`,
                    );
                },
            },
        );
    }

    describeNullableSessionColumn(
        "AddSessionClaimsExpireAt1789900000000",
        new AddSessionClaimsExpireAt1789900000000(),
        "claimsExpireAt",
    );

    describeNullableSessionColumn(
        "AddCredentialConfigVersions1788300000000 (session)",
        new AddCredentialConfigVersions1788300000000(),
        "credentialConfigVersions",
    );

    describeNullableColumn(
        "AddSubjectBinding1787900000000 (credential_config)",
        new AddSubjectBinding1787900000000(),
        {
            table: "credential_config",
            column: "subjectBinding",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            row: `"id" = 'pid'`,
        },
    );

    describeNullableColumn(
        "AddCredentialTimeGranularity1790600000000",
        new AddCredentialTimeGranularity1790600000000(),
        {
            table: "credential_config",
            column: "timeGranularity",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            row: `"id" = 'pid'`,
        },
    );

    describeNullableColumn(
        "AddCredentialAuthorizationServers1790800000000",
        new AddCredentialAuthorizationServers1790800000000(),
        {
            table: "credential_config",
            column: "authorizationServers",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            row: `"id" = 'pid'`,
        },
    );

    describeNullableColumn(
        "AddChainedSessionAuthorizationServerId1790900000000",
        new AddChainedSessionAuthorizationServerId1790900000000(),
        {
            table: "chained_as_session",
            column: "authorizationServerId",
            entities: async () => [
                (
                    await import(
                        "../../src/issuer/issuance/oid4vci/authorization/shared/entities/chained-as-session.entity.js"
                    )
                ).ChainedAsSessionEntity,
            ],
            seed: [
                `INSERT INTO "chained_as_session" ("id", "tenantId", "status", "issuerState", "clientId", "redirectUri", "expiresAt") VALUES ('7c9e6679-7425-40de-944b-e07fc1f90ae9', 't', 'token_issued', 's', 'wallet', 'https://wallet.example/cb', '2030-01-01 00:00:00')`,
            ],
            row: `"id" = '7c9e6679-7425-40de-944b-e07fc1f90ae9'`,
        },
    );

    describeNullableSessionColumn(
        "AddSubjectBinding1787900000000 (session)",
        new AddSubjectBinding1787900000000(),
        "subjectBindings",
    );

    const deferredTransactionEntities = async () => {
        const [
            { DeferredTransactionEntity },
            { TenantEntity },
            { ClientEntity },
        ] = await Promise.all([
            import(
                "../../src/issuer/issuance/oid4vci/entities/deferred-transaction.entity.js"
            ),
            import("../../src/auth/tenant/entities/tenant.entity.js"),
            import("../../src/auth/client/entities/client.entity.js"),
        ]);
        return [DeferredTransactionEntity, TenantEntity, ClientEntity];
    };
    const deferredTransactionSeed = [
        `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
        `INSERT INTO "deferred_transaction_entity" ("transactionId", "tenantId", "sessionId", "credentialConfigurationId", "status", "interval", "expiresAt") VALUES ('7c9e6679-7425-40de-944b-e07fc1f90ae7', 't', '7c9e6679-7425-40de-944b-e07fc1f90ae8', 'pid', 'pending', 5, '2030-01-01 00:00:00')`,
    ];

    describeNullableColumn(
        "AddDeferredApproval1788000000000",
        new AddDeferredApproval1788000000000(),
        {
            table: "deferred_transaction_entity",
            column: "revision",
            entities: deferredTransactionEntities,
            seed: deferredTransactionSeed,
            row: `"transactionId" = '7c9e6679-7425-40de-944b-e07fc1f90ae7'`,
            defaultValue: { sqlite: 0, postgres: 0 },
            // An existing transaction needs no approval and holds no dataset.
            afterUp: async (dataSource) => {
                const [row] = await dataSource.query(
                    `SELECT "approvalsRequired", "datasetDigest", "claims", "rejectionReason" FROM "deferred_transaction_entity"`,
                );
                expect(row).toEqual({
                    approvalsRequired: 0,
                    datasetDigest: null,
                    claims: null,
                    rejectionReason: null,
                });
            },
        },
    );

    describeNullableColumn(
        "AddDeferredClaimsValidUntil1790200000000",
        new AddDeferredClaimsValidUntil1790200000000(),
        {
            table: "deferred_transaction_entity",
            column: "claimsValidUntil",
            entities: deferredTransactionEntities,
            seed: deferredTransactionSeed,
            row: `"transactionId" = '7c9e6679-7425-40de-944b-e07fc1f90ae7'`,
        },
    );

    // The same migration also adds the approval rule of a credential
    // configuration and who created an offer.
    describeNullableColumn(
        "AddDeferredApproval1788000000000 (credential_config.approval)",
        new AddDeferredApproval1788000000000(),
        {
            table: "credential_config",
            column: "approval",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            // An existing configuration issues without approval.
            row: `"id" = 'pid'`,
        },
    );

    describeNullableSessionColumn(
        "AddDeferredApproval1788000000000 (session.createdBy)",
        new AddDeferredApproval1788000000000(),
        "createdBy",
    );

    const statusListPublicationEntities = async () => {
        const [{ StatusListEntity }, { TenantEntity }, { ClientEntity }] =
            await Promise.all([
                import(
                    "../../src/issuer/status-list/entities/status-list.entity.js"
                ),
                import("../../src/auth/tenant/entities/tenant.entity.js"),
                import("../../src/auth/client/entities/client.entity.js"),
            ]);
        return [StatusListEntity, TenantEntity, ClientEntity];
    };

    describeNullableColumn(
        "AddStatusListPublication1788400000000 (status_list_entity)",
        new AddStatusListPublication1788400000000(),
        {
            table: "status_list_entity",
            column: "publicationAttempts",
            entities: statusListPublicationEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "status_list_entity" ("id", "tenantId", "elements", "stack", "bits", "version") VALUES ('list-1', 't', '[0]', '[]', 1, 1)`,
            ],
            row: `"id" = 'list-1'`,
            defaultValue: { sqlite: 0, postgres: 0 },
            // An existing list keeps EUDIPLO's URI and has nothing pushed yet.
            afterUp: async (dataSource) => {
                const [row] = await dataSource.query(
                    `SELECT "uri", "cwtUri", "publishedTarget", "publicationRetryAt" FROM "status_list_entity"`,
                );
                expect(row).toEqual({
                    uri: null,
                    cwtUri: null,
                    publishedTarget: null,
                    publicationRetryAt: null,
                });
            },
        },
    );

    describeNullableColumn(
        "AddTenantStatusListPublication1788400000001",
        new AddTenantStatusListPublication1788400000001(),
        {
            table: "tenant_entity",
            column: "statusListPublication",
            entities: statusListPublicationEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
            ],
            row: `"id" = 't'`,
        },
    );

    describeNullableColumn(
        "AddClientSecretRef1788900000000",
        new AddClientSecretRef1788900000000(),
        {
            table: "client_entity",
            column: "secretRef",
            entities: statusListPublicationEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "client_entity" ("clientId", "tenantId", "secret", "roles") VALUES ('app', 't', 'hash', '[]')`,
            ],
            row: `"clientId" = 'app'`,
        },
    );

    describeNullableSessionColumn(
        "AddSessionCredentialLifetimes1788200000000",
        new AddSessionCredentialLifetimes1788200000000(),
        "credentialLifetimes",
    );

    describeNullableSessionColumn(
        "AddSessionLastIssuanceError1790100000000",
        new AddSessionLastIssuanceError1790100000000(),
        "lastIssuanceError",
    );

    describeNullableSessionColumn(
        "AddSessionRequestedConfigurationIds1790300000000",
        new AddSessionRequestedConfigurationIds1790300000000(),
        "requestedConfigurationIds",
    );

    describeNullableColumn(
        "AddCredentialStatusChanges1787560000000",
        new AddCredentialStatusChanges1787560000000(),
        {
            table: "status_mapping",
            column: "reference",
            entities: async () => {
                const [
                    { StatusMapping },
                    { StatusListEntity },
                    { BulkRevocationEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/issuer/status-list/entities/status-mapping.entity.js"
                    ),
                    import(
                        "../../src/issuer/status-list/entities/status-list.entity.js"
                    ),
                    import(
                        "../../src/issuer/status-list/entities/bulk-revocation.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    StatusMapping,
                    StatusListEntity,
                    BulkRevocationEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "status_list_entity" ("id", "tenantId", "elements", "stack", "bits", "version") VALUES ('list-1', 't', '[1]', '[]', 1, 1)`,
                `INSERT INTO "status_mapping" ("tenantId", "sessionId", "statusListId", "list", "index", "credentialConfigurationId") VALUES ('t', 's', 'list-1', 'https://issuer.example/list-1', 0, 'c')`,
            ],
            row: `"sessionId" = 's'`,
            afterUp: async (dataSource) => {
                const mappings = dataSource.getRepository("StatusMapping");
                const issuedAt = new Date("2026-03-01T10:15:30.250Z");
                await mappings.update(
                    { sessionId: "s" },
                    { issuedAt, statusReason: "fraud", keyChainId: "k" },
                );
                expect(
                    await mappings.findOneByOrFail({ sessionId: "s" }),
                ).toMatchObject({
                    issuedAt,
                    statusReason: "fraud",
                    keyChainId: "k",
                    statusComment: null,
                });
                expect(
                    await dataSource
                        .createQueryRunner()
                        .hasTable("bulk_revocation"),
                ).toBe(true);
            },
        },
    );

    describeNullableSessionColumn(
        "AddAccessKeyChainIdToSession1784900000000",
        new AddAccessKeyChainIdToSession1784900000000(),
        "accessKeyChainId",
    );

    describeNullableColumn(
        "AddStatusUpdatedAtToStatusMapping1785700000000",
        new AddStatusUpdatedAtToStatusMapping1785700000000(),
        {
            table: "status_mapping",
            column: "statusUpdatedAt",
            entities: async () => {
                const [
                    { StatusMapping },
                    { StatusListEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/issuer/status-list/entities/status-mapping.entity.js"
                    ),
                    import(
                        "../../src/issuer/status-list/entities/status-list.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    StatusMapping,
                    StatusListEntity,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "status_list_entity" ("id", "tenantId", "elements", "stack", "bits", "version") VALUES ('list-1', 't', '[1]', '[]', 1, 1)`,
                `INSERT INTO "status_mapping" ("tenantId", "sessionId", "statusListId", "list", "index", "credentialConfigurationId") VALUES ('t', 's', 'list-1', 'https://issuer.example/list-1', 0, 'c')`,
            ],
            row: `"sessionId" = 's'`,
            afterUp: async (dataSource) => {
                const mappings = dataSource.getRepository("StatusMapping");
                const changedAt = new Date("2026-03-01T10:15:30.250Z");
                await mappings.update(
                    { sessionId: "s" },
                    { statusUpdatedAt: changedAt },
                );
                expect(
                    (await mappings.findOneByOrFail({ sessionId: "s" }))
                        .statusUpdatedAt,
                ).toEqual(changedAt);
                // Stored as epoch milliseconds, independent of the process
                // time zone.
                const [row] = await dataSource.query(
                    `SELECT "statusUpdatedAt" FROM "status_mapping" WHERE "sessionId" = 's'`,
                );
                expect(row.statusUpdatedAt).not.toBeInstanceOf(Date);
                expect(Number(row.statusUpdatedAt)).toBe(changedAt.getTime());
            },
        },
    );

    describeNullableSessionColumn(
        "AddCancelReasonToSession1785100000000",
        new AddCancelReasonToSession1785100000000(),
        "cancelReason",
    );

    describeNullableColumn(
        "AddClaimSources1789100000000",
        new AddClaimSources1789100000000(),
        {
            table: "credential_config",
            column: "claimSources",
            entities: credentialConfigEntities,
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "credential_config" ("id", "tenantId", "config", "fields") VALUES ('pid', 't', '{"format":"dc+sd-jwt","display":[]}', '[]')`,
            ],
            row: `"id" = 'pid'`,
        },
    );

    const addAuthenticSources = new AddAuthenticSources1789200000000();
    describeNullableColumn(
        "AddAuthenticSources1789200000000",
        addAuthenticSources,
        {
            table: "issuance_config",
            column: "authenticSources",
            entities: async () => {
                const [
                    { IssuanceConfig },
                    { AuthenticSourceAuthorizationEntity },
                    { Session },
                    { SessionLogEntry },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/issuer/configuration/issuance/entities/issuance-config.entity.js"
                    ),
                    import(
                        "../../src/issuer/authentic-sources/entities/authentic-source-authorization.entity.js"
                    ),
                    import("../../src/session/entities/session.entity.js"),
                    import(
                        "../../src/session/entities/session-log-entry.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [
                    IssuanceConfig,
                    AuthenticSourceAuthorizationEntity,
                    Session,
                    SessionLogEntry,
                    TenantEntity,
                    ClientEntity,
                ];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "issuance_config" ("tenantId") VALUES ('t')`,
            ],
            row: `"tenantId" = 't'`,
            // The authorization table comes with the same migration: it
            // matches the entity (drift check), goes with its session and is
            // removed again.
            afterUp: async (dataSource) => {
                const sessionId = "00000000-0000-4000-8000-000000000002";
                if (dataSource.options.type === "better-sqlite3")
                    await dataSource.query("PRAGMA foreign_keys = ON");
                await dataSource.query(
                    `INSERT INTO "session" ("id", "tenantId") VALUES ('${sessionId}', 't')`,
                );
                await dataSource.query(
                    `INSERT INTO "authentic_source_authorization" ("id", "tenantId", "sessionId", "sourceId", "authSession", "stateHash", "browserHash", "status", "request", "expiresAt") VALUES ('00000000-0000-4000-8000-000000000003', 't', '${sessionId}', 'registry', 'a', 's', 'b', 'pending', '{}', '2030-01-01 00:00:00')`,
                );
                const [row] = await dataSource.query(
                    `SELECT "createdAt", "token" FROM "authentic_source_authorization"`,
                );
                expect(row.createdAt).toBeTruthy();
                expect(row.token).toBeNull();
                await dataSource.query(
                    `DELETE FROM "session" WHERE "id" = '${sessionId}'`,
                );
                await expect(
                    dataSource.query(
                        `SELECT "id" FROM "authentic_source_authorization"`,
                    ),
                ).resolves.toEqual([]);

                const queryRunner = dataSource.createQueryRunner();
                await addAuthenticSources.down(queryRunner);
                expect(
                    await queryRunner.getTable(
                        "authentic_source_authorization",
                    ),
                ).toBeUndefined();
                await addAuthenticSources.up(queryRunner);
                await queryRunner.release();
            },
        },
    );
    describeNullableColumn(
        "AddOidcSubjectKey1789300000000",
        new AddOidcSubjectKey1789300000000(),
        {
            table: "oidc_client",
            column: "subjectKey",
            entities: async () => {
                const [
                    { OidcClientEntity },
                    { TenantEntity },
                    { ClientEntity },
                ] = await Promise.all([
                    import(
                        "../../src/verifier/oidc-provider/entities/oidc-client.entity.js"
                    ),
                    import("../../src/auth/tenant/entities/tenant.entity.js"),
                    import("../../src/auth/client/entities/client.entity.js"),
                ]);
                return [OidcClientEntity, TenantEntity, ClientEntity];
            },
            seed: [
                `INSERT INTO "tenant_entity" ("id", "name") VALUES ('t', 't')`,
                `INSERT INTO "oidc_client" ("id", "tenantId", "name", "redirectUris", "profile", "scopes", "secrets", "subject") VALUES ('c', 't', 'c', '[]', 'basic', '[]', '[]', '{"credentialId":"pid","claim":"id"}')`,
            ],
            row: `"id" = 'c'`,
            // The creation time comes with the same migration, empty too.
            afterUp: async (dataSource) => {
                await expect(
                    dataSource.query(
                        `SELECT "subjectKeyCreatedAt" FROM "oidc_client" WHERE "id" = 'c'`,
                    ),
                ).resolves.toEqual([{ subjectKeyCreatedAt: null }]);
            },
        },
    );
});
