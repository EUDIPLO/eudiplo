import { type FindOptionsWhere, IsNull, Not, type Repository } from "typeorm";
import type {
    SignedLifetimeSource,
    SigningKeyChain,
} from "../../../../crypto/key/ports/signed-lifetime-source.js";
import type { CredentialConfig } from "../entities/credential.entity.js";

/**
 * The longest `lifeTime` of the tenant's credential configurations that sign
 * with the key chain: those whose `keyChainId` names it and, when it is the
 * tenant's default attestation key chain, those that name none.
 *
 * Configurations without `lifeTime` are not counted: an SD-JWT VC without it
 * has no `exp` that a certificate could cover, and the default validity of
 * an mDOC ends with the signing certificate.
 */
export class TypeOrmCredentialConfigSignedLifetimes
    implements SignedLifetimeSource
{
    constructor(private readonly repository: Repository<CredentialConfig>) {}

    async longestLifetimeSeconds(
        keyChain: SigningKeyChain,
    ): Promise<number | undefined> {
        const { tenantId } = keyChain;
        const lifeTime = Not(IsNull());
        const where: FindOptionsWhere<CredentialConfig>[] = [
            { tenantId, keyChainId: keyChain.id, lifeTime },
        ];
        if (keyChain.isTenantDefault) {
            where.push(
                { tenantId, keyChainId: IsNull(), lifeTime },
                { tenantId, keyChainId: "", lifeTime },
            );
        }
        const configs = await this.repository.find({
            where,
            select: { id: true, lifeTime: true },
        });
        return configs.reduce<number | undefined>(
            (longest, { lifeTime }) =>
                lifeTime && (longest === undefined || lifeTime > longest)
                    ? lifeTime
                    : longest,
            undefined,
        );
    }
}
