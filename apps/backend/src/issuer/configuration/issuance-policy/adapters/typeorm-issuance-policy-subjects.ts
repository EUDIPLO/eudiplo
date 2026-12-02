import { IsNull, Not, type Repository } from "typeorm";
import type { CredentialConfig } from "../../credentials/entities/credential.entity.js";
import type { IssuanceConfig } from "../../issuance/entities/issuance-config.entity.js";
import type { PolicyIssuanceSettings } from "../domain/issuance-policy.js";
import type {
    IssuancePolicySubjects,
    PolicySubjectCredentialConfig,
} from "../ports/issuance-policy-subjects.js";

export class TypeOrmIssuancePolicySubjects implements IssuancePolicySubjects {
    constructor(
        private readonly credentialConfigRepo: Repository<CredentialConfig>,
        private readonly issuanceConfigRepo: Repository<IssuanceConfig>,
    ) {}

    async credentialConfigs(
        tenantId: string,
        policyId?: string,
    ): Promise<PolicySubjectCredentialConfig[]> {
        const configs = await this.credentialConfigRepo.find({
            where: { tenantId, policyId: policyId ?? Not(IsNull()) },
            order: { id: "ASC" },
        });
        return configs.map((config) => ({
            id: config.id,
            policyId: config.policyId as string,
            lifeTime: config.lifeTime,
            statusManagement: config.statusManagement,
            attributeProviderId: config.attributeProviderId,
            iaeActions:
                config.iaeActions as PolicySubjectCredentialConfig["iaeActions"],
            config: config.config,
            fields: config.fields,
        }));
    }

    async issuanceConfig(
        tenantId: string,
    ): Promise<PolicyIssuanceSettings | null> {
        const config = await this.issuanceConfigRepo.findOneBy({ tenantId });
        return config ? (config as unknown as PolicyIssuanceSettings) : null;
    }
}
