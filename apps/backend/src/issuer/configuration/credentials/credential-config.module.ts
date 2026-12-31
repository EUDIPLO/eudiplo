import { Module } from "@nestjs/common";
import { getRepositoryToken, TypeOrmModule } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { AuditLogModule } from "../../../audit-log/audit-log.module.js";
import {
    provideKeyChainReferenceSource,
    provideSignedLifetimeSource,
} from "../../../crypto/key/key-chain-reference-source.provider.js";
import { providePresentationConfigReferenceSource } from "../../../verifier/presentations/adapters/presentation-config-reference-source.provider.js";
import { PresentationsModule } from "../../../verifier/presentations/presentations.module.js";
import { StatusListModule } from "../../status-list/status-list.module.js";
import { StatusListService } from "../../status-list/status-list.service.js";
import { provideTrustListReferenceSource } from "../../trust-list/trust-list-reference-source.provider.js";
import { TrustListModule } from "../../trust-list/trustlist.module.js";
import { AttributeProviderModule } from "../attribute-provider/attribute-provider.module.js";
import { provideAttributeProviderReferenceSource } from "../attribute-provider/attribute-provider-reference-source.provider.js";
import { IssuanceConfig } from "../issuance/entities/issuance-config.entity.js";
import { IssuancePolicyModule } from "../issuance-policy/issuance-policy.module.js";
import { WalletUnitSourceModule } from "../wallet-unit-source/wallet-unit-source.module.js";
import { configurationsOf } from "../webhook-endpoint/adapters/configuration-webhook-endpoint-references.js";
import { WebhookEndpointModule } from "../webhook-endpoint/webhook-endpoint.module.js";
import { provideWebhookEndpointConfigurationSource } from "../webhook-endpoint/webhook-endpoint-reference-source.provider.js";
import { StatusListIssuedCredentialRevocation } from "./adapters/status-list-issued-credential-revocation.js";
import { TypeOrmAuthorizationServerIds } from "./adapters/typeorm-authorization-server-ids.js";
import { TypeOrmCredentialConfigAttributeProviderReferences } from "./adapters/typeorm-credential-config-attribute-provider-references.js";
import { TypeOrmCredentialConfigKeyChainReferences } from "./adapters/typeorm-credential-config-key-chain-references.js";
import { TypeOrmCredentialConfigPresentationConfigReferences } from "./adapters/typeorm-credential-config-presentation-config-references.js";
import { TypeOrmCredentialConfigSignedLifetimes } from "./adapters/typeorm-credential-config-signed-lifetimes.js";
import { TypeOrmCredentialConfigTrustListReferences } from "./adapters/typeorm-credential-config-trust-list-references.js";
import { TypeOrmCredentialConfigurationRepository } from "./adapters/typeorm-credential-configuration.repository.js";
import { CredentialConfigService } from "./credential-config/credential-config.service.js";
import { CredentialConfigController } from "./credential-config.controller.js";
import { CredentialConfig } from "./entities/credential.entity.js";
import { CredentialConfigVersionEntity } from "./entities/credential-config-version.entity.js";
import { AUTHORIZATION_SERVER_IDS } from "./ports/authorization-server-ids.js";
import { CREDENTIAL_CONFIGURATION_REPOSITORY } from "./ports/credential-configuration.repository.js";
import { ISSUED_CREDENTIAL_REVOCATION } from "./ports/issued-credential-revocation.js";

/**
 * Owns credential configuration persistence: the management API and the
 * single repository port shared with credential issuance.
 */
@Module({
    imports: [
        TypeOrmModule.forFeature([
            CredentialConfig,
            CredentialConfigVersionEntity,
            // Read only: the IDs a configuration's authorizationServers name.
            IssuanceConfig,
        ]),
        AttributeProviderModule,
        AuditLogModule,
        IssuancePolicyModule,
        PresentationsModule,
        StatusListModule,
        TrustListModule,
        WalletUnitSourceModule,
        WebhookEndpointModule,
    ],
    controllers: [CredentialConfigController],
    providers: [
        CredentialConfigService,
        {
            provide: CREDENTIAL_CONFIGURATION_REPOSITORY,
            inject: [
                getRepositoryToken(CredentialConfig),
                getRepositoryToken(CredentialConfigVersionEntity),
            ],
            useFactory: (
                repository: Repository<CredentialConfig>,
                versions: Repository<CredentialConfigVersionEntity>,
            ) =>
                new TypeOrmCredentialConfigurationRepository(
                    repository,
                    versions,
                ),
        },
        {
            provide: AUTHORIZATION_SERVER_IDS,
            inject: [getRepositoryToken(IssuanceConfig)],
            useFactory: (issuanceConfigs: Repository<IssuanceConfig>) =>
                new TypeOrmAuthorizationServerIds(issuanceConfigs),
        },
        {
            provide: ISSUED_CREDENTIAL_REVOCATION,
            inject: [StatusListService],
            useFactory: (statusLists: StatusListService) =>
                new StatusListIssuedCredentialRevocation(statusLists),
        },
        provideTrustListReferenceSource(
            TypeOrmCredentialConfigTrustListReferences,
            CredentialConfig,
        ),
        provideWebhookEndpointConfigurationSource(
            CredentialConfig,
            configurationsOf("CredentialConfig"),
        ),
        providePresentationConfigReferenceSource(
            TypeOrmCredentialConfigPresentationConfigReferences,
            CredentialConfig,
        ),
        provideKeyChainReferenceSource(
            TypeOrmCredentialConfigKeyChainReferences,
            CredentialConfig,
        ),
        provideSignedLifetimeSource(
            TypeOrmCredentialConfigSignedLifetimes,
            CredentialConfig,
        ),
        provideAttributeProviderReferenceSource(
            TypeOrmCredentialConfigAttributeProviderReferences,
            CredentialConfig,
        ),
    ],
    exports: [CredentialConfigService, CREDENTIAL_CONFIGURATION_REPOSITORY],
})
export class CredentialConfigModule {}
