import { X509Certificate } from "node:crypto";
import { escapeConfigPlaceholders } from "@eudiplo/config-format/config-values.js";
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    InternalServerErrorException,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import * as x509 from "@peculiar/x509";
import type { Signer } from "@sd-jwt/core";
import type { JWK, JWSHeaderParameters, JWTPayload } from "jose";
import { type FindOptionsSelect, In, Repository } from "typeorm";
import { v4 } from "uuid";
import type { DefaultKeyChains } from "../../auth/tenant/domain/tenant-data.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { parseX509Certificate } from "../../shared/utils/x509-certificate-cache.js";
import { KeyChainReferences } from "./application/key-chain-references.js";
import {
    CertificateBuilderService,
    certificateNotBefore,
} from "./cert/certificate-builder.service.js";
import {
    accessTokenVerificationKeys,
    authorizationServerKeyChainUsageRefusal,
    DEFAULT_AUTHORIZATION_SERVER_KEY_CHAIN_ID,
} from "./domain/authorization-server-keys.js";
import {
    certificateChainValidityEnd,
    signingCertificateNotAfter,
} from "./domain/certificate-validity.js";
import { normalizedCredentialHeaders } from "./domain/credential-headers.js";
import {
    eudiploPublishesCrl,
    keyChainCrlUrl,
} from "./domain/crl-distribution-point.js";
import {
    defaultKeyChainUsageRefusal,
    pickDefaultAccessKeyChain,
} from "./domain/default-access-key-chain.js";
import { KeyChainInUseError } from "./domain/key-chain-reference.js";
import {
    PRIVATE_KEY_EXPORT_DISABLED,
    privateKeyExportAllowed,
} from "./domain/private-key-export.js";
import { toPublicJwk } from "./domain/public-jwk.js";
import { certificateHoldsKey } from "./domain/public-jwk-match.js";
import {
    retiredKeysAfterRetiring,
    retiredKeysNeedUpdate,
    retiredKeysOf,
    retiredKeysWithout,
} from "./domain/retired-keys.js";
import {
    providerAlgRefusal,
    signingAlgForCurve,
    signingAlgForJwk,
} from "./domain/signing-algs.js";
import {
    type SigningCertificateProfile,
    signingCertificateProfile,
} from "./domain/signing-certificate-profile.js";
import { KeyChainCreateDto, KeyChainType } from "./dto/key-chain-create.dto.js";
import { KeyChainExportDto } from "./dto/key-chain-export.dto.js";
import { KeyChainImportDto } from "./dto/key-chain-import.dto.js";
import {
    CertificateInfoDto,
    KeyChainResponseDto,
    PublicKeyInfoDto,
} from "./dto/key-chain-response.dto.js";
import { KeyChainUpdateDto } from "./dto/key-chain-update.dto.js";
import { KmsProvidersResponseDto } from "./dto/kms-providers-response.dto.js";
import { KeyChainEntity, KeyUsage } from "./entities/key-chain.entity.js";
import { KeyChainImportService } from "./key-chain-import.service.js";
import { KeyChainSigningService } from "./key-chain-signing.service.js";
import {
    assertKeyAtProvider,
    externalKeyReference,
    keyHeldInDatabase,
} from "./kms/external-key-reference.js";
import type {
    KmsAdapter,
    KmsKeyRef,
    KmsSigningAlg,
} from "./kms/kms-adapter.js";
import { KmsKeyOwnershipService } from "./kms/kms-key-ownership.service.js";
import { KmsProviderRegistry } from "./kms/kms-provider.registry.js";
import { KeyUsageType } from "./types/key-usage-type.js";

/**
 * JWK members of {@link PublicKeyInfoDto}: identification plus the public
 * key parameters of EC (x, y), OKP (x) and RSA (n, e) keys.
 */
const PUBLIC_JWK_MEMBERS = [
    "kty",
    "alg",
    "kid",
    "crv",
    "x",
    "y",
    "n",
    "e",
] as const;

/**
 * The most IDs {@link KeyChainService.getEntities} binds in one query; for
 * more it reads all key chains of the tenant instead.
 */
const MAX_IDS_PER_QUERY = 500;

/**
 * KeyChainService manages the unified key chain model.
 *
 * Acts as a facade: all key generation, import and signing is delegated
 * to a {@link KmsAdapter} resolved via {@link KmsProviderRegistry}.
 * Certificate construction is delegated to
 * {@link CertificateBuilderService}.
 */

@Injectable()
export class KeyChainService {
    private readonly logger = new Logger(KeyChainService.name);

    constructor(
        @InjectRepository(KeyChainEntity)
        private readonly keyChainRepository: Repository<KeyChainEntity>,
        @InjectRepository(TenantEntity)
        private readonly tenantRepository: Repository<TenantEntity>,
        private readonly configService: ConfigService,
        private readonly kmsRegistry: KmsProviderRegistry,
        private readonly certBuilder: CertificateBuilderService,
        private readonly signingService: KeyChainSigningService,
        private readonly importService: KeyChainImportService,
        private readonly references: KeyChainReferences,
        private readonly kmsKeyOwnership: KmsKeyOwnershipService,
    ) {}

    /** Return registered KMS providers (delegated to the registry). */
    getProviders(tenantId: string): Promise<KmsProvidersResponseDto> {
        return this.kmsRegistry.list(tenantId);
    }

    /** Run a health probe for every registered KMS provider. */
    getProviderHealth(tenantId: string): Promise<
        Array<{
            providerId: string;
            type: string;
            ok: boolean;
            latencyMs?: number;
            error?: string;
        }>
    > {
        return this.kmsRegistry.health(tenantId);
    }

    async create(tenantId: string, dto: KeyChainCreateDto): Promise<string> {
        const id = v4();
        return this.createWithId(tenantId, id, dto);
    }

    /** Replace a key chain with newly generated material while preserving its id. */
    async regenerate(
        tenantId: string,
        id: string,
        dto: KeyChainCreateDto,
    ): Promise<string> {
        const previous = await this.keyChainRepository.findOneBy({
            tenantId,
            id,
        });
        const temporaryId = v4();
        await this.createWithId(tenantId, temporaryId, dto);
        const generated = await this.keyChainRepository.findOneByOrFail({
            tenantId,
            id: temporaryId,
        });
        try {
            await this.keyChainRepository.save({
                ...generated,
                id,
                // The replaced key signed credentials that are still valid:
                // it stays published as a rotation keeps it.
                retiredKeys: previous?.activeCertificate
                    ? retiredKeysAfterRetiring(previous, new Date())
                    : null,
            });
            await this.keyChainRepository.delete({
                tenantId,
                id: temporaryId,
            });
        } catch (error) {
            await this.delete(tenantId, temporaryId);
            throw error;
        }
        if (previous) await this.deleteExternalKeyMaterial(previous);
        this.logger.log(`Regenerated key chain ${id} for tenant ${tenantId}`);
        return id;
    }

    /**
     * With `insertOnly`, an existing key chain with the ID makes the insert
     * fail instead of being overwritten. `keyName` replaces the ID in the
     * names of the generated keys, which external KMS providers use as key
     * names; a key chain ID that is not unique across tenants needs one.
     */
    private async createWithId(
        tenantId: string,
        id: string,
        dto: KeyChainCreateDto,
        options: { insertOnly?: boolean; keyName?: string } = {},
    ): Promise<string> {
        const keyName = options.keyName ?? id;
        const tenant = await this.tenantRepository.findOneByOrFail({
            id: tenantId,
        });
        const publicUrl = this.getPublicUrl();
        const subjectCN = tenant.name;

        const now = new Date();
        const certValidityDays = dto.rotationPolicy?.certValidityDays || 365;
        const notAfter = new Date(
            now.getTime() + certValidityDays * 24 * 60 * 60 * 1000,
        );

        const { adapter, tenantFile } =
            await this.kmsRegistry.resolveWithTenantFile(
                dto.kmsProvider,
                tenantId,
            );
        // Before the provider is asked for a key: it would be the key of
        // another tenant.
        const taken = await this.kmsKeyOwnership.singleKeyProviderTaken(
            tenantId,
            adapter,
            tenantFile,
        );
        if (taken) throw new ConflictException(taken);
        const alg = this.algForNewKeyChain(adapter, dto.alg);

        let keyChain: Partial<KeyChainEntity>;

        if (dto.type === KeyChainType.InternalChain) {
            keyChain = await this.createInternalChain(
                keyName,
                adapter,
                alg,
                subjectCN,
                publicUrl,
                certificateNotBefore(now),
                notAfter,
                signingCertificateProfile(dto.usageType),
                keyChainCrlUrl(publicUrl, tenantId, id),
            );
        } else {
            keyChain = await this.createStandaloneKey(
                keyName,
                adapter,
                alg,
                subjectCN,
                publicUrl,
                certificateNotBefore(now),
                notAfter,
                signingCertificateProfile(dto.usageType),
            );
        }

        const entity = {
            ...keyChain,
            id,
            tenantId,
            usageType: dto.usageType,
            usage: KeyUsage.Sign,
            description: dto.description,
            kmsProvider: adapter.providerId,
            rotationEnabled: dto.rotationPolicy?.enabled ?? false,
            rotationIntervalDays: dto.rotationPolicy?.intervalDays,
            certValidityDays: dto.rotationPolicy?.certValidityDays,
            credentialHeaders:
                normalizedCredentialHeaders(dto.credentialHeaders) ?? null,
        } as KeyChainEntity;
        if (options.insertOnly) {
            try {
                await this.keyChainRepository.insert(entity);
            } catch (error) {
                await this.deleteExternalKeyMaterial(entity);
                throw error;
            }
        } else {
            await this.keyChainRepository.save(entity);
        }
        // Another tenant that asked at the same time saw no key chain of
        // this tenant either. Each then withdraws its own, so that none
        // signs with a key another tenant holds.
        const takenMeanwhile =
            await this.kmsKeyOwnership.singleKeyProviderTaken(
                tenantId,
                adapter,
                tenantFile,
            );
        if (takenMeanwhile) {
            // The row only: the key at the provider is the other tenant's
            // too. `id` is new here, since a tenant that has key chains on
            // the provider keeps every other tenant out.
            await this.keyChainRepository.delete({ tenantId, id });
            throw new ConflictException(takenMeanwhile);
        }

        this.logger.log(
            `Created key chain ${id} for tenant ${tenantId} (type: ${dto.type}, provider: ${adapter.providerId}, alg: ${alg})`,
        );
        return id;
    }

    async createStandalone(options: {
        tenantId: string;
        description?: string;
        usageType: KeyUsageType;
        privateKey: JWK;
    }): Promise<string> {
        const id = v4();
        const { tenantId, privateKey, usageType, description } = options;

        if (!privateKey.kid) {
            privateKey.kid = `${id}-active`;
        }

        await this.keyChainRepository.save({
            id,
            tenantId,
            usageType,
            usage: KeyUsage.Encrypt,
            description: description || "Encryption key",
            kmsProvider: "db",
            activeJwk: privateKey,
            activeCertificate: "",
            rotationEnabled: false,
        } as KeyChainEntity);

        this.logger.log(
            `Created standalone key chain ${id} for tenant ${tenantId}`,
        );
        return id;
    }

    /**
     * The algorithm of a new key chain: the requested one if the provider
     * offers it, else the provider's default.
     */
    private algForNewKeyChain(
        adapter: KmsAdapter,
        requested?: KmsSigningAlg,
    ): KmsSigningAlg {
        const { supportedAlgs, defaultAlg } = adapter.capabilities;
        if (requested === undefined) return defaultAlg;
        const refusal = providerAlgRefusal(
            adapter.providerId,
            supportedAlgs,
            requested,
            "new key chains",
        );
        if (refusal) throw new BadRequestException(refusal);
        return requested;
    }

    private async createInternalChain(
        id: string,
        adapter: KmsAdapter,
        alg: KmsSigningAlg,
        subjectCN: string,
        publicUrl: string,
        notBefore: Date,
        notAfter: Date,
        profile: SigningCertificateProfile,
        crlUrl: string,
    ): Promise<Partial<KeyChainEntity>> {
        const rootMat = await adapter.generateKey({ kid: `${id}-root`, alg });
        const rootNotAfter = new Date(
            notBefore.getTime() + 10 * 365 * 24 * 60 * 60 * 1000,
        );
        const rootCertificate = await this.certBuilder.createSelfSignedCaCert(
            adapter,
            rootMat.ref,
            `${subjectCN} Root CA`,
            publicUrl,
            notBefore,
            rootNotAfter,
        );

        const activeMat = await adapter.generateKey({
            kid: `${id}-active`,
            alg,
        });
        const { chain } = await this.certBuilder.createCaSignedCert({
            caAdapter: adapter,
            caRef: rootMat.ref,
            caCertPem: rootCertificate,
            subjectPublicJwk: activeMat.ref.publicJwk,
            subjectCN,
            publicUrl,
            notBefore,
            // A leaf that outlives its CA fails path validation.
            notAfter: notAfter < rootNotAfter ? notAfter : rootNotAfter,
            profile,
            // EUDIPLO created this CA (its IssuerAlternativeName is
            // PUBLIC_URL), so it publishes the CA's CRL.
            crlUrl,
        });

        return {
            rootJwk: this.storedKeyForEntity(adapter, rootMat.ref),
            rootExternalKeyId: rootMat.ref.externalKeyId,
            rootCertificate,
            activeJwk: this.storedKeyForEntity(adapter, activeMat.ref),
            activeCertificate: chain.join("\n"),
            externalKeyId: activeMat.ref.externalKeyId,
        };
    }

    private async createStandaloneKey(
        id: string,
        adapter: KmsAdapter,
        alg: KmsSigningAlg,
        subjectCN: string,
        publicUrl: string,
        notBefore: Date,
        notAfter: Date,
        profile: SigningCertificateProfile,
    ): Promise<Partial<KeyChainEntity>> {
        const mat = await adapter.generateKey({ kid: `${id}-active`, alg });
        const certificate = await this.certBuilder.createSelfSignedCert({
            adapter,
            ref: mat.ref,
            subjectCN,
            publicUrl,
            notBefore,
            notAfter,
            profile,
        });

        return {
            activeJwk: this.storedKeyForEntity(adapter, mat.ref),
            activeCertificate: certificate,
            externalKeyId: mat.ref.externalKeyId,
        };
    }

    async getAll(
        tenantId: string,
        usageType?: KeyUsageType,
    ): Promise<KeyChainResponseDto[]> {
        const keyChains = await this.keyChainRepository.find({
            // Only signing key chains are user-manageable. Tenant-wide
            // encryption material is system-owned and must not be exposed in
            // the key-management list.
            where: {
                tenantId,
                usage: KeyUsage.Sign,
                ...(usageType ? { usageType } : {}),
            },
        });

        return keyChains.map((kc) => this.toResponseDto(kc));
    }

    async getById(tenantId: string, id: string): Promise<KeyChainResponseDto> {
        // Public key and certificate details only, so this also answers for
        // the tenant's encryption key chain.
        return this.toResponseDto(await this.getEntity(tenantId, id));
    }

    /**
     * The key chain as a configuration file, in the escaped form of such
     * files: every `${` of a stored value reads `$${`.
     */
    async export(tenantId: string, id: string): Promise<KeyChainExportDto> {
        const keyChain = await this.getManageable(tenantId, id);
        const storedKey = keyChain.hasInternalCa()
            ? keyChain.rootJwk!
            : keyChain.activeJwk;
        const databaseHeld = await this.isDatabaseHeld(keyChain);
        // The export is an import body, which needs the private key of a
        // database-held key; without it there is nothing to import.
        if (databaseHeld && !privateKeyExportAllowed(this.configService)) {
            throw new ForbiddenException(PRIVATE_KEY_EXPORT_DISABLED);
        }

        // Nullable columns come back as null; the import schema only accepts
        // an absent field, so leave them out to keep the export importable.
        const exportDto: KeyChainExportDto = {
            id: keyChain.id,
            description: keyChain.description ?? undefined,
            usageType: keyChain.usageType,
            // Without it, an import treats the root key as a CA key only
            // with rotation enabled.
            type: keyChain.hasInternalCa()
                ? KeyChainType.InternalChain
                : KeyChainType.Standalone,
            // Private key material is only exported for database-held keys.
            // For external KMS providers the entity stores the public JWK;
            // strip private components defensively so a key that belongs
            // to a KMS can never leave through this endpoint.
            key: (databaseHeld
                ? storedKey
                : this.getPublicJwk(storedKey)) as KeyChainExportDto["key"],
            kmsProvider: keyChain.kmsProvider,
        };

        const certs: string[] = [];
        if (keyChain.hasInternalCa()) {
            if (keyChain.rootCertificate) {
                certs.push(keyChain.rootCertificate.trim());
            }
        } else if (keyChain.activeCertificate) {
            certs.push(
                ...this.certBuilder.splitPemChain(keyChain.activeCertificate),
            );
        }
        if (certs.length > 0) {
            exportDto.crt = certs;
        }

        if (keyChain.rotationEnabled) {
            exportDto.rotationPolicy = {
                enabled: true,
                intervalDays: keyChain.rotationIntervalDays ?? undefined,
                certValidityDays: keyChain.certValidityDays ?? undefined,
            };
        }

        const credentialHeaders = normalizedCredentialHeaders(
            keyChain.credentialHeaders,
        );
        if (credentialHeaders) exportDto.credentialHeaders = credentialHeaders;

        // The export is a configuration file, and a tenant folder resolves
        // `${VAR}` in it: stored text, the ID included, keeps its `${` only
        // in the escaped form `$${`.
        return escapeConfigPlaceholders(exportDto);
    }

    /**
     * Any key chain of the tenant, including the system-owned encryption key
     * chain. For internal lookups; management operations use
     * {@link getManageable}.
     */
    async getEntity(tenantId: string, id: string): Promise<KeyChainEntity> {
        const keyChain = await this.keyChainRepository.findOne({
            where: { tenantId, id },
        });

        if (!keyChain) {
            throw new NotFoundException(`Key chain ${id} not found`);
        }

        return keyChain;
    }

    /**
     * Whether EUDIPLO publishes the CRL of the key chain's CA: an attestation
     * key chain whose CA key EUDIPLO holds and whose CA certificate names
     * `PUBLIC_URL` as issuing authority (see {@link eudiploPublishesCrl}).
     */
    publishesCrl(keyChain: KeyChainEntity): boolean {
        return (
            keyChain.usageType === KeyUsageType.Attestation &&
            keyChain.hasInternalCa() &&
            eudiploPublishesCrl(keyChain.rootCertificate!, this.getPublicUrl())
        );
    }

    /**
     * A complete, empty CRL of the key chain's internal CA, signed by the CA
     * key (see {@link CertificateBuilderService.createCrl}). Undefined for a
     * key chain whose CRL EUDIPLO does not publish ({@link publishesCrl}).
     * @returns The DER encoding.
     */
    async createCrl(
        keyChain: KeyChainEntity,
        crl: { thisUpdate: Date; nextUpdate: Date; crlNumber: bigint },
    ): Promise<ArrayBuffer | undefined> {
        if (!this.publishesCrl(keyChain)) return undefined;
        const adapter = await this.kmsRegistry.resolveForKeyChain(keyChain);
        return this.certBuilder.createCrl({
            caAdapter: adapter,
            caRef: this.refForStoredKey(
                adapter,
                keyChain.rootJwk!,
                keyChain.rootExternalKeyId ?? undefined,
            ),
            caCertPem: keyChain.rootCertificate!,
            ...crl,
        });
    }

    /**
     * The key chains of the tenant with these IDs, as {@link getEntity} finds
     * them; IDs without a key chain are left out. Always one query, however
     * many IDs a request names: by ID, or for more IDs than one query should
     * bind, all key chains of the tenant, which are few.
     */
    async getEntities(
        tenantId: string,
        ids: Iterable<string>,
    ): Promise<KeyChainEntity[]> {
        const wanted = new Set(ids);
        if (wanted.size === 0) return [];
        if (wanted.size <= MAX_IDS_PER_QUERY) {
            return this.keyChainRepository.find({
                where: { tenantId, id: In([...wanted]) },
            });
        }
        const keyChains = await this.keyChainRepository.find({
            where: { tenantId },
        });
        return keyChains.filter(({ id }) => wanted.has(id));
    }

    /**
     * A key chain that the management API may change or export. Like
     * {@link getAll}, it only finds signing key chains: the tenant's
     * encryption key chain is system-owned and is reported as not found.
     */
    private async getManageable(
        tenantId: string,
        id: string,
    ): Promise<KeyChainEntity> {
        const keyChain = await this.keyChainRepository.findOne({
            where: { tenantId, id, usage: KeyUsage.Sign },
        });

        if (!keyChain) {
            throw new NotFoundException(`Key chain ${id} not found`);
        }

        return keyChain;
    }

    async findByUsageType(
        tenantId: string,
        usageType: KeyUsageType,
        keyId?: string,
        fallbackUsageType?: KeyUsageType,
    ): Promise<KeyChainEntity> {
        const whereClause: Record<string, unknown> = {
            tenantId,
            usageType,
        };

        if (keyId) {
            whereClause.id = keyId;
        }

        let keyChain = await this.findOneByUsageType(whereClause);

        if (!keyChain && fallbackUsageType) {
            const fallbackWhere: Record<string, unknown> = {
                tenantId,
                usageType: fallbackUsageType,
            };
            if (keyId) {
                fallbackWhere.id = keyId;
            }
            keyChain = await this.findOneByUsageType(fallbackWhere);
        }

        if (!keyChain) {
            const types = fallbackUsageType
                ? `'${usageType}' or '${fallbackUsageType}'`
                : `'${usageType}'`;
            throw new NotFoundException(
                `No key chain found with usage type ${types} for tenant ${tenantId}`,
            );
        }

        return keyChain;
    }

    /**
     * Without an id, usage type `access` gives the default access key chain
     * of {@link findDefaultAccessKeyChain}.
     *
     * For usage type `encrypt`, prefers the tenant's encryption key chain
     * over signing key chains created with that usage type. Before imports
     * checked the stored usage, an import with usage type `encrypt` could
     * turn the encryption key chain into a signing key chain. Without an
     * encryption key chain, the lookup stays as before, so such a tenant
     * keeps decrypting with the same key.
     */
    private async findOneByUsageType(
        where: Record<string, unknown>,
    ): Promise<KeyChainEntity | null> {
        if (where.usageType === KeyUsageType.Access && where.id === undefined) {
            return this.findDefaultAccessKeyChain(where.tenantId as string);
        }
        if (where.usageType !== KeyUsageType.Encrypt) {
            return this.keyChainRepository.findOne({ where });
        }
        return (
            (await this.keyChainRepository.findOne({
                where: { ...where, usage: KeyUsage.Encrypt },
            })) ?? this.keyChainRepository.findOne({ where })
        );
    }

    /**
     * The access key chain used where none is named: `access` of the
     * tenant's key chain defaults, else the one chosen by
     * {@link pickDefaultAccessKeyChain}. A named key chain that is gone or
     * has another usage type fails instead of falling back, so all requests
     * keep the certificate the tenant chose.
     */
    private async findDefaultAccessKeyChain(
        tenantId: string,
    ): Promise<KeyChainEntity | null> {
        const configured =
            await this.configuredDefaultAccessKeyChainId(tenantId);
        if (!configured) return this.rankedDefaultAccessKeyChain(tenantId);
        const keyChain = await this.findAccessKeyChain(tenantId, configured);
        if (!keyChain) {
            // Wallets see this error, so only the log names the key chain.
            this.logger.warn(
                `[${tenantId}] The default access key chain ${JSON.stringify(configured)} does not exist or has no usage type "access". Set the default access key chain (PUT /api/key-chain/access/default or key-chain-defaults.json) to an access key chain or remove it.`,
            );
            throw new NotFoundException(
                "The tenant's default access key chain is not available.",
            );
        }
        return keyChain;
    }

    /** The access key chain `id` of the tenant, or null if there is none. */
    private findAccessKeyChain(
        tenantId: string,
        id: string,
        select?: FindOptionsSelect<KeyChainEntity>,
    ): Promise<KeyChainEntity | null> {
        return this.keyChainRepository.findOne({
            where: { tenantId, id, usageType: KeyUsageType.Access },
            ...(select ? { select } : {}),
        });
    }

    private configuredDefaultAccessKeyChainId(
        tenantId: string,
    ): Promise<string | undefined> {
        return this.configuredDefaultKeyChainId(tenantId, "access");
    }

    private async configuredDefaultKeyChainId(
        tenantId: string,
        entry: keyof DefaultKeyChains,
    ): Promise<string | undefined> {
        const tenant = await this.tenantRepository.findOne({
            where: { id: tenantId },
            select: { id: true, defaultKeyChains: true },
        });
        return tenant?.defaultKeyChains?.[entry] ?? undefined;
    }

    /**
     * The tenant's default access key chain setting and the key chain that
     * requests use where no configuration names one; `keyChainId` is absent
     * when the tenant has no access key chain or names one that is gone.
     */
    async getDefaultAccessKeyChain(tenantId: string): Promise<{
        defaultAccessKeyChainId?: string;
        keyChainId?: string;
    }> {
        const configured =
            await this.configuredDefaultAccessKeyChainId(tenantId);
        const keyChain = configured
            ? await this.findAccessKeyChain(tenantId, configured, { id: true })
            : await this.rankedDefaultAccessKeyChain(tenantId);
        return {
            ...(configured ? { defaultAccessKeyChainId: configured } : {}),
            ...(keyChain ? { keyChainId: keyChain.id } : {}),
        };
    }

    /**
     * Refuses an ID for the tenant's default access key chain that names no
     * key chain of the tenant or one with another usage type.
     */
    async assertAccessKeyChain(tenantId: string, id: string): Promise<void> {
        const keyChain = await this.keyChainRepository.findOne({
            where: { tenantId, id },
            select: { id: true, usageType: true },
        });
        if (!keyChain) {
            throw new BadRequestException(
                `Key chain ${JSON.stringify(id)} does not exist in this tenant.`,
            );
        }
        const refusal = defaultKeyChainUsageRefusal(
            KeyUsageType.Access,
            id,
            keyChain.usageType,
        );
        if (refusal) throw new BadRequestException(refusal);
    }

    /**
     * The access key chain chosen by {@link pickDefaultAccessKeyChain}. Only
     * the columns the rule reads are loaded for every candidate, so no key
     * material is decrypted for them.
     */
    private async rankedDefaultAccessKeyChain(
        tenantId: string,
    ): Promise<KeyChainEntity | null> {
        const candidates = await this.keyChainRepository.find({
            where: { tenantId, usageType: KeyUsageType.Access },
            select: {
                id: true,
                createdAt: true,
                activeCertificate: true,
                rootCertificate: true,
            },
        });
        const chosen = pickDefaultAccessKeyChain(candidates);
        if (!chosen) return null;
        return this.keyChainRepository.findOne({
            where: { tenantId, id: chosen.id },
        });
    }

    /**
     * The key chain that signs an authorization server's access tokens:
     * `keyId` when the authorization server names one, else the
     * `authorizationServer` entry of the tenant's key chain defaults, else the
     * tenant's oldest authorization server key chain. A tenant without any gets one
     * with ID {@link DEFAULT_AUTHORIZATION_SERVER_KEY_CHAIN_ID}. Only key chains of
     * usage type `authorizationServer` qualify, so neither the access certificate
     * nor a credential signing key ever signs an access token by accident.
     */
    async resolveAuthorizationServerKeyChain(
        tenantId: string,
        keyId?: string,
    ): Promise<KeyChainEntity> {
        return (
            (await this.findAuthorizationServerKeyChain(tenantId, keyId)) ??
            this.createDefaultAuthorizationServerKeyChain(tenantId)
        );
    }

    /**
     * Public keys of an authorization server's JWKS: those of
     * {@link accessTokenVerificationKeys} for the key chain of
     * {@link resolveAuthorizationServerKeyChain}. Before any token was issued, the
     * tenant may have none; the JWKS is then empty, so the public endpoint
     * never creates key material.
     */
    async getAccessTokenVerificationKeys(
        tenantId: string,
        keyId: string | undefined,
        lifetimeSeconds: number,
    ): Promise<JWK[]> {
        const keyChain = await this.findAuthorizationServerKeyChain(
            tenantId,
            keyId,
        );
        return keyChain
            ? accessTokenVerificationKeys(keyChain, lifetimeSeconds)
            : [];
    }

    /**
     * {@link resolveAuthorizationServerKeyChain} without creating a key chain: null
     * when nothing names one and the tenant has none.
     */
    private async findAuthorizationServerKeyChain(
        tenantId: string,
        keyId?: string,
    ): Promise<KeyChainEntity | null> {
        if (keyId)
            return this.namedAuthorizationServerKeyChain(tenantId, keyId);
        const configured = await this.configuredDefaultKeyChainId(
            tenantId,
            "authorizationServer",
        );
        if (configured) {
            return this.namedAuthorizationServerKeyChain(tenantId, configured);
        }
        return this.oldestAuthorizationServerKeyChain(tenantId);
    }

    /**
     * Why the key chain `id` cannot sign an authorization server's access
     * tokens, or undefined when it is an authorization server key chain of the
     * tenant.
     */
    async authorizationServerKeyChainRefusal(
        tenantId: string,
        id: string,
    ): Promise<string | undefined> {
        const keyChain = await this.keyChainRepository.findOne({
            where: { tenantId, id, usage: KeyUsage.Sign },
            select: { id: true, usageType: true },
        });
        if (!keyChain) {
            return `Key chain ${JSON.stringify(id)} does not exist in this tenant.`;
        }
        return authorizationServerKeyChainUsageRefusal(id, keyChain.usageType);
    }

    private async namedAuthorizationServerKeyChain(
        tenantId: string,
        id: string,
    ): Promise<KeyChainEntity> {
        const keyChain = await this.keyChainRepository.findOne({
            where: { tenantId, id, usage: KeyUsage.Sign },
        });
        if (keyChain?.usageType === KeyUsageType.AuthorizationServer)
            return keyChain;
        // Wallets see this error, so only the log names the key chain.
        this.logger.warn(
            keyChain
                ? `[${tenantId}] Key chain ${JSON.stringify(id)} has usage type ${JSON.stringify(keyChain.usageType)} and cannot sign access tokens. Name a key chain with usage type "authorizationServer" in token.signingKeyId or the authorizationServer entry of key-chain-defaults.json, or remove the entry.`
                : `[${tenantId}] The authorization server key chain ${JSON.stringify(id)} does not exist. Name a key chain with usage type "authorizationServer" in token.signingKeyId or the authorizationServer entry of key-chain-defaults.json, or remove the entry.`,
        );
        throw authorizationServerKeyChainUnavailable();
    }

    /**
     * The tenant's first authorization server key chain; the ID breaks ties, as
     * SQLite stores the creation time in seconds.
     */
    private oldestAuthorizationServerKeyChain(
        tenantId: string,
    ): Promise<KeyChainEntity | null> {
        return this.keyChainRepository.findOne({
            where: {
                tenantId,
                usage: KeyUsage.Sign,
                usageType: KeyUsageType.AuthorizationServer,
            },
            order: { createdAt: "ASC", id: "ASC" },
        });
    }

    /**
     * Creates the tenant's authorization server key chain with the fixed ID. When a
     * concurrent request created it first, the insert fails and that one is
     * used.
     */
    private async createDefaultAuthorizationServerKeyChain(
        tenantId: string,
    ): Promise<KeyChainEntity> {
        const id = DEFAULT_AUTHORIZATION_SERVER_KEY_CHAIN_ID;
        // A key chain of another usage type that holds the ID fails before
        // any key is generated, so requests cannot create KMS keys in a loop.
        const blocking = await this.keyChainRepository.findOne({
            where: { tenantId, id },
            select: { id: true, usageType: true },
        });
        // A concurrent request created it since the lookup.
        if (blocking?.usageType === KeyUsageType.AuthorizationServer) {
            return this.keyChainRepository.findOneOrFail({
                where: { tenantId, id },
            });
        }
        if (!blocking) {
            try {
                await this.createWithId(
                    tenantId,
                    id,
                    {
                        type: KeyChainType.Standalone,
                        usageType: KeyUsageType.AuthorizationServer,
                        description:
                            "Authorization server key (created by EUDIPLO)",
                    },
                    // Every tenant has this ID, so the KMS key name must not
                    // derive from it.
                    { insertOnly: true, keyName: v4() },
                );
                this.logger.log(
                    `[${tenantId}] Created authorization server key chain ${id}`,
                );
            } catch (error) {
                // A concurrent request may have created it first.
                const existing =
                    await this.oldestAuthorizationServerKeyChain(tenantId);
                if (existing) return existing;
                this.logger.error(
                    `[${tenantId}] Could not create the authorization server key chain ${JSON.stringify(id)}: ${error instanceof Error ? error.message : String(error)}`,
                );
                throw authorizationServerKeyChainUnavailable();
            }
            return this.keyChainRepository.findOneOrFail({
                where: { tenantId, id },
            });
        }
        this.logger.error(
            `[${tenantId}] Key chain ${JSON.stringify(id)} has usage type ${JSON.stringify(blocking.usageType)}, so EUDIPLO cannot create its authorization server key chain with this ID. Create a key chain with usage type "authorizationServer".`,
        );
        throw authorizationServerKeyChainUnavailable();
    }

    async update(
        tenantId: string,
        id: string,
        dto: KeyChainUpdateDto,
    ): Promise<void> {
        const keyChain = await this.getManageable(tenantId, id);

        // Without an interval the rotation job never rotates the key chain.
        if (
            dto.rotationPolicy?.enabled &&
            !(dto.rotationPolicy.intervalDays ?? keyChain.rotationIntervalDays)
        ) {
            throw new BadRequestException(
                "rotationPolicy.intervalDays is required when rotation is enabled and the key chain has no rotation interval.",
            );
        }

        const updates: Partial<KeyChainEntity> = {};

        if (dto.description !== undefined) {
            updates.description = dto.description;
        }

        if (dto.rotationPolicy) {
            if (dto.rotationPolicy.enabled !== undefined) {
                updates.rotationEnabled = dto.rotationPolicy.enabled;
            }
            if (dto.rotationPolicy.intervalDays !== undefined) {
                updates.rotationIntervalDays = dto.rotationPolicy.intervalDays;
            }
            if (dto.rotationPolicy.certValidityDays !== undefined) {
                updates.certValidityDays = dto.rotationPolicy.certValidityDays;
            }
        }

        if (dto.credentialHeaders !== undefined) {
            const credentialHeaders = normalizedCredentialHeaders(
                dto.credentialHeaders,
            );
            if (
                credentialHeaders &&
                keyChain.usageType !== KeyUsageType.Attestation
            ) {
                throw new BadRequestException(
                    "credentialHeaders is only allowed for usage type attestation.",
                );
            }
            updates.credentialHeaders = credentialHeaders ?? null;
        }

        if (dto.activeCertificate !== undefined) {
            updates.activeCertificate = this.checkedActiveCertificate(
                keyChain,
                dto.activeCertificate,
            );
        }

        await this.keyChainRepository.update({ tenantId, id }, updates);
        this.logger.log(`Updated key chain ${id}`);
    }

    /**
     * The certificate chain for the active key, leaf first, as stored, with
     * only its certificate blocks. Every entry must be a PEM certificate and the leaf must hold the public key of
     * the active key, which signs with it: a certificate issued for another
     * key, for example for a CSR of an earlier key, is refused with a 400.
     * Each further certificate must have issued the one before it, as wallets
     * validate `x5c` in that order (RFC 7515, section 4.1.6).
     */
    private checkedActiveCertificate(
        keyChain: KeyChainEntity,
        pemChain: string,
    ): string {
        // Only the certificate blocks are kept: text before them, such as
        // openssl bag attributes or a pasted private key, is not stored.
        const certificates = this.certBuilder
            .splitPemChain(pemChain)
            .map((pem) =>
                pem.slice(pem.indexOf("-----BEGIN CERTIFICATE-----")),
            );
        if (certificates.length === 0) {
            throw new BadRequestException(
                "activeCertificate must contain at least one PEM certificate (-----BEGIN CERTIFICATE-----).",
            );
        }
        const parsed = certificates.map((pem, index) => {
            try {
                return new X509Certificate(pem);
            } catch (error) {
                throw new BadRequestException(
                    `activeCertificate: certificate ${index + 1} is not a valid certificate: ${String(error)}`,
                );
            }
        });
        if (
            !certificateHoldsKey(
                parsed[0],
                this.getPublicJwk(keyChain.activeJwk),
            )
        ) {
            throw new BadRequestException(
                "activeCertificate: the first certificate is not issued for the active key of this key chain. Put the certificate for this key first, followed by any issuing certificates.",
            );
        }
        for (let index = 0; index + 1 < parsed.length; index++) {
            const issuer = parsed[index + 1];
            if (
                !parsed[index].checkIssued(issuer) ||
                !parsed[index].verify(issuer.publicKey)
            ) {
                throw new BadRequestException(
                    `activeCertificate: certificate ${index + 2} did not issue certificate ${index + 1}. Put the certificate for this key first, each certificate followed by the one that issued it.`,
                );
            }
        }
        return certificates.join("\n");
    }

    /**
     * Delete a key chain, whether configurations name it or not. Configuration
     * imports use it after their plan checked the references.
     */
    async delete(tenantId: string, id: string): Promise<void> {
        const keyChain = await this.getManageable(tenantId, id);
        await this.deleteManageable(keyChain);
    }

    /**
     * Delete a key chain that no issuance, credential or presentation
     * configuration, status list or trust list of its tenant names. A
     * configuration that names no key chain and uses the tenant's default one
     * does not count.
     * @throws NotFoundException when the tenant has no such key chain
     * @throws KeyChainInUseError naming the configurations that use it
     */
    async deleteUnreferenced(tenantId: string, id: string): Promise<void> {
        const keyChain = await this.getManageable(tenantId, id);
        // Not atomic: a configuration saved between this lookup and the
        // delete can still name the key chain. Accepted for administrative
        // CRUD; that configuration then fails as it did before this check.
        const references = await this.references.find({ tenantId, id });
        if (references.length > 0) {
            throw new KeyChainInUseError(id, references);
        }
        await this.deleteManageable(keyChain);
    }

    private async deleteManageable(keyChain: KeyChainEntity): Promise<void> {
        const { tenantId, id } = keyChain;
        await this.deleteExternalKeyMaterial(keyChain);

        await this.keyChainRepository.delete({ tenantId, id });
        this.logger.log(`Deleted key chain ${id}`);
    }

    private async deleteExternalKeyMaterial(
        keyChain: KeyChainEntity,
    ): Promise<void> {
        // Best-effort: ask the adapter to clean up external key material.
        try {
            const adapter = await this.kmsRegistry.resolveForKeyChain(keyChain);
            // A key held in the database is no key of the provider.
            if (
                adapter.type !== "db" &&
                keyHeldInDatabase(keyChain.activeJwk, keyChain.externalKeyId)
            ) {
                return;
            }
            if (adapter.capabilities.canDelete) {
                await adapter.deleteKey(this.refFromEntity(adapter, keyChain));
            }
        } catch (err) {
            this.logger.warn(
                `Failed to delete external key material for key chain ${keyChain.id}: ${String(err)}`,
            );
        }
    }

    // ─────────────────────── config import ───────────────────────

    async importKeyChain(
        tenantId: string,
        dto: KeyChainImportDto,
        options: { fromRequest?: boolean } = {},
    ): Promise<string> {
        return this.importService.importKeyChain(tenantId, dto, options);
    }

    /**
     * @param options.withdrawReplacedKey The replaced key is not kept as
     * previous or retired key: it is no longer published from now on. For a
     * key that may have leaked.
     */
    async rotate(
        tenantId: string,
        id: string,
        options: { withdrawReplacedKey?: boolean } = {},
    ): Promise<void> {
        const keyChain = await this.getManageable(tenantId, id);
        const publicUrl = this.getPublicUrl();
        const profile = signingCertificateProfile(keyChain.usageType);
        const tenant = await this.tenantRepository.findOneByOrFail({
            id: tenantId,
        });
        const subjectCN = tenant.name;

        const now = new Date();
        const notAfter = this.newSigningCertificateNotAfter(keyChain, now);

        // The previous certificate stays valid for what its key signed until
        // the certificate chain expires; that is when the previous key is no
        // longer needed for validation.
        const previousKeyExpiry =
            this.activeCertificateEnd(keyChain) ??
            new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

        const previousJwk = keyChain.activeJwk;
        const previousCertificate = keyChain.activeCertificate;

        const adapter = await this.kmsRegistry.resolveForKeyChain(keyChain);
        // Before a key is created: a key chain the provider has no key of is
        // refused and leaves none there. Also a standalone one, which would
        // sign with the new key only: its private key from the database
        // would stay as the previous key of a key chain on a provider whose
        // stored keys are public. The root key already lives in the
        // adapter's backing store; it is referenced without re-importing
        // (which would create a duplicate key in external KMS backends).
        assertKeyAtProvider(
            adapter,
            keyChain.activeJwk,
            keyChain.externalKeyId,
        );
        const caRef = keyChain.hasInternalCa()
            ? this.refForStoredKey(
                  adapter,
                  keyChain.rootJwk!,
                  keyChain.rootExternalKeyId ?? undefined,
              )
            : undefined;
        // Keep the curve: certificates, metadata and wallets expect it.
        const newMat = await adapter.generateKey({
            // Random, so key chains with the same ID in other tenants never
            // share an external key name.
            kid: `${id}-${v4()}`,
            alg: signingAlgForJwk(keyChain.activeJwk),
        });

        let newCertificate: string;
        if (caRef) {
            const { chain } = await this.certBuilder.createCaSignedCert({
                caAdapter: adapter,
                caRef,
                caCertPem: keyChain.rootCertificate!,
                subjectPublicJwk: newMat.ref.publicJwk,
                subjectCN,
                publicUrl,
                notBefore: certificateNotBefore(now),
                notAfter,
                profile,
                crlUrl: eudiploPublishesCrl(
                    keyChain.rootCertificate!,
                    publicUrl,
                )
                    ? keyChainCrlUrl(publicUrl, tenantId, id)
                    : undefined,
            });
            newCertificate = chain.join("\n");
        } else {
            newCertificate = await this.certBuilder.createSelfSignedCert({
                adapter,
                ref: newMat.ref,
                subjectCN,
                publicUrl,
                notBefore: certificateNotBefore(now),
                notAfter,
                profile,
            });
        }

        await this.keyChainRepository.update({ tenantId, id }, {
            activeJwk: this.storedKeyForEntity(adapter, newMat.ref),
            activeCertificate: newCertificate,
            externalKeyId: newMat.ref.externalKeyId,
            ...(options.withdrawReplacedKey
                ? {
                      // The replaced key is withdrawn: neither kept as
                      // previous key nor published any longer. Keys
                      // retired earlier stay as they are.
                      previousJwk: null,
                      previousCertificate: null,
                      previousKeyExpiry: null,
                      retiredKeys: retiredKeysOf(keyChain, now),
                  }
                : {
                      previousJwk,
                      previousCertificate,
                      previousKeyExpiry,
                      // Every replaced key stays published until its
                      // certificate chain expires, also after further
                      // rotations.
                      retiredKeys: retiredKeysAfterRetiring(keyChain, now),
                  }),
            lastRotatedAt: now,
        } as never);

        this.logger.log(
            options.withdrawReplacedKey
                ? `Rotated key chain ${id} and withdrew the replaced key ${previousJwk.kid}`
                : `Rotated key chain ${id}`,
        );
    }

    /**
     * Stop publishing a retired key before its certificate chain expires,
     * for a key that must no longer be trusted. Removes it from the retired
     * keys and, when it is the previous key, from that slot too.
     * @throws NotFoundException when no unexpired retired key has that `kid`
     */
    async withdrawRetiredKey(
        tenantId: string,
        id: string,
        kid: string,
    ): Promise<void> {
        const keyChain = await this.getManageable(tenantId, id);
        const retiredKeys = retiredKeysWithout(keyChain, kid);
        if (!retiredKeys) {
            throw new NotFoundException(
                `Key chain ${id} has no retired key ${kid}`,
            );
        }
        await this.keyChainRepository.update({ tenantId, id }, {
            retiredKeys,
            // Otherwise the previous key would be folded back in.
            ...(keyChain.previousJwk?.kid === kid
                ? {
                      previousJwk: null,
                      previousCertificate: null,
                      previousKeyExpiry: null,
                  }
                : {}),
        } as never);
        this.logger.log(`Withdrew retired key ${kid} of key chain ${id}`);
    }

    /**
     * End of the active certificate chain's validity: the earliest
     * `notAfter` of the active chain and the root CA certificate. Undefined
     * for a key chain without a parseable certificate.
     */
    activeCertificateEnd(keyChain: KeyChainEntity): Date | undefined {
        if (!keyChain.activeCertificate) return undefined;
        try {
            return certificateChainValidityEnd([
                ...this.certBuilder.splitPemChain(keyChain.activeCertificate),
                keyChain.rootCertificate,
            ]);
        } catch {
            return undefined;
        }
    }

    /**
     * `notAfter` of the signing certificate a rotation at `now` creates:
     * `certValidityDays` (default 365), but no later than the root CA
     * certificate of an internal or external CA chain.
     */
    newSigningCertificateNotAfter(keyChain: KeyChainEntity, now: Date): Date {
        return signingCertificateNotAfter(
            now,
            keyChain.certValidityDays || 365,
            keyChain.hasInternalCa() ? keyChain.rootCertificate : undefined,
        );
    }

    /**
     * Drop the retired keys whose certificate chain has expired, and store
     * the public part of a previous key from before 11.0 in the list.
     * @returns true when the stored list changed
     */
    async pruneRetiredKeys(
        keyChain: KeyChainEntity,
        now: Date = new Date(),
    ): Promise<boolean> {
        if (!retiredKeysNeedUpdate(keyChain, now)) return false;
        // Read again right before writing: the caller's copy may be from
        // before a withdrawal or a rotation, and writing its list back
        // would publish a withdrawn key again.
        const current = await this.keyChainRepository.findOneBy({
            tenantId: keyChain.tenantId,
            id: keyChain.id,
        });
        if (!current || !retiredKeysNeedUpdate(current, now)) return false;
        await this.keyChainRepository.update(
            { tenantId: current.tenantId, id: current.id },
            { retiredKeys: retiredKeysOf(current, now) },
        );
        return true;
    }

    async getActiveKey(tenantId: string, id: string): Promise<JWK> {
        const keyChain = await this.getEntity(tenantId, id);
        return keyChain.activeJwk;
    }

    async getPublicKeys(tenantId: string, id: string): Promise<JWK[]> {
        const keyChain = await this.getEntity(tenantId, id);
        return keyChain.getPublicKeys();
    }

    /**
     * Public keys (active and retired) of every signing key chain with one
     * of the usage types, for publishing in metadata: only public members, a
     * `kid` that appears twice listed once, keys without `kid` left out.
     */
    async getPublicKeysByUsageTypes(
        tenantId: string,
        usageTypes: KeyUsageType[],
    ): Promise<JWK[]> {
        // An empty OR list would drop the tenant filter.
        if (usageTypes.length === 0) return [];
        const keyChains = await this.keyChainRepository.find({
            where: usageTypes.map((usageType) => ({
                tenantId,
                usage: KeyUsage.Sign,
                usageType,
            })),
            order: { createdAt: "ASC" },
        });
        const keys = new Map<string, JWK>();
        for (const keyChain of keyChains) {
            for (const key of keyChain.getPublicKeys().map(toPublicJwk)) {
                if (key.kid && !keys.has(key.kid)) keys.set(key.kid, key);
            }
        }
        return [...keys.values()];
    }

    async getActiveCertificate(tenantId: string, id: string): Promise<string> {
        const keyChain = await this.getEntity(tenantId, id);
        return keyChain.activeCertificate;
    }

    // ─────────────────────────────────────────────────────────
    // SIGNING OPERATIONS — delegated to KeyChainSigningService
    // ─────────────────────────────────────────────────────────

    async signer(tenantId: string, keyId?: string): Promise<Signer> {
        return this.signingService.signer(tenantId, keyId);
    }

    async signJWT(
        payload: JWTPayload,
        header: JWSHeaderParameters,
        tenantId: string,
        keyId?: string,
    ): Promise<string> {
        return this.signingService.signJWT(payload, header, tenantId, keyId);
    }

    async signBytes(
        data: Uint8Array,
        tenantId: string,
        keyId?: string,
    ): Promise<Uint8Array> {
        return this.signingService.signBytes(data, tenantId, keyId);
    }

    async createCertificateSigningRequest(
        tenantId: string,
        keyId: string,
        subject?: x509.Name,
    ): Promise<string> {
        return this.signingService.createCertificateSigningRequest(
            tenantId,
            keyId,
            subject,
        );
    }

    getPublicKey(type: "jwk", tenantId: string, keyId?: string): Promise<JWK>;
    getPublicKey(
        type: "pem",
        tenantId: string,
        keyId?: string,
    ): Promise<string>;
    getPublicKey(
        type: "pem" | "jwk",
        tenantId: string,
        keyId?: string,
    ): Promise<JWK | string> {
        if (type === "jwk") {
            return this.signingService.getPublicKey("jwk", tenantId, keyId);
        }
        return this.signingService.getPublicKey("pem", tenantId, keyId);
    }

    /** Signing algorithm of a key chain (ES256, ES384 or ES512). */
    async getSigningAlg(
        tenantId: string,
        keyId?: string,
    ): Promise<KmsSigningAlg> {
        return this.signingService.getSigningAlg(tenantId, keyId);
    }

    // ─────────────────────────────────────────────────────────
    // HELPER METHODS
    // ─────────────────────────────────────────────────────────

    private getPublicUrl(): string {
        return this.configService.getOrThrow<string>("PUBLIC_URL");
    }

    /**
     * What gets persisted into the entity's `activeJwk` / `rootJwk` JWK
     * column. For the `db` provider we keep the full private JWK (so
     * signing can re-import it). For external providers we keep only
     * the public JWK — the private key lives in the KMS backend.
     */
    private storedKeyForEntity(adapter: KmsAdapter, ref: KmsKeyRef): JWK {
        if (adapter.type === "db" && ref.privateJwk) {
            return ref.privateJwk;
        }
        return ref.publicJwk;
    }

    /**
     * Reconstruct a {@link KmsKeyRef} from a persisted entity so the
     * adapter can sign / delete.
     */
    private refFromEntity(
        adapter: KmsAdapter,
        keyChain: KeyChainEntity,
    ): KmsKeyRef {
        return this.refForStoredKey(
            adapter,
            keyChain.activeJwk,
            keyChain.externalKeyId ?? undefined,
        );
    }

    /**
     * Build a {@link KmsKeyRef} for any stored JWK (active or root).
     *
     * - `db` provider: the stored JWK is the private JWK; derive the
     *   public JWK from it.
     * - external providers: the stored JWK is the public JWK; the
     *   private key lives in the backend, identified by
     *   `externalKeyId` (see {@link externalKeyReference} for rows without
     *   one). A key held in the database is refused there.
     */
    private refForStoredKey(
        adapter: KmsAdapter,
        storedJwk: JWK,
        externalKeyId?: string,
    ): KmsKeyRef {
        // Lenient on purpose: the encryption key chain (alg ECDH-ES) also
        // reaches here when its key material is deleted.
        const alg =
            signingAlgForCurve(storedJwk.crv) ??
            adapter.capabilities.defaultAlg;
        if (adapter.type === "db") {
            const publicJwk = this.getPublicJwk(storedJwk);
            return { privateJwk: storedJwk, publicJwk, alg };
        }
        return {
            externalKeyId: externalKeyReference(
                adapter,
                storedJwk,
                externalKeyId,
            ),
            publicJwk: storedJwk,
            alg,
        };
    }

    /**
     * True when the private key of the key chain is held in the database
     * (`db` provider). Keys of external KMS providers are referenced by an
     * external key id and their private material never leaves the KMS.
     */
    private async isDatabaseHeld(keyChain: KeyChainEntity): Promise<boolean> {
        if (keyChain.externalKeyId || keyChain.rootExternalKeyId) {
            return false;
        }
        try {
            return (
                (await this.kmsRegistry.resolveForKeyChain(keyChain)).type ===
                "db"
            );
        } catch {
            return false;
        }
    }

    private getPublicJwk(jwk: JWK): JWK {
        const { d, p, q, dp, dq, qi, k, ...publicJwk } = jwk as Record<
            string,
            unknown
        >;
        return publicJwk as JWK;
    }

    private toResponseDto(keyChain: KeyChainEntity): KeyChainResponseDto {
        const type = keyChain.hasInternalCa()
            ? KeyChainType.InternalChain
            : KeyChainType.Standalone;

        const response: KeyChainResponseDto = {
            id: keyChain.id,
            usageType: keyChain.usageType,
            type,
            description: keyChain.description,
            kmsProvider: keyChain.kmsProvider,
            alg:
                keyChain.usage === KeyUsage.Sign
                    ? signingAlgForCurve(keyChain.activeJwk.crv)
                    : undefined,
            activePublicKey: this.toPublicKeyInfo(keyChain.activeJwk),
            rotationPolicy: {
                enabled: keyChain.rotationEnabled,
                intervalDays: keyChain.rotationIntervalDays,
                certValidityDays: keyChain.certValidityDays,
                nextRotationAt: this.calculateNextRotation(keyChain),
            },
            credentialHeaders: normalizedCredentialHeaders(
                keyChain.credentialHeaders,
            ),
            createdAt: keyChain.createdAt,
            updatedAt: keyChain.updatedAt,
        };

        if (keyChain.activeCertificate) {
            response.activeCertificate = this.toCertificateInfo(
                keyChain.activeCertificate,
            );
        }

        if (keyChain.rootCertificate) {
            response.rootCertificate = this.toCertificateInfo(
                keyChain.rootCertificate,
            );
        }

        if (keyChain.previousJwk) {
            response.previousPublicKey = this.toPublicKeyInfo(
                keyChain.previousJwk,
            );
            response.previousCertificate = this.toCertificateInfo(
                keyChain.previousCertificate!,
            );
            response.previousKeyExpiry = keyChain.previousKeyExpiry;
        }

        const retiredKeys = retiredKeysOf(keyChain);
        // A previous key from before 11.0 was stored with rotation plus 30
        // days; what decides how long it stays published is its entry in
        // the retired keys.
        const previousEntry = retiredKeys.find(
            (key) =>
                key.publicJwk.kid !== undefined &&
                key.publicJwk.kid === keyChain.previousJwk?.kid,
        );
        if (previousEntry) {
            response.previousKeyExpiry = new Date(previousEntry.expiresAt);
        }
        if (retiredKeys.length > 0) {
            response.retiredKeys = retiredKeys.map((key) => ({
                kid: key.publicJwk.kid,
                publicKey: this.toPublicKeyInfo(key.publicJwk),
                retiredAt: new Date(key.retiredAt),
                expiresAt: new Date(key.expiresAt),
            }));
        }

        return response;
    }

    /**
     * The public key as a usable JWK. Unlike {@link getPublicJwk}, which keeps
     * every member except the private ones so exports round-trip, this copies
     * only the members {@link PublicKeyInfoDto} documents, so private members
     * (`d`, RSA primes, `k`) can never reach a response.
     */
    private toPublicKeyInfo(jwk: JWK): PublicKeyInfoDto {
        const source = jwk as Record<string, unknown>;
        const info: Partial<
            Record<(typeof PUBLIC_JWK_MEMBERS)[number], string>
        > = {};
        for (const member of PUBLIC_JWK_MEMBERS) {
            const value = source[member];
            if (typeof value === "string") {
                info[member] = value;
            }
        }
        return info as PublicKeyInfoDto;
    }

    private toCertificateInfo(pem: string): CertificateInfoDto {
        const firstCertPem =
            pem.split("-----END CERTIFICATE-----")[0] +
            "-----END CERTIFICATE-----";

        try {
            const cert = parseX509Certificate(firstCertPem);
            return {
                pem,
                subject: cert.subject,
                issuer: cert.issuer,
                notBefore: cert.notBefore,
                notAfter: cert.notAfter,
                serialNumber: cert.serialNumber,
            };
        } catch {
            return { pem };
        }
    }

    private calculateNextRotation(keyChain: KeyChainEntity): Date | undefined {
        if (!keyChain.rotationEnabled || !keyChain.rotationIntervalDays) {
            return undefined;
        }

        const baseDate = keyChain.lastRotatedAt || keyChain.createdAt;
        return new Date(
            baseDate.getTime() +
                keyChain.rotationIntervalDays * 24 * 60 * 60 * 1000,
        );
    }
}

/**
 * A configuration fault of the tenant, not of the request: wallets get a
 * server error that names no key chain, the log names the cause.
 */
function authorizationServerKeyChainUnavailable(): InternalServerErrorException {
    return new InternalServerErrorException(
        "The tenant's authorization server key chain is not available.",
    );
}
