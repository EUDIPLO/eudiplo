import type { Repository } from "typeorm";
import {
    reliesOnWalletAttestation,
    type WalletAttestationSourceSettings,
} from "../../credentials/domain/wallet-unit-revocation-policy.js";
import type { CredentialConfig } from "../../credentials/entities/credential.entity.js";
import type { IssuanceConfig } from "../../issuance/entities/issuance-config.entity.js";
import type { WalletUnitSourceSettings } from "../ports/wallet-unit-source-settings.js";

export class TypeOrmWalletUnitSourceSettings
    implements WalletUnitSourceSettings
{
    constructor(
        private readonly credentialConfigs: Repository<CredentialConfig>,
        private readonly issuanceConfigs: Repository<IssuanceConfig>,
    ) {}

    issuanceConfig(
        tenantId: string,
    ): Promise<WalletAttestationSourceSettings | null> {
        return this.issuanceConfigs.findOneBy({ tenantId });
    }

    async relyingOnWalletAttestation(tenantId: string): Promise<string[]> {
        const configs = await this.credentialConfigs.find({
            where: { tenantId, revokeWithWalletUnit: true },
            order: { id: "ASC" },
        });
        return configs.filter(reliesOnWalletAttestation).map(({ id }) => id);
    }
}
