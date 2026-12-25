import { escapeConfigPlaceholders } from "@eudiplo/config-format/config-values.js";
import {
    trustListMailtoUri,
    trustListTelUri,
} from "@eudiplo/config-format/trust-list-entity-info.js";
import {
    DEFAULT_TRUST_LIST_PROFILE,
    isEtsiTrustListProfile,
    TRUST_LIST_ENTITY_INFORMATION_URI_PREFIX,
    type TrustListProfile,
    type TrustListProfileIdentifiers,
} from "@eudiplo/config-format/trust-list-profile.js";
import {
    ConflictException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
    createLote,
    type ListAndSchemeInformation,
    type LoTE,
    type TrustedEntity as LoTETrustedEntity,
    type LoteDocument,
    LoteError,
    LoteValidationError,
    service,
    signLote,
    trustedEntity,
} from "@owf/eudi-lote";
import { LessThan, Repository } from "typeorm";
import { v4 } from "uuid";
import {
    assertManagesSides,
    sidesOfKinds,
} from "../../auth/domain/configuration-side.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import {
    CertificateInfo,
    CertService,
} from "../../crypto/key/cert/cert.service.js";
import {
    pemCertificates,
    retiredKeysOf,
} from "../../crypto/key/domain/retired-keys.js";
import { KeyChainService } from "../../crypto/key/key-chain.service.js";
import { KeyUsageType } from "../../crypto/key/types/key-usage-type.js";
import { insertNew } from "../../database/insert-new.js";
import { ConfigImportService } from "../../platform/config-import/config-import.service.js";
import {
    ConfigImportOrchestratorService,
    ImportPhase,
} from "../../platform/config-import/config-import-orchestrator.service.js";
import { ResourceIdTaken } from "../../shared/domain/conflict-error.js";
import { loadConfigDto } from "../../shared/utils/config-file-loader.util.js";
import { TrustListReferences } from "./application/trust-list-references.js";
import {
    entityKeyChainReferences,
    entityKeyChainUsageRefusal,
    storedEntityKeyChains,
} from "./domain/trust-list-entity-key-chains.js";
import {
    type ExternalEntityCertificates,
    externalEntityCertificates,
    keyChainNotFoundIssue,
    TrustListInputError,
    type TrustListInputIssue,
} from "./domain/trust-list-input.js";
import {
    takesWalletProviders,
    trustListIdentifiers,
} from "./domain/trust-list-profile.js";
import {
    managedTrustListUrl,
    managedTrustListVersionsUrl,
    TrustListInUseError,
    TrustListProfileInUseError,
} from "./domain/trust-list-reference.js";
import {
    selfPointerIdentity,
    withCurrentSelfReferences,
} from "./domain/trust-list-self-pointer.js";
import { signerSubjectWarnings } from "./domain/trust-list-signer-subject.js";
import {
    trustListKeyChainUsageRefusal,
    trustListSigningKeyChain,
} from "./domain/trust-list-signing-key-chain.js";
import {
    isTrustListRenewalDue,
    trustListDateTime,
    trustListNextUpdate,
} from "./domain/trust-list-validity.js";
import {
    TrustListCreateDto,
    TrustListEntityInfo,
    TrustListWalletSolution,
} from "./dto/trust-list-create.dto.js";
import type { TrustListScheme } from "./dto/trust-list-scheme.dto.js";
import { TrustList } from "./entities/trust-list.entity.js";
import { TrustListVersion } from "./entities/trust-list-version.entity.js";
import { TrustListCreateSchema } from "./schemas/trust-list.schema.js";
import { type TrustListConfig, trustListConfig } from "./trust-list-config.js";
import {
    TRUST_LIST_SETTINGS,
    type TrustListSettings,
} from "./trust-list-settings.js";

/** Default language for trust list entries */
const DEFAULT_LANG = "en";

/** The territory every managed list declares (clause 6.3.10). */
const SCHEME_TERRITORY = "EU";

/**
 * The media type of the list a `PointersToOtherLoTE` pointer names: the
 * public endpoint serves the list as a JWS in compact serialization
 * (JAdES compact, Annexes D.4 and E.4).
 */
const LIST_MIME_TYPE = "application/jwt";

/** Service names of lists whose profile does not name the services. */
const SERVICE_NAMES: Record<
    Exclude<TrustListProfile, "wallet-providers">,
    { issuance: string; revocation: string }
> = {
    "eaa-providers": {
        issuance: "EAA-Issuance-Service",
        revocation: "EAA-Revocation-Service",
    },
    "pid-providers": {
        issuance: "PID-Issuance-Service",
        revocation: "PID-Revocation-Service",
    },
};

/** What the profile of a list decides about each of its entities. */
interface TrustListEntityProfile {
    profile: TrustListProfile;
    identifiers: TrustListProfileIdentifiers;
}

/** What {@link TrustListService.createList} publishes besides the entities. */
interface TrustListContent {
    profile: TrustListProfile;
    scheme: TrustListScheme;
    /** The identifiers of the profile, with the list's own in their place. */
    identifiers: TrustListProfileIdentifiers;
    /** The public URL of the list. */
    url: string;
    /** Where the public endpoint lists the previous versions of the list. */
    versionsUrl: string;
    /** The certificate that signs the list, Base64 DER. */
    signerCertificate: string;
}

/**
 * Versions per page of the public listing; the next page starts below the
 * lowest sequence number of the page (`before`).
 */
export const PUBLIC_VERSIONS_PAGE_SIZE = 100;

/** A previous version of a managed list, as the public endpoint lists it. */
export interface PublicTrustListVersion {
    sequenceNumber: number;
    /** Where the public endpoint serves the signed version. */
    url: string;
}

/**
 * The languages an entity's text is published in: its own language first
 * and, when that is not English, "en" as well, since ETSI TS 119 602 clause
 * 6.1.4 requires every list to support UK English.
 */
function trustListEntityLanguages(lang?: string): string[] {
    const own = lang || DEFAULT_LANG;
    return own === DEFAULT_LANG ? [DEFAULT_LANG] : [own, DEFAULT_LANG];
}

/** Fields that change when a new version of a trust list is published. */
type TrustListVersionChanges = Pick<
    TrustList,
    "sequenceNumber" | "data" | "jwt"
> &
    Partial<
        Pick<
            TrustList,
            | "description"
            | "keyChainId"
            | "entityConfig"
            | "profile"
            | "scheme"
            | "identifiers"
            | "upgradeIssues"
        >
    >;

/**
 * A value that the input check of this list found, such as the certificate of
 * a key chain it names. A missing one is a programming error.
 */
function checked<K, V>(values: ReadonlyMap<K, V>, key: K, what: string): V {
    const value = values.get(key);
    if (value === undefined) {
        throw new Error(
            `${what} ${JSON.stringify(key)} was not checked for this trust list`,
        );
    }
    return value;
}

/**
 * The issue for a key chain field: the key chain does not exist, or `refusal`
 * refuses its usage type. None when it may be used.
 */
function keyChainIssues(
    path: TrustListInputIssue["path"],
    keyChainId: string,
    certificate: CertificateInfo | undefined,
    refusal: (usageType: unknown) => string | undefined,
): TrustListInputIssue[] {
    if (!certificate) return [keyChainNotFoundIssue(path, keyChainId)];
    const message = refusal(certificate.keyChain?.usageType);
    return message ? [{ path, message, code: "key_chain_usage_mismatch" }] : [];
}

/** Stored list content; lists created by older releases lack the `LoTE` wrapper. */
function storedLoTE(data: object | undefined): LoTE | undefined {
    const content = (data as { LoTE?: LoTE } | undefined)?.LoTE ?? data;
    return (content as LoTE | undefined)?.ListAndSchemeInformation
        ? (content as LoTE)
        : undefined;
}

@Injectable()
export class TrustListService {
    private readonly logger = new Logger(TrustListService.name);

    constructor(
        @InjectRepository(TrustList)
        private readonly trustListRepo: Repository<TrustList>,
        @InjectRepository(TrustListVersion)
        private readonly trustListVersionRepo: Repository<TrustListVersion>,
        public readonly keyChainService: KeyChainService,
        private readonly certService: CertService,
        private readonly configImportService: ConfigImportService,
        @InjectRepository(TenantEntity)
        private readonly tenantRepository: Repository<TenantEntity>,
        configImportOrchestrator: ConfigImportOrchestratorService,
        private readonly references: TrustListReferences,
        @Inject(TRUST_LIST_SETTINGS)
        private readonly settings: TrustListSettings,
    ) {
        configImportOrchestrator.register(
            "status-lists",
            ImportPhase.FINAL,
            (tenantId) => this.importForTenant(tenantId),
        );
    }

    /**
     * Create a new trust list
     * @param values
     * @param tenant
     * @param changedBy the effective roles of the API caller, as for
     * {@link update}: a configuration can reference a list the tenant does
     * not have, and whoever creates it under that ID decides whom the
     * configuration's side trusts.
     * @returns
     * @throws UsedByOtherSideError when a side the caller does not manage
     * references the ID
     */
    async create(
        values: TrustListCreateDto,
        tenant: Pick<TenantEntity, "id" | "name">,
        changedBy?: readonly string[],
    ): Promise<TrustList> {
        if (
            values.id &&
            (await this.trustListRepo.existsBy({
                tenantId: tenant.id,
                id: values.id,
            }))
        ) {
            // Checked before the list is built and signed for a clear
            // answer; the insert decides between concurrent creates.
            throw new ResourceIdTaken("Trust list", values.id);
        }
        if (changedBy && values.id) {
            await this.assertManagesReferences(tenant.id, values.id, changedBy);
        }
        return this.buildAndSaveTrustList(values, tenant);
    }

    /**
     * @throws UsedByOtherSideError when a configuration of a side that
     * `roles` do not manage references the list `id`
     */
    private async assertManagesReferences(
        tenantId: string,
        id: string,
        roles: readonly string[],
    ): Promise<void> {
        const references = await this.references.find({ tenantId, id });
        assertManagesSides(
            `Trust list ${JSON.stringify(id)}`,
            roles,
            sidesOfKinds(references.map(({ kind }) => kind)),
        );
    }

    /**
     * Finds all trust lists for the tenant
     * @param tenant
     * @returns
     */
    findAll(tenant: Pick<TenantEntity, "id" | "name">): Promise<TrustList[]> {
        return this.trustListRepo.findBy({ tenantId: tenant.id });
    }

    /**
     * Find one trust list by tenantId and id
     * @param tenantId
     * @param id
     * @returns
     */
    findOne(tenantId: string, id: string): Promise<TrustList> {
        return this.trustListRepo.findOneByOrFail({ tenantId, id });
    }

    /**
     * The trust list for the management API. Unlike {@link findOne}, whose
     * callers include presentation and registrar flows that expect the
     * repository's error, a missing list is a `NotFoundException` whose
     * message the API returns in production too.
     * @throws NotFoundException when the tenant has no trust list with this ID
     */
    async get(tenantId: string, id: string): Promise<TrustList> {
        const trustList = await this.trustListRepo.findOneBy({ tenantId, id });
        if (!trustList) {
            throw new NotFoundException("Trust list not found");
        }
        return trustList;
    }

    /**
     * The trust list as a configuration file, in the escaped form of such
     * files: every `${` of a stored value reads `$${`.
     *
     * @throws NotFoundException when the tenant has no trust list with this ID
     */
    async exportTrustList(
        tenantId: string,
        id: string,
    ): Promise<TrustListConfig> {
        // The export is a configuration file, and a tenant folder resolves
        // `${VAR}` in it: stored text, the ID included, keeps its `${` only
        // in the escaped form `$${`.
        return escapeConfigPlaceholders(
            trustListConfig(await this.get(tenantId, id)),
        );
    }

    /**
     * Update a trust list with new entities
     * Increments the sequence number and stores the previous version for audit
     * @param tenantId
     * @param id
     * @param values
     * @param changedBy the effective roles of the API caller. A list that
     * configurations reference decides whom their side trusts, so the caller
     * must manage every side that references it. Not set for a change that
     * no role decides, such as an import by the operator.
     * @returns
     * @throws UsedByOtherSideError when a side the caller does not manage
     * references the list
     */
    async update(
        tenantId: string,
        id: string,
        values: TrustListCreateDto,
        changedBy?: readonly string[],
    ): Promise<TrustList> {
        const existing = await this.get(tenantId, id);
        const tenant = await this.tenantRepository.findOneByOrFail({
            id: tenantId,
        });
        if (changedBy) {
            await this.assertManagesReferences(tenantId, id, changedBy);
        }
        await this.checkProfileChange(existing, values);

        return this.buildAndSaveTrustList(values, tenant, existing);
    }

    /**
     * A list that publishes wallet providers must keep doing so while the
     * issuance configuration checks wallet and key attestations against it:
     * another profile would publish no wallet provider, so every attestation
     * would fail. Not atomic, like the delete check.
     * @throws TrustListProfileInUseError naming the referencing configuration
     */
    private async checkProfileChange(
        existing: TrustList,
        values: TrustListCreateDto,
    ): Promise<void> {
        if (!takesWalletProviders(existing, values.profile)) return;
        const references = (
            await this.references.find({
                tenantId: existing.tenantId,
                id: existing.id,
            })
        ).filter((reference) => reference.kind === "IssuanceConfig");
        if (references.length > 0) {
            throw new TrustListProfileInUseError(existing.id, references);
        }
    }

    /**
     * The previous versions of a managed list, for the public endpoint that
     * Tables D.1 and E.1 b) ask for: the version history, newest first.
     * @throws NotFoundException when the tenant has no such list
     */
    async getPublicVersions(
        tenantId: string,
        id: string,
        before?: number,
    ): Promise<PublicTrustListVersion[]> {
        if (!(await this.trustListRepo.existsBy({ tenantId, id }))) {
            throw new NotFoundException("Trust list not found");
        }
        const versions = await this.trustListVersionRepo.find({
            where: {
                tenantId,
                trustListId: id,
                ...(before === undefined
                    ? {}
                    : { sequenceNumber: LessThan(before) }),
            },
            select: { sequenceNumber: true },
            order: { sequenceNumber: "DESC" },
            take: PUBLIC_VERSIONS_PAGE_SIZE,
        });
        const base = managedTrustListVersionsUrl(this.settings.publicUrl, {
            tenantId,
            id,
        });
        return versions.map(({ sequenceNumber }) => ({
            sequenceNumber,
            url: `${base}/${sequenceNumber}`,
        }));
    }

    /**
     * The signed JWT of a previous version of a managed list.
     * @throws NotFoundException when the list or the version does not exist
     */
    async getPublicVersionJwt(
        tenantId: string,
        id: string,
        sequenceNumber: number,
    ): Promise<string> {
        const version = Number.isSafeInteger(sequenceNumber)
            ? await this.trustListVersionRepo.findOne({
                  where: { tenantId, trustListId: id, sequenceNumber },
                  select: { jwt: true },
              })
            : null;
        if (!version) {
            throw new NotFoundException("Trust list version not found");
        }
        return version.jwt;
    }

    /**
     * Re-issue every managed trust list, across all tenants, whose `NextUpdate`
     * is within the renewal window or already passed. Each list keeps its
     * entities and gets the next sequence number, a fresh `NextUpdate` and a
     * new signature; the previous version is kept in the version history.
     *
     * Safe to run on several replicas at once: a list is only replaced while
     * its sequence number is unchanged, so exactly one renewal wins.
     * @returns the number of lists this call renewed
     */
    async renewDueTrustLists(now = new Date()): Promise<number> {
        let renewed = 0;
        for (const trustList of await this.trustListRepo.find()) {
            const lote = storedLoTE(trustList.data);
            if (
                !lote ||
                !isTrustListRenewalDue(
                    lote.ListAndSchemeInformation.NextUpdate,
                    now,
                )
            ) {
                continue;
            }
            try {
                if (await this.renew(trustList, lote, now)) renewed++;
            } catch (error) {
                this.logger.error(
                    `Failed to renew trust list ${trustList.id} of tenant ${trustList.tenantId}: ${error}`,
                );
            }
        }
        return renewed;
    }

    /**
     * Get version history for a trust list
     * @param tenantId
     * @param trustListId
     * @returns
     * @throws NotFoundException when the tenant has no such trust list
     */
    async getVersionHistory(
        tenantId: string,
        trustListId: string,
    ): Promise<TrustListVersion[]> {
        if (
            !(await this.trustListRepo.existsBy({ tenantId, id: trustListId }))
        ) {
            throw new NotFoundException("Trust list not found");
        }
        return this.trustListVersionRepo.find({
            where: { tenantId, trustListId },
            order: { sequenceNumber: "DESC" },
        });
    }

    /**
     * Get a specific version of a trust list
     * @param tenantId
     * @param trustListId
     * @param versionId
     * @returns
     * @throws NotFoundException when the tenant has no such list or version
     */
    async getVersion(
        tenantId: string,
        trustListId: string,
        versionId: string,
    ): Promise<TrustListVersion> {
        const version = await this.trustListVersionRepo.findOneBy({
            tenantId,
            trustListId,
            id: versionId,
        });
        if (!version) {
            throw new NotFoundException("Trust list version not found");
        }
        return version;
    }

    /**
     * Remove a trust list, whether configurations reference it or not
     * @param tenantId
     * @param id
     */
    async remove(tenantId: string, id: string): Promise<void> {
        await this.trustListRepo.delete({ tenantId, id });
    }

    /**
     * Remove a trust list that no presentation, credential or issuance
     * configuration of its tenant references. An unknown ID removes nothing.
     * @throws TrustListInUseError naming the configurations that reference it
     */
    async removeUnreferenced(tenantId: string, id: string): Promise<void> {
        if (!(await this.trustListRepo.existsBy({ tenantId, id }))) return;
        // Not atomic: a config saved between this lookup and the delete can
        // still name the list. Accepted for administrative CRUD; verification
        // then fails as it did before this check.
        const references = await this.references.find({ tenantId, id });
        if (references.length > 0) {
            throw new TrustListInUseError(id, references);
        }
        await this.remove(tenantId, id);
    }

    /**
     * Imports trust lists for a specific tenant from the file system.
     */
    async importForTenant(tenantId: string) {
        await this.configImportService.importConfigsForTenant<TrustListCreateDto>(
            tenantId,
            {
                subfolder: "trust-lists",
                fileExtension: ".json",
                validationSchema: TrustListCreateSchema,
                resourceType: "trustlist",
                loadData: (filePath, tenantId) =>
                    loadConfigDto(filePath, TrustListCreateSchema, (value) =>
                        this.configImportService.replacePlaceholders(
                            value,
                            "tenant",
                            "resolve",
                            tenantId,
                        ),
                    ),
                checkExists: (tenantId, data) => {
                    return this.findOne(tenantId, data.id!)
                        .then(() => true)
                        .catch(() => false);
                },
                deleteExisting: async (tenantId, data) => {
                    // Refused here, before the stored list is gone: the file
                    // is logged as failed and the stored list stays.
                    const stored = await this.trustListRepo.findOneBy({
                        tenantId,
                        id: data.id,
                    });
                    if (stored) await this.checkProfileChange(stored, data);
                    await this.trustListRepo.delete({
                        id: data.id,
                        tenantId,
                    });
                },
                processItem: async (tenantId, config) => {
                    const tenant = await this.tenantRepository.findOneByOrFail({
                        id: tenantId,
                    });
                    await this.buildAndSaveTrustList(config, tenant);
                },
            },
        );
    }

    /**
     * Shared logic for creating and saving a trust list (used by both API and import)
     * @param config The configuration for the trust list
     * @param tenant The tenant entity
     * @param existing Optional existing trust list to update
     */
    private async buildAndSaveTrustList(
        config: TrustListCreateDto,
        tenant: Pick<TenantEntity, "id" | "name">,
        existing?: TrustList,
    ): Promise<TrustList> {
        const profile = config.profile ?? DEFAULT_TRUST_LIST_PROFILE;
        const identifiers = trustListIdentifiers(profile, config.identifiers);
        const { signer, entries } = await this.checkedEntries(
            tenant.id,
            config,
            existing,
            { profile, identifiers },
        );
        const cert = signer ?? (await this.defaultSigner(tenant.id, existing));

        // Keep the stored state: it becomes the previous version on updates
        const previous = existing ? { ...existing } : undefined;

        // Use existing trust list or create new
        const trustList =
            existing ??
            this.trustListRepo.create({
                tenant,
                tenantId: tenant.id,
                id: config.id ?? v4(),
            });

        // Update properties
        trustList.description = config.description;
        trustList.keyChainId = cert.id;
        trustList.entityConfig = config.entities;
        trustList.profile = profile;
        trustList.scheme = config.scheme;
        trustList.identifiers = config.identifiers;
        // A list that meets this release's requirements needs no upgrade.
        trustList.upgradeIssues = null;

        // Increment sequence number on updates
        if (existing) {
            trustList.sequenceNumber = (existing.sequenceNumber || 1) + 1;
        } else {
            trustList.sequenceNumber = 1;
        }

        trustList.data = this.createList(
            tenant,
            entries,
            trustList.sequenceNumber,
            {
                profile,
                scheme: config.scheme,
                identifiers,
                url: this.publicUrl(tenant.id, trustList.id),
                versionsUrl: managedTrustListVersionsUrl(
                    this.settings.publicUrl,
                    { tenantId: tenant.id, id: trustList.id },
                ),
                signerCertificate: this.formatPem(cert.crt[0]),
            },
        );
        trustList.jwt = await this.generateJwt(trustList);
        const warnings = signerSubjectWarnings(
            cert.crt[0],
            SCHEME_TERRITORY,
            config.scheme.operatorName ?? tenant.name,
        );
        if (!previous) {
            // Inserted, never saved: a concurrent create of the same ID must
            // not replace the stored list. Folder imports delete first.
            const inserted = await insertNew(
                this.trustListRepo,
                trustList,
                { tenantId: trustList.tenantId, id: trustList.id },
                () => new ResourceIdTaken("Trust list", trustList.id),
            );
            return warnings.length ? { ...inserted, warnings } : inserted;
        }

        const published = await this.publishNextVersion(previous, {
            description: trustList.description,
            keyChainId: trustList.keyChainId,
            entityConfig: trustList.entityConfig,
            profile: trustList.profile,
            scheme: trustList.scheme,
            identifiers: trustList.identifiers ?? null,
            upgradeIssues: null,
            sequenceNumber: trustList.sequenceNumber,
            data: trustList.data,
            jwt: trustList.jwt,
        });
        if (!published) {
            throw new ConflictException(
                `Trust list ${previous.id} was modified concurrently; retry the update`,
            );
        }
        const saved = await this.get(previous.tenantId, previous.id);
        return warnings.length ? { ...saved, warnings } : saved;
    }

    /** The LoTE entry of an entity whose input {@link checkedEntries} accepted. */
    private createEntity(
        entity: TrustListCreateDto["entities"][number],
        index: number,
        keyChainCertificates: ReadonlyMap<string, CertificateInfo>,
        externalCertificates: ReadonlyMap<number, ExternalEntityCertificates>,
        listProfile: TrustListEntityProfile,
    ): LoTETrustedEntity {
        if (entity.type === "internal") {
            // Internal: certificates of the key chains read above
            return this.createEntityFromCert(
                checked(
                    keyChainCertificates,
                    entity.issuerKeyChainId,
                    "Key chain",
                ),
                checked(
                    keyChainCertificates,
                    entity.revocationKeyChainId,
                    "Key chain",
                ),
                entity.info,
                listProfile,
                entity.walletSolution,
            );
        }
        // External: the certificates parsed above, never the input as given
        const { issuerCertPem, revocationCertPem } = checked(
            externalCertificates,
            index,
            "Entity",
        );
        return this.createEntityFromData(
            issuerCertPem,
            revocationCertPem,
            entity.info,
            listProfile,
            entity.walletSolution,
        );
    }

    /**
     * Re-issue a trust list with unchanged entities, the next sequence number
     * and a fresh validity period.
     * @returns false when another writer published a new version first
     */
    private async renew(
        trustList: TrustList,
        lote: LoTE,
        now: Date,
    ): Promise<boolean> {
        const sequenceNumber = (trustList.sequenceNumber || 1) + 1;
        const current = lote.ListAndSchemeInformation.PointersToOtherLoTE
            ? withCurrentSelfReferences(lote, {
                  url: this.publicUrl(trustList.tenantId, trustList.id),
                  signerCertificate: this.formatPem(
                      (
                          await this.certService.getCertificateById(
                              trustList.tenantId,
                              trustList.keyChainId,
                          )
                      ).crt[0],
                  ),
                  // The default second SchemeInformationURI follows PUBLIC_URL.
                  ...(trustList.scheme && !trustList.scheme.previousVersionsUri
                      ? {
                            versionsUrl: managedTrustListVersionsUrl(
                                this.settings.publicUrl,
                                trustList,
                            ),
                        }
                      : {}),
              })
            : lote;
        const data: LoteDocument = {
            LoTE: {
                ...current,
                ListAndSchemeInformation: {
                    ...current.ListAndSchemeInformation,
                    LoTESequenceNumber: sequenceNumber,
                    ListIssueDateTime: trustListDateTime(now),
                    NextUpdate: trustListDateTime(trustListNextUpdate(now)),
                },
            },
        };
        const jwt = await this.generateJwt({ ...trustList, data });

        const published = await this.publishNextVersion(trustList, {
            sequenceNumber,
            data,
            jwt,
        });
        if (published) {
            this.logger.log(
                `Renewed trust list ${trustList.id} of tenant ${trustList.tenantId} (sequence number ${sequenceNumber}, next update ${data.LoTE.ListAndSchemeInformation.NextUpdate})`,
            );
        } else {
            this.logger.debug(
                `Trust list ${trustList.id} of tenant ${trustList.tenantId} was already re-issued by another writer`,
            );
        }
        return published;
    }

    /**
     * Replace a trust list with its next version and keep the previous one in
     * the version history, atomically. The write only applies while the stored
     * sequence number still equals `previous.sequenceNumber` (compare-and-set),
     * so concurrent writers such as renewals on other replicas or API updates
     * never publish two lists with the same sequence number.
     * @returns false when the list changed since `previous` was read
     */
    private publishNextVersion(
        previous: TrustList,
        changes: TrustListVersionChanges,
    ): Promise<boolean> {
        return this.trustListRepo.manager.transaction(async (manager) => {
            const result = await manager.update(
                TrustList,
                {
                    tenantId: previous.tenantId,
                    id: previous.id,
                    sequenceNumber: previous.sequenceNumber,
                },
                changes,
            );
            if (result.affected !== 1) {
                return false;
            }
            await manager.insert(TrustListVersion, {
                trustListId: previous.id,
                tenantId: previous.tenantId,
                sequenceNumber: previous.sequenceNumber || 1,
                data: previous.data ?? {},
                entityConfig: previous.entityConfig,
                jwt: previous.jwt,
            });
            return true;
        });
    }

    /**
     * Checks what the body schema cannot, and builds the LoTE entries of the
     * entities, all before a trust list key chain is picked: the key chains
     * the list names, read in one query, the external certificates and the
     * entity info. A key chain of another usage type that the stored list
     * already names in the same entity field is accepted.
     * @returns the certificate of `keyChainId`, when set, and the entries
     * @throws TrustListInputError with an issue at each refused field
     */
    private async checkedEntries(
        tenantId: string,
        config: TrustListCreateDto,
        existing: TrustList | undefined,
        listProfile: TrustListEntityProfile,
    ): Promise<{ signer?: CertificateInfo; entries: LoTETrustedEntity[] }> {
        const external = externalEntityCertificates(config.entities);
        const references = entityKeyChainReferences(config.entities);
        const certificates = await this.certService.getCertificatesByIds(
            tenantId,
            [
                ...(config.keyChainId ? [config.keyChainId] : []),
                ...references.map(({ keyChainId }) => keyChainId),
            ],
        );
        const { keyChainId } = config;
        const signer = keyChainId ? certificates.get(keyChainId) : undefined;

        const isStored = storedEntityKeyChains(existing?.entityConfig);
        const issues: TrustListInputIssue[] = [
            ...external.issues,
            ...(keyChainId
                ? keyChainIssues(
                      ["keyChainId"],
                      keyChainId,
                      signer,
                      (usageType) =>
                          trustListKeyChainUsageRefusal(
                              { id: keyChainId, kept: false },
                              usageType,
                          ),
                  )
                : []),
            ...references.flatMap((reference) =>
                keyChainIssues(
                    ["entities", reference.index, reference.field],
                    reference.keyChainId,
                    certificates.get(reference.keyChainId),
                    (usageType) =>
                        isStored(reference)
                            ? undefined
                            : entityKeyChainUsageRefusal(
                                  reference.field,
                                  reference.keyChainId,
                                  usageType,
                              ),
                ),
            ),
        ];
        if (issues.length > 0) {
            throw new TrustListInputError(issues);
        }
        return {
            signer,
            entries: this.createEntities(
                config.entities,
                certificates,
                external.certificates,
                listProfile,
            ),
        };
    }

    /**
     * The LoTE entries of entities whose input {@link checkedEntries}
     * accepted.
     * @throws TrustListInputError at `entities.<index>.info` for entity info
     * the LoTE builder refuses although the body schema accepted it
     */
    private createEntities(
        entities: TrustListCreateDto["entities"],
        keyChainCertificates: ReadonlyMap<string, CertificateInfo>,
        externalCertificates: ReadonlyMap<number, ExternalEntityCertificates>,
        listProfile: TrustListEntityProfile,
    ): LoTETrustedEntity[] {
        const entries: LoTETrustedEntity[] = [];
        const issues: TrustListInputIssue[] = [];
        for (const [index, entity] of entities.entries()) {
            try {
                entries.push(
                    this.createEntity(
                        entity,
                        index,
                        keyChainCertificates,
                        externalCertificates,
                        listProfile,
                    ),
                );
            } catch (error) {
                if (
                    !(error instanceof LoteError) &&
                    !(error instanceof LoteValidationError)
                ) {
                    throw error;
                }
                issues.push({
                    path: ["entities", index, "info"],
                    message: error.message,
                    code: "invalid_entity_info",
                });
            }
        }
        if (issues.length > 0) {
            throw new TrustListInputError(issues);
        }
        return entries;
    }

    /**
     * The key chain that signs a list whose body names none: the one the
     * stored list is signed with, else a `trustList` key chain of the tenant,
     * whose certificate is also checked for expiry and revocation. A kept key
     * chain must still have usage type `trustList`; a key chain import that
     * reuses its ID can change it.
     * @throws ConflictException when none can sign: the body names no key
     * chain, so it is the stored state that blocks the save
     */
    private async defaultSigner(
        tenantId: string,
        existing: TrustList | undefined,
    ): Promise<CertificateInfo> {
        const kept = trustListSigningKeyChain(undefined, existing?.keyChainId);
        try {
            if (!kept) {
                return await this.certService.find({
                    tenantId,
                    type: KeyUsageType.TrustList,
                });
            }
            const cert = await this.certService.getCertificateById(
                tenantId,
                kept.id,
            );
            const refusal = trustListKeyChainUsageRefusal(
                kept,
                cert.keyChain?.usageType,
            );
            if (refusal) throw new ConflictException(refusal);
            return cert;
        } catch (error) {
            if (!(error instanceof NotFoundException)) throw error;
            throw new ConflictException(
                `${error.message}. Create a key chain with usage type "${KeyUsageType.TrustList}" or name one in keyChainId.`,
            );
        }
    }

    /**
     * Get the JWT of the trust list
     * @param tenantId
     * @param id
     * @returns
     */
    async getJwt(tenantId: string, id: string): Promise<string> {
        const trustList = await this.trustListRepo.findOne({
            where: { tenantId, id },
            select: { tenantId: true, id: true, jwt: true },
        });
        if (!trustList) throw new NotFoundException("Trust list not found");
        return trustList.jwt;
    }

    /**
     * Resolve verifier certificate material for a managed trust list.
     * Returns base64 DER (without PEM headers) suitable for `verifierX509Der`.
     */
    async getVerifierX509Der(tenantId: string, id: string): Promise<string> {
        return (await this.getVerifierAndSequenceNumber(tenantId, id))
            .verifierX509Der;
    }

    /**
     * The certificate that signs a managed trust list (base64 DER, see
     * {@link getVerifierX509Der}) and the list's current sequence number,
     * which the published list must not be lower than.
     */
    async getVerifierAndSequenceNumber(
        tenantId: string,
        id: string,
    ): Promise<{ verifierX509Der: string; sequenceNumber: number }> {
        const trustList = await this.findOne(tenantId, id);
        const cert = await this.certService.getCertificateById(
            tenantId,
            trustList.keyChainId,
        );
        // Pin the certificate whose key signs the JWT, rather than its root CA.
        return {
            verifierX509Der: this.formatPem(cert.crt[0]),
            sequenceNumber: trustList.sequenceNumber,
        };
    }

    /**
     * The current sequence number of a managed trust list, or undefined when
     * the tenant has no list with this ID.
     */
    async getSequenceNumber(
        tenantId: string,
        id: string,
    ): Promise<number | undefined> {
        const trustList = await this.trustListRepo.findOne({
            where: { tenantId, id },
            select: { tenantId: true, id: true, sequenceNumber: true },
        });
        return trustList?.sequenceNumber;
    }

    /**
     * Generate a signed JWT for the trust list using @owf/eudi-lote
     * @param trustList The trust list to sign
     * @returns Signed JWT string
     */
    async generateJwt(trustList: TrustList): Promise<string> {
        const cert = await this.certService.getCertificateById(
            trustList.tenantId,
            trustList.keyChainId,
        );

        // Get the signer from key chain service
        const signer = await this.keyChainService.signer(
            trustList.tenantId,
            cert.keyId,
        );

        // Sign using @owf/eudi-lote
        const signed = await signLote({
            lote: trustList.data as LoteDocument,
            keyId: cert.keyId,
            algorithm: await this.keyChainService.getSigningAlg(
                trustList.tenantId,
                cert.keyId,
            ),
            signer,
            certificates: cert.crt,
        });

        return signed.jws;
    }

    /**
     * Create a LoTE trusted entity from internal certificate references
     */
    private createEntityFromCert(
        issuerCert: CertificateInfo,
        revocationCert: CertificateInfo,
        info: TrustListEntityInfo,
        listProfile: TrustListEntityProfile,
        walletSolution?: TrustListWalletSolution,
    ): LoTETrustedEntity {
        return this.createEntityFromData(
            this.formatCertEntities(issuerCert),
            this.formatCertEntities(revocationCert),
            info,
            listProfile,
            walletSolution,
        );
    }

    /**
     * Create a LoTE trusted entity using the @owf/eudi-lote builders. The
     * profile of the list decides the service types and names, and for PID
     * and wallet providers lists the `TEInformationURI` of Annexes D and E.
     * The body schema has checked the fields the profile needs.
     */
    private createEntityFromData(
        issuerCertBase64: string | string[],
        revocationCertBase64: string | string[],
        info: TrustListEntityInfo,
        { profile, identifiers }: TrustListEntityProfile,
        walletSolution?: TrustListWalletSolution,
    ): LoTETrustedEntity {
        const langs = trustListEntityLanguages(info.lang);
        const entityBuilder = trustedEntity();
        for (const entityService of entityServices(
            issuerCertBase64,
            revocationCertBase64,
            { profile, identifiers },
            walletSolution,
        )) {
            entityBuilder.addService(entityService);
        }
        const informationUriPrefix =
            TRUST_LIST_ENTITY_INFORMATION_URI_PREFIX[profile];
        for (const lang of langs) {
            addEntityInformation(
                entityBuilder,
                info,
                lang,
                informationUriPrefix,
            );
        }
        const entity = entityBuilder.build();
        if (info.phone) {
            // The telephone number, which PID and wallet providers lists
            // require (Tables D.2 and E.2 b); the builder has no method for
            // it. TEAddress exists, since the postal address is always set.
            for (const lang of langs) {
                entity.TrustedEntityInformation.TEAddress!.TEElectronicAddress.push(
                    { lang, uriValue: trustListTelUri(info.phone) },
                );
            }
        }
        return entity;
    }

    /**
     * Create a LoTE document using @owf/eudi-lote, with explicit scheme
     * information (ETSI TS 119 602 clause 6.3.0, Table 1) and, for PID and
     * wallet providers lists, a pointer to the list itself (Tables D.1 and
     * E.1).
     */
    private createList(
        tenant: Pick<TenantEntity, "id" | "name">,
        entities: LoTETrustedEntity[],
        sequenceNumber: number,
        content: TrustListContent,
    ): LoteDocument {
        const issuedAt = new Date();
        const nextUpdate = trustListNextUpdate(issuedAt);
        const { scheme, profile, identifiers } = content;
        const etsiProfile = isEtsiTrustListProfile(profile);
        // Tables D.1 and E.1 b): where all previous instances are retrieved.
        const previousVersionsUri =
            scheme.previousVersionsUri ??
            (etsiProfile ? content.versionsUrl : undefined);
        const operatorName = [
            {
                lang: DEFAULT_LANG,
                value: scheme.operatorName ?? tenant.name,
            },
        ];
        const schemeRules = [
            {
                lang: DEFAULT_LANG,
                uriValue: identifiers.schemeTypeCommunityRules,
            },
        ];
        const address = scheme.operatorAddress;

        const info: Partial<ListAndSchemeInformation> = {
            SchemeOperatorName: operatorName,
            SchemeOperatorAddress: {
                SchemeOperatorPostalAddress: [
                    {
                        lang: DEFAULT_LANG,
                        StreetAddress: address.streetAddress,
                        ...(address.locality
                            ? { Locality: address.locality }
                            : {}),
                        ...(address.postalCode
                            ? { PostalCode: address.postalCode }
                            : {}),
                        Country: address.country,
                    },
                ],
                SchemeOperatorElectronicAddress: [
                    {
                        lang: DEFAULT_LANG,
                        uriValue: trustListMailtoUri(address.contactUri),
                    },
                    { lang: DEFAULT_LANG, uriValue: address.website },
                    ...(address.phone
                        ? [
                              {
                                  lang: DEFAULT_LANG,
                                  uriValue: trustListTelUri(address.phone),
                              },
                          ]
                        : []),
                ],
            },
            // Clause 6.3.6: "CC:EN_name_value", CC being the territory.
            SchemeName: [
                {
                    lang: DEFAULT_LANG,
                    value: `${SCHEME_TERRITORY}:${scheme.name}`,
                },
            ],
            SchemeInformationURI: [
                // Required (clause 6.3.7): the list itself is no scheme
                // information.
                { lang: DEFAULT_LANG, uriValue: scheme.informationUri },
                ...(previousVersionsUri
                    ? [{ lang: DEFAULT_LANG, uriValue: previousVersionsUri }]
                    : []),
            ],
            LoTEType: identifiers.loteType,
            StatusDeterminationApproach:
                identifiers.statusDeterminationApproach,
            SchemeTypeCommunityRules: schemeRules,
            SchemeTerritory: SCHEME_TERRITORY,
            PolicyOrLegalNotice: scheme.policyUri
                ? [
                      {
                          LoTEPolicy: {
                              lang: DEFAULT_LANG,
                              uriValue: scheme.policyUri,
                          },
                      },
                  ]
                : [
                      {
                          LoTELegalNotice: {
                              lang: DEFAULT_LANG,
                              value: scheme.legalNotice ?? "",
                          },
                      },
                  ],
            ...(etsiProfile
                ? {
                      PointersToOtherLoTE: [
                          {
                              LoTELocation: content.url,
                              ServiceDigitalIdentities: [
                                  selfPointerIdentity(
                                      content.signerCertificate,
                                  ),
                              ],
                              LoTEQualifiers: [
                                  {
                                      LoTEType: identifiers.loteType,
                                      SchemeOperatorName: operatorName,
                                      SchemeTypeCommunityRules: schemeRules,
                                      SchemeTerritory: SCHEME_TERRITORY,
                                      MimeType: LIST_MIME_TYPE,
                                  },
                              ],
                          },
                      ],
                  }
                : {}),
            ListIssueDateTime: trustListDateTime(issuedAt),
            NextUpdate: trustListDateTime(nextUpdate),
            LoTESequenceNumber: sequenceNumber,
        };
        return createLote(info as Parameters<typeof createLote>[0], entities);
    }

    /** The URL the public endpoint serves the list at. */
    private publicUrl(tenantId: string, id: string): string {
        return managedTrustListUrl(this.settings.publicUrl, { tenantId, id });
    }

    /**
     * Format CertificateInfo to base64 DER without PEM headers.
     * Uses the last certificate in the chain as the trust anchor (root CA for InternalChain
     * key chains, or the single cert for standalone key chains). This ensures trust list
     * entries survive leaf cert rotation, since the root CA cert is fixed.
     * @param cert
     * @returns
     */
    formatCertEntity(cert: CertificateInfo): string {
        const anchorPem = cert.crt.at(-1) ?? cert.crt[0];
        return this.formatPem(anchorPem);
    }

    /**
     * The certificates a trust list lists for a key chain: its anchor (see
     * {@link formatCertEntity}), followed by the anchors of its retired keys
     * whose certificate chain has not expired, as far as they differ. For a
     * standalone key chain these are the retired self-signed leaves, so that
     * credentials they signed keep a trusted path until they expire; a CA
     * chain keeps the same root, which is listed once.
     */
    formatCertEntities(cert: CertificateInfo, now = new Date()): string[] {
        const anchors = [this.formatCertEntity(cert)];
        for (const retired of cert.keyChain
            ? retiredKeysOf(cert.keyChain, now)
            : []) {
            const anchorPem = pemCertificates(retired.certificate).at(-1);
            if (!anchorPem) continue;
            const anchor = this.formatPem(anchorPem);
            if (!anchors.includes(anchor)) anchors.push(anchor);
        }
        return anchors;
    }

    /**
     * Format PEM string to base64 DER without PEM headers
     * @param pem
     * @returns
     */
    formatPem(pem: string): string {
        return pem
            .replaceAll("-----BEGIN CERTIFICATE-----", "")
            .replaceAll("-----END CERTIFICATE-----", "")
            .replaceAll(/\r?\n|\r/g, "");
    }
}

/** The service builder with every certificate added, in order. */
function withCertificates<
    Builder extends { addCertificate(cert: string): Builder },
>(builder: Builder, certificates: string | string[]): Builder {
    for (const certificate of Array.isArray(certificates)
        ? certificates
        : [certificates]) {
        builder.addCertificate(certificate);
    }
    return builder;
}

/** The service builder with every extension added, in order. */
function withExtensions<
    Builder extends { addExtension(extension: unknown): Builder },
>(builder: Builder, extensions: readonly unknown[]): Builder {
    for (const extension of extensions) builder.addExtension(extension);
    return builder;
}

/**
 * The issuance and revocation services of an entity: the types of the list's
 * profile, the wallet solution's name and reference number on a wallet
 * providers list (Table E.3), else the profile's English service names.
 */
function entityServices(
    issuerCertBase64: string | string[],
    revocationCertBase64: string | string[],
    { profile, identifiers }: TrustListEntityProfile,
    walletSolution?: TrustListWalletSolution,
) {
    const names =
        profile === "wallet-providers"
            ? {
                  // Table E.3: the name of the wallet solution.
                  issuance: walletSolution!.name,
                  revocation: walletSolution!.name,
              }
            : SERVICE_NAMES[profile];
    // Table E.3: the reference number of the wallet solution.
    const extensions = walletSolution
        ? [{ ServiceUniqueIdentifier: walletSolution.uniqueIdentifier }]
        : [];
    // Service names are English labels, so they are published in English only.
    const build = (
        certificates: string | string[],
        name: string,
        type: string,
    ) =>
        withExtensions(withCertificates(service(), certificates), extensions)
            .name(name, DEFAULT_LANG)
            .type(type)
            .build();
    return [
        build(
            issuerCertBase64,
            names.issuance,
            identifiers.issuanceServiceType,
        ),
        build(
            revocationCertBase64,
            names.revocation,
            identifiers.revocationServiceType,
        ),
    ];
}

/**
 * The entity's texts in one language: name, trade name, information URIs
 * (with the Member State URI of Tables D.2 and E.2 c), postal address and
 * electronic address.
 */
function addEntityInformation(
    entityBuilder: ReturnType<typeof trustedEntity>,
    info: TrustListEntityInfo,
    lang: string,
    informationUriPrefix: string | undefined,
): void {
    entityBuilder.name(info.name, lang);
    if (info.tradeName) {
        // Tables D.2 and E.2: the official registration identifier.
        entityBuilder.tradeName(info.tradeName, lang);
    }
    if (info.uri) {
        entityBuilder.infoUri(info.uri, lang);
    }
    if (informationUriPrefix && info.memberState) {
        // Tables D.2 and E.2 c): the Member State responsible for the provider.
        entityBuilder.infoUri(
            `${informationUriPrefix}${info.memberState}`,
            lang,
        );
    }
    // Postal address is required by @owf/eudi-lote - use "EU" as default country
    entityBuilder.postalAddress(
        {
            Country: info.country || "EU",
            ...(info.locality ? { Locality: info.locality } : {}),
            ...(info.postalCode ? { PostalCode: info.postalCode } : {}),
            StreetAddress: info.streetAddress || "",
        },
        lang,
    );
    // TEElectronicAddress (ETSI TS 119 602 clause 6.5.3.2): the e-mail
    // address as a mailto: URI and the web site, both required by
    // TrustListCreateSchema. The mailto: prefix is added here, not left to
    // the builder, so the published form does not depend on the library.
    entityBuilder.email(trustListMailtoUri(info.contactUri), lang);
    entityBuilder.website(info.website, lang);
}
