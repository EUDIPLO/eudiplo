import { Module } from "@nestjs/common";
import { getRepositoryToken, TypeOrmModule } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { CredentialConfig } from "../credentials/entities/credential.entity.js";
import { IssuanceConfig } from "../issuance/entities/issuance-config.entity.js";
import { TypeOrmWalletUnitSourceSettings } from "./adapters/typeorm-wallet-unit-source-settings.js";
import { WALLET_UNIT_SOURCE_SETTINGS } from "./ports/wallet-unit-source-settings.js";
import { WalletUnitSourceService } from "./wallet-unit-source.service.js";

/**
 * Checks `revokeWithWalletUnit` across the credential configurations and the
 * issuance configuration. Reads both directly, so that the modules that own
 * them can depend on this one.
 */
@Module({
    imports: [TypeOrmModule.forFeature([CredentialConfig, IssuanceConfig])],
    providers: [
        WalletUnitSourceService,
        {
            provide: WALLET_UNIT_SOURCE_SETTINGS,
            inject: [
                getRepositoryToken(CredentialConfig),
                getRepositoryToken(IssuanceConfig),
            ],
            useFactory: (
                credentialConfigs: Repository<CredentialConfig>,
                issuanceConfigs: Repository<IssuanceConfig>,
            ) =>
                new TypeOrmWalletUnitSourceSettings(
                    credentialConfigs,
                    issuanceConfigs,
                ),
        },
    ],
    exports: [WalletUnitSourceService],
})
export class WalletUnitSourceModule {}
