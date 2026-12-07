import {
    Injectable,
    Logger,
    type OnApplicationBootstrap,
} from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { KeyChainSignedLifetimes } from "./application/key-chain-signed-lifetimes.js";
import { rotationDue } from "./domain/rotation-due.js";
import { KeyChainEntity, KeyUsage } from "./entities/key-chain.entity.js";
import { KeyChainService } from "./key-chain.service.js";
import { KmsTenantImportGate } from "./kms/kms-tenant-import-gate.js";
import { KeyUsageType } from "./types/key-usage-type.js";

/**
 * Service responsible for automatic key rotation.
 *
 * Key chains with rotationEnabled=true are checked periodically. A key chain
 * is rotated when lastRotatedAt + rotationIntervalDays has passed, or earlier
 * when its active certificate has less validity left than the longest
 * lifetime of what it signs (see {@link rotationDue}): a certificate must
 * outlive everything its key signed. On rotation:
 * 1. New key material is generated
 * 2. A new certificate is generated (signed by root CA if internal chain)
 * 3. The replaced key's public key and certificate are kept in the list of
 *    retired keys until its certificate chain expires
 *
 * The same daily check drops retired keys whose certificate has expired.
 */
@Injectable()
export class KeyRotationService implements OnApplicationBootstrap {
    private readonly logger = new Logger(KeyRotationService.name);

    constructor(
        @InjectRepository(KeyChainEntity)
        private readonly keyChainRepository: Repository<KeyChainEntity>,
        private readonly keyChainService: KeyChainService,
        private readonly signedLifetimes: KeyChainSignedLifetimes,
        private readonly importGate: KmsTenantImportGate,
    ) {}

    /**
     * Run the check once at startup, without holding the startup up: after
     * an upgrade or a longer downtime a key chain may no longer cover the
     * credentials it signs, and those are refused until it is rotated. Only
     * once the tenants' KMS providers are imported, so that a key chain is
     * rotated in its own provider.
     */
    onApplicationBootstrap(): void {
        this.importGate.opened
            .then(() => this.checkForRotation())
            .catch((error: unknown) => {
                this.logger.error(`Rotation check at startup failed: ${error}`);
            });
    }

    /**
     * Cron job that runs daily to check for keys that need rotation.
     */
    @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
    async checkForRotation(): Promise<void> {
        await this.rotateDueKeyChains();
        await this.pruneRetiredKeys();
    }

    private async rotateDueKeyChains(): Promise<void> {
        this.logger.log("Checking for key chains that need rotation...");

        try {
            const keyChains = await this.findKeyChainNeedingRotation();

            if (keyChains.length === 0) {
                this.logger.log("No key chains need rotation.");
                return;
            }

            this.logger.log(
                `Found ${keyChains.length} key chain(s) that need rotation.`,
            );

            for (const keyChain of keyChains) {
                try {
                    await this.keyChainService.rotate(
                        keyChain.tenantId,
                        keyChain.id,
                    );
                    this.logger.log(
                        `Successfully rotated key chain ${keyChain.id} for tenant ${keyChain.tenantId}`,
                    );
                } catch (error) {
                    this.logger.error(
                        `Failed to rotate key chain ${keyChain.id} for tenant ${keyChain.tenantId}: ${error}`,
                    );
                }
            }
        } catch (error) {
            this.logger.error(`Key rotation check failed: ${error}`);
        }
    }

    /**
     * Drop retired keys whose certificate chain has expired from every
     * signing key chain, rotated automatically or by hand, and store the
     * public part of a previous key from before 11.0 in the list.
     */
    private async pruneRetiredKeys(): Promise<void> {
        try {
            const now = new Date();
            const keyChains = await this.keyChainRepository.find({
                where: { usage: KeyUsage.Sign },
            });
            for (const keyChain of keyChains) {
                try {
                    await this.keyChainService.pruneRetiredKeys(keyChain, now);
                } catch (error) {
                    this.logger.error(
                        `Failed to prune the retired keys of key chain ${keyChain.id} for tenant ${keyChain.tenantId}: ${error}`,
                    );
                }
            }
        } catch (error) {
            this.logger.error(`Pruning retired keys failed: ${error}`);
        }
    }

    /**
     * Find all key chains that have rotation enabled and are due for rotation.
     */
    private async findKeyChainNeedingRotation(): Promise<KeyChainEntity[]> {
        const now = new Date();

        // Get all signing key chains with rotation enabled. The tenant's
        // encryption key chain is not rotated, even if earlier versions let
        // the API enable rotation for it.
        const keyChains = await this.keyChainRepository.find({
            where: {
                rotationEnabled: true,
                usage: KeyUsage.Sign,
            },
        });

        const due: KeyChainEntity[] = [];
        for (const keyChain of keyChains) {
            if (await this.isRotationDue(keyChain, now)) due.push(keyChain);
        }
        return due;
    }

    private async isRotationDue(
        keyChain: KeyChainEntity,
        now: Date,
    ): Promise<boolean> {
        let longestSignedLifetimeSeconds: number | undefined;
        try {
            longestSignedLifetimeSeconds =
                await this.longestSignedLifetime(keyChain);
        } catch (error) {
            // The interval still applies when the lifetimes cannot be read.
            this.logger.warn(
                `Could not read the lifetimes signed with key chain ${keyChain.id} of tenant ${keyChain.tenantId}: ${error}`,
            );
        }

        const result = rotationDue({
            now,
            lastRotation: keyChain.lastRotatedAt || keyChain.createdAt,
            intervalDays: keyChain.rotationIntervalDays,
            activeCertificateEnd:
                this.keyChainService.activeCertificateEnd(keyChain),
            newCertificateEnd:
                this.keyChainService.newSigningCertificateNotAfter(
                    keyChain,
                    now,
                ),
            longestSignedLifetimeSeconds,
        });

        if (result.uncoveredTail) {
            this.logger.error(
                `Key chain ${keyChain.id} of tenant ${keyChain.tenantId} signs credentials valid for up to ${longestSignedLifetimeSeconds} seconds, longer than its signing certificate can cover, also after a rotation. Credentials it cannot cover are refused. Raise certValidityDays, or shorten the lifeTime of the credential configurations that use it.`,
            );
        } else if (result.reason === "tail") {
            this.logger.log(
                `Key chain ${keyChain.id} of tenant ${keyChain.tenantId} is rotated before its interval: its certificate has less validity left than the ${longestSignedLifetimeSeconds} seconds the credentials it signs are valid for.`,
            );
        }
        return result.due;
    }

    /**
     * Longest lifetime of what the key chain signs. Credentials that name no
     * key chain sign with the tenant's default attestation key chain.
     */
    private async longestSignedLifetime(
        keyChain: KeyChainEntity,
    ): Promise<number | undefined> {
        let isTenantDefault = false;
        if (keyChain.usageType === KeyUsageType.Attestation) {
            // A failed lookup reaches the caller, which logs it and falls
            // back to the interval.
            const fallback = await this.keyChainService.findByUsageType(
                keyChain.tenantId,
                KeyUsageType.Attestation,
            );
            isTenantDefault = fallback?.id === keyChain.id;
        }
        return this.signedLifetimes.longestLifetimeSeconds({
            tenantId: keyChain.tenantId,
            id: keyChain.id,
            isTenantDefault,
        });
    }

    /**
     * Manually trigger rotation for a specific key chain.
     * @param tenantId - The tenant ID
     * @param keyChainId - The key chain ID to rotate
     */
    async rotateKeyChain(tenantId: string, keyChainId: string): Promise<void> {
        await this.keyChainService.rotate(tenantId, keyChainId);
    }
}
