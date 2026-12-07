import { Module, type Provider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { getRepositoryToken, TypeOrmModule } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { ConfigImportService } from "../../platform/config-import/config-import.service.js";
import {
    ConfigImportOrchestratorService,
    ImportPhase,
} from "../../platform/config-import/config-import-orchestrator.service.js";
import {
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import {
    SECRET_USAGE,
    type SecretUsage,
} from "../../platform/secrets/tenant-secrets/application/secret-usage.js";
import { TenantSecretModule } from "../../platform/secrets/tenant-secrets/tenant-secret.module.js";
import { AUTH_SETTINGS, type AuthSettings } from "../auth-settings.js";
import { AuthSettingsModule } from "../auth-settings.module.js";
import { IdpManagedClientsProvider } from "./adapters/idp-managed-clients.service.js";
import { InternalClientsProvider } from "./adapters/internal-clients.service.js";
import { KeycloakClientsProvider } from "./adapters/keycloak-clients.service.js";
import { ClientController } from "./client.controller.js";
import { CLIENTS_PROVIDER, ClientsProvider } from "./client.provider.js";
import { ClientAccessService } from "./client-access.service.js";
import { ClientEntity } from "./entities/client.entity.js";

/** The clients adapter of the authentication mode. */
export const clientsProvider: Provider = {
    provide: CLIENTS_PROVIDER,
    inject: [
        AUTH_SETTINGS,
        ConfigService,
        getRepositoryToken(ClientEntity),
        ConfigImportService,
        ConfigImportOrchestratorService,
        SECRET_FIELD_VALUES,
        SECRET_USAGE,
    ],
    useFactory: (
        settings: AuthSettings,
        configService: ConfigService,
        repo: Repository<ClientEntity>,
        configImportService: ConfigImportService,
        configImportOrchestrator: ConfigImportOrchestratorService,
        secretValues: SecretFieldValues,
        secretUsage: SecretUsage,
    ): ClientsProvider => {
        const providers = {
            builtin: () =>
                // Only the built-in authorization server checks logins
                // itself, so only its clients can name a secret.
                new InternalClientsProvider(
                    configService,
                    repo,
                    configImportService,
                    secretValues,
                    secretUsage,
                ),
            keycloak: () =>
                new KeycloakClientsProvider(
                    configService,
                    repo,
                    configImportService,
                ),
            generic: () => new IdpManagedClientsProvider(repo),
        };
        const provider: ClientsProvider = providers[settings.mode]();
        configImportOrchestrator.register(
            "clients",
            ImportPhase.CORE,
            (tenantId) => provider.importForTenant(tenantId),
        );
        return provider;
    },
};

@Module({
    imports: [
        TypeOrmModule.forFeature([ClientEntity]),
        AuthSettingsModule,
        TenantSecretModule,
    ],
    providers: [clientsProvider, ClientAccessService],
    exports: [CLIENTS_PROVIDER, ClientAccessService],
    controllers: [ClientController],
})
export class ClientModule {}
