import { randomInt } from "node:crypto";
import {
    BadRequestException,
    ConflictException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    type OnApplicationBootstrap,
    Optional,
    ServiceUnavailableException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { InjectRepository } from "@nestjs/typeorm";
import { CoseKey, SignatureAlgorithm } from "@owf/cose";
import type { Jwk } from "@owf/jose";
import {
    BitsPerStatus,
    type StatusClaim,
    StatusList,
    StatusListCwt,
    signStatusListJwt,
} from "@owf/token-status-list";
import {
    DataSource,
    EntityManager,
    type FindOptionsSelect,
    type FindOptionsWhere,
    In,
    IsNull,
    Not,
    type QueryRunner,
    Repository,
} from "typeorm";
import { v4 } from "uuid";
import {
    type ConfigAllowList,
    configAllowListAllows,
    isConfigAllowListLimited,
} from "../../auth/client/domain/config-allow-list.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { statusListKeyPrefix } from "../../auth/tenant/status-list-publication-target.js";
import { CertService } from "../../crypto/key/cert/cert.service.js";
import { presentedX5chain } from "../../crypto/key/domain/credential-headers.js";
import { KeyChainService } from "../../crypto/key/key-chain.service.js";
import { KeyUsageType } from "../../crypto/key/types/key-usage-type.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
    NO_EVENTS,
} from "../../event-register/ports/event-recorder.js";
import { ConfigImportService } from "../../platform/config-import/config-import.service.js";
import {
    ConfigImportOrchestratorService,
    ImportPhase,
} from "../../platform/config-import/config-import-orchestrator.service.js";
import type { SessionData as Session } from "../../session/domain/session-data.js";
import { parseX509Certificate } from "../../shared/utils/x509-certificate-cache.js";
import type { AttestationKind } from "../../trust/domain/attestation-status-claims.js";
import type { CredentialConfiguration } from "../configuration/credentials/domain/credential-configuration.js";
import { freeStatusIndexes } from "./domain/free-status-indexes.js";
import type { IssuedStatusEntry } from "./domain/issued-status-entry.js";
import {
    automaticStatusChange,
    type ChangedEntryMapping,
    MAX_ENTRIES_PER_REQUEST,
    RENEWAL_STATUS_CHANGE_CAUSES,
    type StatusChangeContext,
    statusChangedEvents,
} from "./domain/status-change.js";
import {
    externalStatusListUris,
    isPublishableListId,
    type StatusListTokenFormat,
} from "./domain/status-list-publication.js";
import {
    issuedAtOf,
    type StatusListPublicationTrigger,
} from "./domain/status-list-publication-record.js";
import {
    StatusListSigningCertificateExpired,
    statusListTokenExpiry,
} from "./domain/status-list-token-expiry.js";
import {
    type ReapplyEntry,
    reconcileTransitionAllowed,
} from "./domain/status-reconcile.js";
import {
    assertStatusTransitionAllowed,
    assertStatusValueFits,
    findOutOfRangeStatusIndexes,
    RevokedStatusIsFinal,
    STATUS_REVOKED,
    STATUS_VALID,
    StatusListValuesOutOfRange,
    StatusValueOutOfRange,
    statusValueFits,
} from "./domain/status-value.js";
import type { WalletUnitReference } from "./domain/wallet-unit-reference.js";
import { CredentialStatusDto } from "./dto/credential-status.dto.js";
import { StatusListImportSchema } from "./dto/status-list.schema.js";
import { StatusListImportDto } from "./dto/status-list-import.dto.js";
import { StatusUpdateDto } from "./dto/status-update.dto.js";
import { ActiveCredentialSlot } from "./entities/active-credential-slot.entity.js";
import { CredentialWalletUnit } from "./entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import { StatusMapping } from "./entities/status-mapping.entity.js";
import {
    CREDENTIAL_STATUS_CHANGE_SINK,
    type CredentialStatusChangeSink,
} from "./ports/credential-status-change-sink.js";
import { assertStatusListCapacity } from "./status-list-capacity.js";
import { StatusListConfigService } from "./status-list-config.service.js";
import { StatusListPublicationHistoryService } from "./status-list-publication-history.service.js";
import {
    STATUS_LIST_SETTINGS,
    type StatusListSettings,
} from "./status-list-settings.js";
import { SubjectKeyService } from "./subject-key.service.js";

/** The credential configuration fields that govern status entry allocation. */
type StatusEntryPolicy = Pick<
    CredentialConfiguration,
    "activeCredentials" | "statusManagement" | "revokeWithWalletUnit"
>;

interface EntryAllocationOptions {
    tenantId: string;
    sessionId: string;
    credentialConfigurationId: string;
    count: number;
    issuanceSetId?: string;
    /** Recorded with the entry for revocation by reference. */
    reference?: string | null;
    /** Recorded with the entry for the status check of a sealed refresh grant. */
    refreshGrantId?: string | null;
    /** Recorded with the entry for bulk revocation by key chain. */
    keyChainId?: string;
    /** The token format the credential references; picks the URI recorded. */
    format?: StatusListTokenFormat;
}

/** A status change applied to one entry, with the value it replaced. */
interface AppliedChange {
    statusListId: string;
    index: number;
    previousStatus: number;
}

/** What reconciling one list with the event register changed. */
export interface ReconciledList {
    /** Entries set to the status of their latest register event. */
    applied: (ReapplyEntry & { reason?: string })[];
    /** Indexes taken off the list's free ones. */
    reserved: number[];
    /** Whether the list's tokens were signed again. */
    published: boolean;
}

/** What a status change did, for its caller. */
export interface StatusChangeResult {
    /** Entries the request covered. */
    entries: number;
    /** Entries whose value changed. */
    changed: number;
    /** Distinct sessions the covered entries belong to. */
    sessionIds: string[];
}

interface AllocatedStatusEntry {
    statusListId: string;
    index: number;
    uri: string;
    /** The URI of the list's CWT, which differs when served from a target. */
    cwtUri: string;
}

/**
 * Emitted after a list's tokens were signed and cached, with
 * {@link StatusListTokensSigned}: the publication pushes them, and a record
 * of each published token (issue #1766) can hook in here.
 */
export const STATUS_LIST_TOKENS_SIGNED = "status-list.tokens-signed";

export interface StatusListTokensSigned {
    tenantId: string;
    listId: string;
}

/** One status list entry to change, as recorded by a {@link StatusMapping}. */
export type StatusEntryRef = Pick<StatusMapping, "statusListId" | "index">;

/**
 * Entries of a stored status list whose values do not fit the list's bits per
 * entry, with the sessions they were allocated to.
 */
export interface OutOfRangeStatusEntries {
    tenantId: string;
    listId: string;
    bits: number;
    entries: {
        index: number;
        value: number;
        sessionId?: string;
        credentialConfigurationId?: string;
    }[];
}

/** Indexes per query when resolving out-of-range entries to their sessions. */
const MAPPING_LOOKUP_CHUNK_SIZE = 500;

@Injectable()
export class StatusListService implements OnApplicationBootstrap {
    private readonly logger = new Logger(StatusListService.name);
    private readonly maxRetries = 3;

    /**
     * Tail of the promise chain used to serialise write transactions when the
     * driver cannot support concurrent ones (see {@link runSerialized}).
     */
    private writeQueue: Promise<unknown> = Promise.resolve();

    /** New lists being created for allocation, by tenant. */
    private readonly listCreations = new Map<
        string,
        { done: Promise<StatusListEntity> }
    >();
    private readonly retryDelayMs = 100;

    constructor(
        @Inject(STATUS_LIST_SETTINGS)
        private readonly settings: StatusListSettings,
        private readonly certService: CertService,
        public readonly keyChainService: KeyChainService,
        private readonly dataSource: DataSource,
        @InjectRepository(StatusMapping)
        private readonly statusMappingRepository: Repository<StatusMapping>,
        @InjectRepository(StatusListEntity)
        private readonly statusListRepository: Repository<StatusListEntity>,
        @InjectRepository(TenantEntity)
        private readonly tenantRepository: Repository<TenantEntity>,
        private readonly configImportService: ConfigImportService,
        private readonly statusListConfigService: StatusListConfigService,
        readonly configImportOrchestrator: ConfigImportOrchestratorService,
        @InjectRepository(ActiveCredentialSlot)
        private readonly activeCredentialSlotRepository: Repository<ActiveCredentialSlot>,
        private readonly subjectKeyService: SubjectKeyService,
        @InjectRepository(CredentialWalletUnit)
        private readonly credentialWalletUnitRepository: Repository<CredentialWalletUnit>,
        @Optional()
        @Inject(CREDENTIAL_STATUS_CHANGE_SINK)
        private readonly statusChangeSink?: CredentialStatusChangeSink,
        @Inject(EVENT_RECORDER)
        private readonly events: EventRecorder = NO_EVENTS,
        // Optional only for tests that construct the service directly; the
        // module provides it, and the publication history E2E fails without.
        @Optional()
        private readonly publicationHistory?: StatusListPublicationHistoryService,
        @Optional()
        private readonly eventEmitter?: EventEmitter2,
    ) {
        configImportOrchestrator.register(
            "status-lists",
            ImportPhase.FINAL,
            (tenantId) => this.importForTenant(tenantId),
        );
    }

    private async getSigningCert(entry: StatusListEntity) {
        // Use the pinned key chain if specified, otherwise use the tenant's default status list key chain.
        // Falls back to attestation key chains when no dedicated status list key exists.
        const cert = entry.keyChainId
            ? await this.certService.find({
                  tenantId: entry.tenantId,
                  type: KeyUsageType.StatusList,
                  fallbackType: KeyUsageType.Attestation,
                  keyId: entry.keyChainId,
              })
            : await this.certService.find({
                  tenantId: entry.tenantId,
                  type: KeyUsageType.StatusList,
                  fallbackType: KeyUsageType.Attestation,
              });

        if (!cert) {
            throw new NotFoundException(
                `Key chain ${entry.keyChainId} not found for tenant ${entry.tenantId}`,
            );
        }

        return cert;
    }

    /**
     * Get the effective status list capacity for a tenant.
     */
    private async getEffectiveCapacity(tenantId: string): Promise<number> {
        const tenant = await this.tenantRepository.findOneBy({ id: tenantId });
        return (
            tenant?.statusListConfig?.capacity ?? this.settings.statusCapacity
        );
    }

    /**
     * Get the effective bits per status for a tenant.
     */
    private async getEffectiveBits(tenantId: string): Promise<BitsPerStatus> {
        const tenant = await this.tenantRepository.findOneBy({ id: tenantId });
        return tenant?.statusListConfig?.bits ?? this.settings.statusBits;
    }

    /**
     * Cryptographically secure Fisher-Yates shuffle
     */
    private shuffleArray<T>(array: T[]): T[] {
        const shuffled = [...array];
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = randomInt(0, i + 1);
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        return shuffled;
    }

    /** The URI of EUDIPLO's own endpoint for a tenant's status list. */
    buildStatusListUri(tenantId: string, listId: string): string {
        const baseUrl = this.settings.publicUrl;
        return `${baseUrl}/issuers/${tenantId}/status-management/status-list/${listId}`;
    }

    /**
     * The URI credentials reference for a list in a token format: the one
     * fixed when the list was created from the publication target, or
     * EUDIPLO's endpoint, which serves both formats.
     */
    listUri(
        list: Pick<StatusListEntity, "id" | "tenantId" | "uri" | "cwtUri">,
        format: StatusListTokenFormat = "jwt",
    ): string {
        const fixed = format === "cwt" ? list.cwtUri : list.uri;
        return fixed ?? this.buildStatusListUri(list.tenantId, list.id);
    }

    /**
     * The URIs a new list of the tenant gets: under the publication target's
     * `publicBaseUrl` when it has one, else none (EUDIPLO's endpoint).
     */
    private async newListUris(
        tenantId: string,
        listId: string,
    ): Promise<{ uri: string | null; cwtUri: string | null }> {
        const tenant = await this.tenantRepository.findOne({
            select: { id: true, statusListPublication: true },
            where: { id: tenantId },
        });
        const target = tenant?.statusListPublication;
        if (!target?.publicBaseUrl) return { uri: null, cwtUri: null };
        // An imported ID becomes part of a URL path and an object key: only
        // IDs that mean the same in both get URIs at the target.
        if (!isPublishableListId(listId)) {
            this.logger.warn(
                `[${tenantId}] Status list ${JSON.stringify(listId)} is served from EUDIPLO: its ID has characters that cannot name an object at the publication target`,
            );
            return { uri: null, cwtUri: null };
        }
        return externalStatusListUris(
            target.publicBaseUrl,
            statusListKeyPrefix(target),
            listId,
        );
    }

    /**
     * Build the aggregation URI for a tenant.
     * This endpoint returns all status list URIs for the tenant.
     * See RFC draft-ietf-oauth-status-list Section 9.
     */
    private buildAggregationUri(tenantId: string): string {
        const baseUrl = this.settings.publicUrl;
        return `${baseUrl}/issuers/${tenantId}/status-management/status-list-aggregation`;
    }

    /**
     * Create a new status list, optionally bound to a specific credential configuration and/or certificate.
     * @param tenantId The tenant ID
     * @param options Optional configuration for the new list
     * @returns The created status list entity
     */
    async createNewList(
        tenantId: string,
        options?: {
            credentialConfigurationId?: string;
            keyChainId?: string;
            bits?: BitsPerStatus;
            capacity?: number;
        },
    ): Promise<StatusListEntity> {
        const created = await this.insertNewList(tenantId, options);
        return this.publishNewList(
            tenantId,
            created.id,
            created.order,
            "created",
        );
    }

    /**
     * Store a new list. Its tokens are signed afterwards by
     * {@link publishNewList}, outside any write queue: signing and the first
     * push to a publication target may take long.
     */
    private async insertNewList(
        tenantId: string,
        options?: {
            credentialConfigurationId?: string;
            keyChainId?: string;
            bits?: BitsPerStatus;
            capacity?: number;
        },
    ): Promise<{ id: string; order: number[] }> {
        const size =
            options?.capacity ?? (await this.getEffectiveCapacity(tenantId));
        assertStatusListCapacity(size);
        // create an empty array with the size
        const elements = new Array(size).fill(0).map(() => 0);
        // create a list of indexes and shuffle them using crypto-secure randomness
        const order = this.shuffleArray(
            new Array(size).fill(0).map((_, i) => i),
        );

        const bits = options?.bits ?? (await this.getEffectiveBits(tenantId));

        // Validate keyChainId if provided
        if (options?.keyChainId) {
            const cert = await this.certService.find({
                tenantId,
                type: KeyUsageType.StatusList,
                fallbackType: KeyUsageType.Attestation,
                keyId: options.keyChainId,
            });
            if (!cert) {
                throw new NotFoundException(
                    `Key chain ${options.keyChainId} not found for tenant ${tenantId}`,
                );
            }
        }

        const id = v4();
        const uris = await this.newListUris(tenantId, id);
        await this.statusListRepository.save({
            id,
            tenantId,
            ...uris,
            credentialConfigurationId:
                options?.credentialConfigurationId ?? null,
            keyChainId: options?.keyChainId ?? null,
            elements,
            ...this.newListFreeIndexes(uris, order),
            bits,
        });
        return { id, order };
    }

    /**
     * Create status list tokens (JWT and CWT) and update the entity.
     * The JWT includes:
     * - `iat`: When the token was issued (REQUIRED)
     * - `exp`: When the token expires (RECOMMENDED)
     * - `ttl`: How long verifiers can cache before fetching fresh copy (RECOMMENDED)
     * - `aggregation_uri`: URI to fetch all status list URIs (OPTIONAL, per RFC Section 9)
     *
     * Uses optimistic locking to prevent stale token values from overwriting newer state.
     *
     * @throws StatusListValuesOutOfRange when a stored value does not fit the
     * list's bits per entry. The encoder of `@owf/token-status-list` would
     * spill such a value into the neighbouring entries, so the list is not
     * published at all rather than published with wrong statuses.
     *
     * This is the one place where a list's tokens are published: once they
     * are stored, they are recorded as `status_list.published` with
     * `trigger` (see {@link StatusListPublicationHistoryService}).
     */
    async createListJWT(
        entry: StatusListEntity,
        trigger: StatusListPublicationTrigger,
        notify = true,
    ): Promise<boolean> {
        const outOfRange = findOutOfRangeStatusIndexes(
            entry.elements,
            entry.bits,
        );
        if (outOfRange.length > 0) {
            const error = new StatusListValuesOutOfRange(
                entry.id,
                entry.bits,
                outOfRange,
            );
            this.logger.error(`[${entry.tenantId}] ${error.message}`);
            throw error;
        }

        // Get TTL from tenant config or global default
        const effectiveConfig =
            await this.statusListConfigService.getEffectiveConfig(
                entry.tenantId,
            );
        const aggregationUri = effectiveConfig.enableAggregation
            ? this.buildAggregationUri(entry.tenantId)
            : undefined;
        const list = new StatusList(entry.elements, entry.bits, aggregationUri);
        const iss = this.settings.publicUrl;
        // `sub` is the URI that credentials reference (section 5.1); a list
        // served from a publication target has one per format.
        const sub = this.listUri(entry, "jwt");
        const cwtSubject = this.listUri(entry, "cwt");
        const now = Math.floor(Date.now() / 1000);
        const cert = await this.getSigningCert(entry);
        // The token expires no later than its signing certificate chain:
        // verifiers check it without a trusted timestamp.
        const exp = statusListTokenExpiry(
            now,
            effectiveConfig.ttl!,
            this.certService.validityEnd(cert),
        );
        const ttl = Math.min(effectiveConfig.ttl!, exp - now);

        const prePayload = {
            iss,
            sub,
            iat: now,
            exp,
            ttl, // Maximum cache time in seconds for verifiers
        };

        // The list carries aggregation_uri when aggregation is enabled for
        // the tenant (Section 9.2), so relying parties can pre-fetch all
        // status lists for offline validation.
        const publicJwk = (await this.keyChainService.getPublicKey(
            "jwk",
            entry.tenantId,
            cert.keyId,
        )) as Jwk;
        const { jwt } = await signStatusListJwt({
            statusList: list,
            payload: prePayload,
            // The kid a federation verifier looks the key up by in the
            // issuer's metadata, as the JWKS publishes it.
            header: { kid: publicJwk.kid ?? cert.keyId },
            signer: {
                method: "x5c",
                alg: await this.keyChainService.getSigningAlg(
                    entry.tenantId,
                    cert.keyId,
                ),
                x5c: this.certService.getLeafCertBase64(cert),
            },
            signJwsCallback: async (_signer, { signingInputBytes }) => {
                const signature = await this.keyChainService.signBytes(
                    signingInputBytes,
                    entry.tenantId,
                    cert.keyId,
                );
                return {
                    signature: Buffer.from(signature).toString("base64url"),
                    signerJwk: publicJwk,
                };
            },
        });

        const issuedAt = new Date(now * 1000);
        const expirationTime = new Date(exp * 1000);
        const cwt = await this.signStatusListCwt(
            entry.tenantId,
            cert.keyId,
            // Without the trust anchor, as the mDOC IssuerAuth carries it.
            presentedX5chain(cert.crt, cert.keyChain?.rootCertificate),
            {
                subject: cwtSubject,
                issuedAt,
                expirationTime,
                ttl,
                statusList: list,
            },
        );

        // Only cache tokens if the entity still matches the snapshot that was signed.
        const expiresAt = new Date(exp * 1000);
        const updateResult = await this.statusListRepository.update(
            {
                id: entry.id,
                tenantId: entry.tenantId,
                version: entry.version,
            },
            {
                jwt,
                cwt: Buffer.from(cwt).toString("base64url"),
                expiresAt,
                publicationPending: true,
                version: () => "version + 1",
            },
        );

        if (updateResult.affected === 0) {
            // Version mismatch - entry was modified concurrently
            // Log but don't fail - JWT regeneration will be retried on next request
            this.logger.warn(
                `Stale JWT generation for list ${entry.id} (tenant: ${entry.tenantId}) - version changed concurrently`,
            );
            return false;
        }

        const recorded = this.publicationHistory?.record({
            tenantId: entry.tenantId,
            statusListId: entry.id,
            uri: sub,
            trigger,
            listVersion: entry.version,
            iat: now,
            exp,
            ttl,
            jwt,
            cwt,
            previousIssuedAt: issuedAtOf(entry.jwt),
        });
        // A relying party's fetch does not wait for the record (it never
        // throws, and records of a list stay in order); the other triggers
        // come from an operator, who reads the record right after.
        if (trigger !== "refreshed") await recorded;
        if (notify)
            this.eventEmitter?.emit(STATUS_LIST_TOKENS_SIGNED, {
                tenantId: entry.tenantId,
                listId: entry.id,
            } satisfies StatusListTokensSigned);
        return true;
    }

    /**
     * Sign a list's tokens again from its current values, for lists whose
     * tokens are published and must not expire at the target.
     *
     * @throws StatusListSigningCertificateExpired, StatusListValuesOutOfRange
     */
    async renewTokens(tenantId: string, listId: string): Promise<void> {
        // Renewal of a published list: the same as a refresh on a fetch.
        await this.regenerateListTokens(tenantId, listId, "refreshed");
    }

    /**
     * Pushes a new list's first tokens and tells whether they reached the
     * publication target; registered by the publication, which depends on
     * this service.
     */
    private firstPush?: (tenantId: string, listId: string) => Promise<boolean>;

    registerFirstPush(
        push: (tenantId: string, listId: string) => Promise<boolean>,
    ): void {
        this.firstPush = push;
    }

    /**
     * Sign a new list's first tokens. A list created with URIs at the
     * publication target keeps them only when those tokens reached the
     * target: credentials must not reference an object that does not exist
     * (draft-ietf-oauth-status-list, section 8.1). Otherwise the list falls
     * back to EUDIPLO's URI. Such a list is stored without free indexes and
     * gets its free indexes only once its URI is final, so no credential names a URI
     * the list then gives up.
     */
    private async publishNewList(
        tenantId: string,
        listId: string,
        order: number[],
        trigger: StatusListPublicationTrigger,
    ): Promise<StatusListEntity> {
        const list = await this.getListById(tenantId, listId);
        if (!list.uri)
            return this.regenerateListTokens(tenantId, listId, trigger);
        await this.regenerateListTokens(tenantId, listId, trigger, false);
        if (this.firstPush && (await this.firstPush(tenantId, listId))) {
            await this.openForAllocation(tenantId, listId, order);
            return this.getListById(tenantId, listId);
        }
        this.logger.warn(
            `[${tenantId}] The first tokens of status list ${listId} could not be pushed to the publication target; the list is served from ${this.buildStatusListUri(tenantId, listId)} instead of ${list.uri}`,
        );
        const result = await this.statusListRepository.update(
            { tenantId, id: listId },
            { uri: null, cwtUri: null, jwt: null as never, cwt: null as never },
        );
        if (result.affected !== 1)
            throw new ConflictException(
                "Status list changed concurrently; retry",
            );
        await this.regenerateListTokens(tenantId, listId, trigger);
        await this.openForAllocation(tenantId, listId, order);
        return this.getListById(tenantId, listId);
    }

    /**
     * The free indexes a new list is stored with: none until its URI is
     * final ({@link publishNewList}). `stack` stays empty, see the entity.
     */
    private newListFreeIndexes(
        uris: { uri?: string | null },
        order: number[],
    ): Pick<StatusListEntity, "stack" | "allocationOrder" | "freeCount"> {
        return {
            stack: [],
            allocationOrder: uris.uri ? [] : order,
            freeCount: uris.uri ? 0 : order.length,
        };
    }

    /** Hands a new list its free indexes. */
    private async openForAllocation(
        tenantId: string,
        listId: string,
        order: number[],
    ): Promise<void> {
        await this.statusListRepository.update(
            { tenantId, id: listId },
            {
                allocationOrder: order,
                freeCount: order.length,
                version: () => "version",
            },
        );
    }

    /**
     * Generate tokens from the latest status-list snapshot, retrying when the
     * list changes while the asynchronous signing operation is in progress.
     */
    private async regenerateListTokens(
        tenantId: string,
        listId: string,
        trigger: StatusListPublicationTrigger,
        notify = true,
    ): Promise<StatusListEntity> {
        for (let attempt = 0; attempt < this.maxRetries; attempt++) {
            const entry = await this.getListById(tenantId, listId);
            if (await this.createListJWT(entry, trigger, notify)) {
                return this.getListById(tenantId, listId);
            }

            if (attempt < this.maxRetries - 1) {
                await this.delay(this.retryDelayMs * Math.pow(2, attempt));
            }
        }

        throw new ServiceUnavailableException(
            `Could not generate current tokens for status list ${listId}`,
        );
    }

    /**
     * Regenerate a list's tokens for a relying party that fetches them. A
     * list whose signing certificate chain has expired has no token that
     * could verify, so the fetch answers 503 until the key chain is rotated
     * or its certificate renewed; the log names the cause.
     */
    private async regenerateListTokensForFetch(
        tenantId: string,
        listId: string,
    ): Promise<StatusListEntity> {
        try {
            return await this.regenerateListTokens(
                tenantId,
                listId,
                "refreshed",
            );
        } catch (error) {
            if (error instanceof StatusListSigningCertificateExpired) {
                this.logger.error(
                    `[${tenantId}] Status list ${listId} cannot be published: ${error.message}`,
                );
                throw new ServiceUnavailableException(
                    `Status list ${listId} is not available at the moment`,
                );
            }
            throw error;
        }
    }

    private async signStatusListCwt(
        tenantId: string,
        keyId: string,
        certChainPem: string[],
        payload: {
            subject: string;
            issuedAt: Date;
            expirationTime?: Date;
            ttl?: number;
            statusList: StatusList;
        },
    ): Promise<Uint8Array> {
        const x5chain = certChainPem.map(
            (pem) => new Uint8Array(parseX509Certificate(pem).rawData.slice(0)),
        );
        const algorithm =
            SignatureAlgorithm[
                await this.keyChainService.getSigningAlg(tenantId, keyId)
            ];

        const cwt = new StatusListCwt({
            payload: {
                subject: payload.subject,
                issuedAt: payload.issuedAt,
                expirationTime: payload.expirationTime,
                timeToLive: payload.ttl,
                statusList: payload.statusList,
            },
            protectedHeaders: new Map<number, unknown>([
                [1, algorithm],
                [4, new TextEncoder().encode(keyId)],
                // mDOC status verification expects x5chain in protected headers.
                // RFC 9360 section 2: one certificate as a byte string, more
                // as an array of byte strings.
                [33, x5chain.length === 1 ? x5chain[0] : x5chain],
            ]),
        });

        // @owf/cose checks that the key fits the algorithm, so the public key
        // stands for the key the KMS signs with.
        const publicJwk = await this.keyChainService.getPublicKey(
            "jwk",
            tenantId,
            keyId,
        );
        return cwt.signAndEncode(
            {
                signingKey: CoseKey.fromJwk(publicJwk as never),
                algorithm,
            },
            {
                sign: async ({ toBeSigned }) =>
                    this.keyChainService.signBytes(toBeSigned, tenantId, keyId),
            },
        );
    }

    /**
     * Get all status lists for a tenant.
     * @param tenantId The ID of the tenant.
     * @returns Array of status lists.
     */
    async getLists(tenantId: string): Promise<StatusListEntity[]> {
        return this.statusListRepository.find({
            where: { tenantId },
            order: { createdAt: "ASC" },
        });
    }

    /**
     * Get all status list URIs for a tenant.
     * Used for the status list aggregation endpoint (RFC Section 9.3).
     * @param tenantId The ID of the tenant.
     * @returns Array of status list URIs.
     */
    async getStatusListUris(tenantId: string): Promise<string[]> {
        // Only the IDs: a full row carries `elements` and `allocationOrder`, one number
        // per entry, and this endpoint is polled by relying parties.
        const lists = await this.statusListRepository.find({
            select: { id: true, tenantId: true, uri: true, cwtUri: true },
            where: { tenantId },
            order: { createdAt: "ASC" },
        });
        // A list served from a publication target has a URI per format.
        return lists.flatMap((list) => {
            const uri = this.listUri(list, "jwt");
            const cwtUri = this.listUri(list, "cwt");
            return cwtUri === uri ? [uri] : [uri, cwtUri];
        });
    }

    /**
     * Get a specific status list by ID.
     * @param tenantId The ID of the tenant.
     * @param listId The ID of the status list.
     * @returns The status list entity.
     */
    async getListById(
        tenantId: string,
        listId: string,
    ): Promise<StatusListEntity> {
        return this.findListOrThrow(tenantId, listId);
    }

    /**
     * @throws NotFoundException when the tenant has no list with this ID.
     */
    async assertListExists(tenantId: string, listId: string): Promise<void> {
        await this.findListOrThrow(tenantId, listId, { id: true });
    }

    /**
     * Load a status list of the tenant, optionally only some of its columns.
     * @throws NotFoundException when the tenant has no list with this ID.
     */
    private async findListOrThrow(
        tenantId: string,
        listId: string,
        select?: FindOptionsSelect<StatusListEntity>,
    ): Promise<StatusListEntity> {
        const list = await this.statusListRepository.findOne({
            select,
            where: { id: listId, tenantId },
        });
        if (!list) {
            throw new NotFoundException(`Status list ${listId} not found`);
        }
        return list;
    }

    /**
     * Load only the cached tokens of a status list and their expiry.
     *
     * Serving a status list token does not need `elements` or `allocationOrder`, which
     * hold one number per entry (10,000 by default) and would otherwise be
     * transferred from the database and parsed on every request. The full row
     * is loaded only when the tokens have to be regenerated.
     */
    private async getCachedListTokens(
        tenantId: string,
        listId: string,
    ): Promise<Pick<StatusListEntity, "jwt" | "cwt" | "expiresAt">> {
        return this.findListOrThrow(tenantId, listId, {
            id: true,
            jwt: true,
            cwt: true,
            expiresAt: true,
        });
    }

    /**
     * Get the JWT for a specific status list.
     * @param tenantId The ID of the tenant.
     * @param listId The ID of the status list.
     * @returns The JWT for the status list.
     */
    async getListJwt(tenantId: string, listId: string): Promise<string> {
        let list = await this.getCachedListTokens(tenantId, listId);

        // Check if JWT needs regeneration (expired or missing)
        const needsRegeneration =
            !list.jwt || !list.expiresAt || list.expiresAt <= new Date();

        if (needsRegeneration) {
            list = await this.regenerateListTokensForFetch(tenantId, listId);
        }

        return list.jwt!;
    }

    /**
     * Get the CWT for a specific status list.
     * The CWT follows the same caching/freshness policy as JWT status list tokens.
     */
    async getListCwt(tenantId: string, listId: string): Promise<Uint8Array> {
        let list = await this.getCachedListTokens(tenantId, listId);

        const needsRegeneration =
            !list.jwt ||
            !list.cwt ||
            !list.expiresAt ||
            list.expiresAt <= new Date();

        if (needsRegeneration) {
            list = await this.regenerateListTokensForFetch(tenantId, listId);
        }

        return Uint8Array.from(Buffer.from(list.cwt!, "base64url"));
    }

    /**
     * Get the next free entry in the status list.
     * Automatically creates a new list if no available list is found.
     * Uses atomic batch allocation to prevent race conditions.
     * @param session The session for which to create the entry.
     * @param credentialConfigurationId The credential configuration ID.
     * @param walletUnit The wallet unit attestation that attested the holder
     * key; recorded with the entry when the configuration has
     * `revokeWithWalletUnit`
     * @param credentialExpiresAt When the credential expires, if it does;
     * the wallet unit is no longer checked after that
     * @returns The status list payload to include in the credential.
     */
    async createEntry(
        session: Session,
        credentialConfigurationId: string,
        credentialConfiguration?: StatusEntryPolicy,
        issuanceSetId?: string,
        walletUnit?: WalletUnitReference,
        credentialExpiresAt?: Date,
        keyChainId?: string,
        format: StatusListTokenFormat = "jwt",
    ): Promise<{ status: StatusClaim }> {
        // Resolve the pseudonymous subject key when the active-credential-limit
        // policy applies to this issuance; undefined means "policy off" and the
        // behaviour below is unchanged from before.
        const subjectScopedKey = await this.resolveSubjectScopedKey(
            session,
            credentialConfigurationId,
            credentialConfiguration,
        );
        const activeIssuanceSetId = subjectScopedKey
            ? issuanceSetId
            : undefined;
        if (subjectScopedKey && !activeIssuanceSetId) {
            throw new ConflictException(
                "Active credential issuance requires an access token grouping identifier",
            );
        }

        const entry = await this.retryOnConcurrency(
            () =>
                this.allocateAndClaimEntry({
                    tenantId: session.tenantId,
                    sessionId: session.id,
                    credentialConfigurationId,
                    issuanceSetId: activeIssuanceSetId,
                    subjectScopedKey,
                    reference: session.reference,
                    refreshGrantId: session.refreshGrantId,
                    keyChainId,
                    format,
                }),
            "Could not allocate status entry after maximum retries",
        );

        if (credentialConfiguration?.revokeWithWalletUnit) {
            await this.recordWalletUnit(
                session,
                credentialConfigurationId,
                entry,
                walletUnit,
                credentialExpiresAt,
            );
        }

        return {
            status: {
                status_list: {
                    idx: entry.index,
                    uri: format === "cwt" ? entry.cwtUri : entry.uri,
                },
            },
        };
    }

    /**
     * Release status entries allocated for credentials that were not
     * issued: their signing failed, or the request failed before the signed
     * credential was delivered. The entry's mapping and its wallet unit
     * links are deleted, so it is not listed, revoked or exported as a
     * credential. Its index is retired, not returned to the free indexes:
     * no index is ever in two credentials, even when a signing service
     * signed and only its answer was lost. Only entries of `session` are
     * released. Never throws; a failure is logged, and the entry then stays
     * allocated like a credential that was issued.
     */
    async releaseUnissuedEntries(
        session: Pick<Session, "tenantId" | "id">,
        entries: readonly IssuedStatusEntry[],
    ): Promise<void> {
        if (entries.length === 0) return;
        try {
            await this.dataSource.transaction(async (manager) => {
                const mappings = await manager.find(StatusMapping, {
                    where: entries.map((entry) => ({
                        tenantId: session.tenantId,
                        sessionId: session.id,
                        list: entry.uri,
                        index: entry.idx,
                    })),
                });
                if (mappings.length === 0) return;
                const walletUnits = await manager.find(CredentialWalletUnit, {
                    where: mappings.map((mapping) => ({
                        tenantId: mapping.tenantId,
                        statusListId: mapping.statusListId,
                        index: mapping.index,
                    })),
                });
                await manager.remove(walletUnits);
                await manager.remove(mappings);
            });
        } catch (error) {
            this.logger.error(
                `[${session.tenantId}] Could not release ${entries.length} status entries of session ${session.id} whose credentials were not issued; they stay allocated: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    /**
     * Record the wallet unit attestations of a new status entry, so that the
     * background check revokes the entry when either is revoked, until the
     * credential expires: the key attestation of the proof, and the wallet
     * attestation the session's token endpoint accepted (TS3 1.5 section
     * 2.4.3: "If either is revoked, the PID Provider SHALL revoke the PID").
     */
    private async recordWalletUnit(
        session: Session,
        credentialConfigurationId: string,
        entry: AllocatedStatusEntry,
        keyAttestation: WalletUnitReference | undefined,
        credentialExpiresAt: Date | undefined,
    ): Promise<void> {
        const followed: [AttestationKind, WalletUnitReference][] = [];
        if (keyAttestation) followed.push(["key", keyAttestation]);
        if (session.walletInstanceStatus)
            followed.push(["wallet", session.walletInstanceStatus]);
        if (followed.length === 0) {
            this.logger.warn(
                `[${session.tenantId}] A credential of configuration ${credentialConfigurationId} in session ${session.id} is not revoked with its wallet unit: neither a key attestation nor a wallet attestation accepted by the built-in authorization server names a status`,
            );
            return;
        }
        await this.credentialWalletUnitRepository.insert(
            followed.map(([attestationKind, reference]) => ({
                tenantId: session.tenantId,
                statusListId: entry.statusListId,
                index: entry.index,
                attestationKind,
                sessionId: session.id,
                credentialConfigurationId,
                walletUnitStatusUri: reference.statusUri ?? null,
                walletUnitStatusIdx: reference.statusIdx ?? null,
                walletUnitIdentifierListUri:
                    reference.identifierList?.uri ?? null,
                walletUnitIdentifierListId:
                    reference.identifierList?.id ?? null,
                walletUnitCertificates: reference.certificates,
                credentialExpiresAt: credentialExpiresAt ?? null,
            })),
        );
    }

    private async allocateAndClaimEntry(params: {
        tenantId: string;
        sessionId: string;
        credentialConfigurationId: string;
        issuanceSetId?: string;
        subjectScopedKey?: string;
        reference?: string | null;
        refreshGrantId?: string | null;
        keyChainId?: string;
        format?: StatusListTokenFormat;
    }): Promise<AllocatedStatusEntry> {
        const entries = await this.allocateEntries({ ...params, count: 1 });
        const entry = entries[0];
        if (!entry) {
            throw new ConflictException(
                "Failed to allocate status entry after retries",
            );
        }

        if (params.subjectScopedKey && params.issuanceSetId) {
            await this.replaceActiveIssuance({
                tenantId: params.tenantId,
                credentialConfigurationId: params.credentialConfigurationId,
                subjectScopedKey: params.subjectScopedKey,
                issuanceSetId: params.issuanceSetId,
            });
        }

        return entry;
    }

    /**
     * Resolve the pseudonymous subject key for the active-credential-limit
     * policy, or `undefined` when the policy does not apply to this issuance.
     *
     * Returns undefined when the configuration is absent, the policy is
     * disabled, status management is off (revocation needs status entries), or
     * no durable subject identity is available on the session.
     */
    private async resolveSubjectScopedKey(
        session: Session,
        credentialConfigurationId: string,
        credentialConfiguration?: StatusEntryPolicy,
    ): Promise<string | undefined> {
        const policy = credentialConfiguration?.activeCredentials;
        if (!policy?.enabled) {
            return undefined;
        }

        // Rejected when a configuration is created, imported or its policy is
        // updated; only configurations stored before that rule was enforced
        // can still get here.
        if (!credentialConfiguration?.statusManagement) {
            this.logger.warn(
                `[${session.tenantId}] activeCredentials is enabled for '${credentialConfigurationId}' but statusManagement is disabled; skipping enforcement. Enable statusManagement or disable activeCredentials for this credential configuration.`,
            );
            return undefined;
        }

        const iss = session.externalIssuer;
        const sub = session.externalSubject;
        if (!iss || !sub) {
            // No durable per-user subject for this flow (for example the
            // built-in authorization server, whose `sub` is session-scoped).
            // Enforcing on a session-scoped subject would treat every issuance
            // as a new subject, so the policy is skipped instead.
            this.logger.debug(
                `No durable subject identity for session ${session.id}; skipping active-credential enforcement.`,
            );
            return undefined;
        }

        return this.subjectKeyService.deriveSubjectKey({
            tenantId: session.tenantId,
            credentialConfigurationId,
            iss,
            sub,
        });
    }

    /**
     * Point the subject's slot at the newly issued set and revoke whatever it
     * pointed at before.
     *
     * Concurrency rests on the unique constraint over
     * (tenantId, credentialConfigurationId, subjectScopedKey) rather than on
     * locking: two simultaneous first issuances both try to insert, exactly one
     * succeeds, and the loser falls through to the update path. Updates use the
     * slot's version as a compare-and-swap so a concurrent writer cannot be
     * silently overwritten. Whichever issuance commits last owns the slot, and
     * the set it displaced is revoked — so the subject converges on a single
     * active set either way.
     */
    private async replaceActiveIssuance(params: {
        tenantId: string;
        credentialConfigurationId: string;
        subjectScopedKey: string;
        issuanceSetId: string;
    }): Promise<void> {
        let previousIssuanceSetId: string | null = null;

        for (let attempt = 0; attempt < this.maxRetries; attempt++) {
            const existing = await this.activeCredentialSlotRepository.findOne({
                where: {
                    tenantId: params.tenantId,
                    credentialConfigurationId: params.credentialConfigurationId,
                    subjectScopedKey: params.subjectScopedKey,
                },
            });

            if (!existing) {
                try {
                    await this.activeCredentialSlotRepository.insert({
                        tenantId: params.tenantId,
                        credentialConfigurationId:
                            params.credentialConfigurationId,
                        subjectScopedKey: params.subjectScopedKey,
                        issuanceSetId: params.issuanceSetId,
                    });
                    // First issuance for this subject: nothing to revoke.
                    return;
                } catch (error) {
                    if (this.isUniqueViolation(error)) {
                        // Another issuance created the slot first; re-read and
                        // take the update path.
                        continue;
                    }
                    throw error;
                }
            }

            // More than one credential can be issued with the same access token
            // (for example, successive batch requests). They are one issuance
            // set, not replacements for one another.
            if (existing.issuanceSetId === params.issuanceSetId) {
                return;
            }

            const updateResult =
                await this.activeCredentialSlotRepository.update(
                    {
                        id: existing.id,
                        version: existing.version,
                    },
                    {
                        issuanceSetId: params.issuanceSetId,
                        version: () => "version + 1",
                    },
                );

            if (updateResult.affected === 0) {
                // Someone else advanced the slot between our read and write.
                await this.delay(this.retryDelayMs * Math.pow(2, attempt));
                continue;
            }

            previousIssuanceSetId = existing.issuanceSetId ?? null;
            break;
        }

        if (!previousIssuanceSetId) {
            return;
        }

        await this.revokeIssuanceSet(
            params.tenantId,
            params.credentialConfigurationId,
            previousIssuanceSetId,
        );
    }

    /**
     * Revoke every status entry belonging to one issuance set.
     *
     * Failures here leave the newly issued credential valid and the displaced
     * entries untouched, which is the safe direction: a stale credential that
     * outlives its replacement is recoverable, revoking a credential the holder
     * never replaced is not.
     */
    private async revokeIssuanceSet(
        tenantId: string,
        credentialConfigurationId: string,
        issuanceSetId: string,
    ): Promise<void> {
        const entries = await this.statusMappingRepository.findBy({
            tenantId,
            credentialConfigurationId,
            issuanceSetId,
        });

        await this.setEntries(
            tenantId,
            entries,
            STATUS_REVOKED,
            automaticStatusChange("active_credentials"),
        );
    }

    /**
     * Whether an error is a database unique-constraint violation.
     * Matched by driver error code where available, falling back to the
     * constraint name for drivers that only surface a message.
     */
    private isUniqueViolation(error: unknown): boolean {
        if (!(error instanceof Error)) {
            return false;
        }
        const code = (error as { code?: string }).code;
        return (
            code === "23505" || // PostgreSQL unique_violation
            code === "SQLITE_CONSTRAINT_UNIQUE" ||
            code === "SQLITE_CONSTRAINT" ||
            error.message.includes("UQ_active_credential_slot_subject")
        );
    }

    /**
     * Allocate one or more status list entries atomically.
     * All entries for a single credential are allocated in one transaction,
     * ensuring consistency and preventing partial allocations.
     *
     * @param options Allocation request parameters
     * @returns Array of allocated entries
     */
    private async allocateEntries(
        options: EntryAllocationOptions,
    ): Promise<AllocatedStatusEntry[]> {
        const { entries, shouldCreateList } = await this.runSerialized(() =>
            this.allocateEntriesTransaction(options),
        );
        if (entries) {
            return entries;
        }
        if (!shouldCreateList) {
            throw new ConflictException(
                "No status list available for allocation",
            );
        }
        return this.createListAndAllocateEntries(options);
    }

    /**
     * The transactional part of {@link allocateEntries}, kept separate so it
     * can be serialised as a unit. Creating a new list happens outside the
     * transaction, so it is reported back to the caller rather than done here.
     */
    private async allocateEntriesTransaction(
        options: EntryAllocationOptions,
    ): Promise<{
        entries?: AllocatedStatusEntry[];
        shouldCreateList: boolean;
    }> {
        const queryRunner = this.dataSource.createQueryRunner();
        let shouldCreateList = false;

        try {
            await queryRunner.connect();
            await queryRunner.startTransaction();

            const manager = queryRunner.manager;
            const list = await this.findAvailableListForAllocation(
                manager,
                options,
            );

            if (!list) {
                await queryRunner.commitTransaction();
                shouldCreateList = true;
            } else {
                const entries = await this.allocateFromList(
                    manager,
                    list.list,
                    list.where,
                    list.freeCount,
                    options,
                );
                await queryRunner.commitTransaction();
                return { entries, shouldCreateList: false };
            }
        } catch (error) {
            await this.safeRollback(queryRunner);

            if (this.isRetryableConcurrencyError(error)) {
                throw new ConflictException(
                    "Status list index allocation conflict - please retry",
                );
            }

            throw error;
        } finally {
            await queryRunner.release();
        }

        return { shouldCreateList };
    }

    /**
     * Find a list with enough free indexes for the allocation and, where the
     * driver supports it, lock its row until the transaction ends.
     *
     * Allocation takes the last free indexes of one list and lowers its
     * `freeCount`, so concurrent issuances all compete for the same row. With
     * the row locked (`SELECT ... FOR UPDATE` on PostgreSQL) they wait for
     * each other and each one reads the count the previous one committed,
     * instead of failing a version check
     * and running out of retries under load. Lists are tried in creation
     * order (then by ID), dedicated before shared, so two transactions never
     * lock rows in opposite order.
     *
     * SQLite has no row locks. There, allocations are serialised within the
     * process ({@link runSerialized}), and SQLite itself refuses the write of
     * a transaction whose read was overtaken by another connection.
     *
     * The returned `where` includes the list's binding, so the count write
     * fails (and the allocation is retried) when the list was bound to
     * another credential configuration in the meantime.
     */
    private async findAvailableListForAllocation(
        manager: EntityManager,
        options: EntryAllocationOptions,
    ): Promise<
        | {
              list: StatusListEntity;
              where: FindOptionsWhere<StatusListEntity>;
              freeCount: number;
          }
        | undefined
    > {
        // Allocation reads and writes `freeCount` only. `allocationOrder`,
        // `elements` and the cached tokens hold one number per entry or
        // more, so they are not transferred and parsed on every issuance.
        const select = {
            id: true,
            tenantId: true,
            freeCount: true,
            uri: true,
            cwtUri: true,
        } as const;
        const lockRows = this.supportsConcurrentTransactions();
        // No count: written by an earlier release, counted when chosen.
        const mayFit = (list: StatusListEntity) =>
            list.freeCount === null || list.freeCount >= options.count;

        const candidateFilters = [
            { credentialConfigurationId: options.credentialConfigurationId },
            { credentialConfigurationId: IsNull() },
        ];
        for (const filter of candidateFilters) {
            const lists = await manager.find(StatusListEntity, {
                select,
                where: { tenantId: options.tenantId, ...filter },
                // `id` breaks ties, so every transaction locks in one order.
                order: { createdAt: "ASC", id: "ASC" },
            });
            for (const list of lists.filter(mayFit)) {
                const where = {
                    id: list.id,
                    tenantId: options.tenantId,
                    ...filter,
                };
                // Read again under the lock: another allocation may have
                // taken the last free indexes, or the list may have been
                // bound elsewhere, since the read above.
                let chosen = lockRows
                    ? await manager.findOne(StatusListEntity, {
                          select,
                          where,
                          lock: { mode: "pessimistic_write" },
                      })
                    : list;
                if (chosen?.freeCount === null) {
                    await this.adoptEarlierReleaseList(manager, where);
                    chosen = await manager.findOne(StatusListEntity, {
                        select,
                        where,
                    });
                }
                if (
                    chosen &&
                    chosen.freeCount !== null &&
                    chosen.freeCount >= options.count
                ) {
                    return { list: chosen, where, freeCount: chosen.freeCount };
                }
            }
        }
        return undefined;
    }

    private async allocateFromList(
        manager: EntityManager,
        list: StatusListEntity,
        where: FindOptionsWhere<StatusListEntity>,
        freeCount: number,
        options: EntryAllocationOptions,
    ): Promise<AllocatedStatusEntry[]> {
        const allocatedIndices = await this.readFreeIndexes(
            manager,
            where,
            freeCount,
            options.count,
        );
        // Only `freeCount` is written, and `version` is kept as it is: the version
        // guards the values and the cached tokens built from them, which an
        // allocation does not change. Bumping it made every issuance fail
        // concurrent revocations and discard freshly signed tokens. TypeORM
        // increments a version column on every update unless the update sets
        // it, hence the explicit no-op.
        const updateResult = await manager.update(StatusListEntity, where, {
            freeCount: freeCount - options.count,
            version: () => "version",
        });
        if (updateResult.affected === 0) {
            // Deleted or bound to another configuration since it was read;
            // the retry picks another list.
            throw new ConflictException(
                "Status list changed during allocation",
            );
        }

        const uri = this.listUri(list, "jwt");
        const cwtUri = this.listUri(list, "cwt");
        const issuedAt = new Date();
        await manager.insert(
            StatusMapping,
            allocatedIndices.map((index) => ({
                tenantId: options.tenantId,
                sessionId: options.sessionId,
                statusListId: list.id,
                index,
                // The URI the credential carries (status changes report it).
                list: options.format === "cwt" ? cwtUri : uri,
                credentialConfigurationId: options.credentialConfigurationId,
                issuanceSetId: options.issuanceSetId ?? null,
                reference: options.reference ?? null,
                refreshGrantId: options.refreshGrantId ?? null,
                keyChainId: options.keyChainId ?? null,
                issuedAt,
            })),
        );
        return allocatedIndices.map((index) => ({
            statusListId: list.id,
            index,
            uri,
            cwtUri,
        }));
    }

    /**
     * Read the last `count` free indexes of a list, the last one first. The
     * database picks them out of `allocationOrder`, so the array (one number
     * per entry of the list) is neither transferred nor written back for an
     * issuance.
     */
    private async readFreeIndexes(
        manager: EntityManager,
        where: FindOptionsWhere<StatusListEntity>,
        freeCount: number,
        count: number,
    ): Promise<number[]> {
        const positions = Array.from(
            { length: count },
            (_, taken) => freeCount - 1 - taken,
        );
        const order = manager.connection.driver.escape("allocationOrder");
        // The positions are integers computed above, never input. Each
        // database has its own syntax for one element of a JSON array.
        const element =
            manager.connection.driver.options.type === "postgres"
                ? (position: number) => `${order}->>${position}`
                : (position: number) =>
                      `json_extract(${order}, '$[${position}]')`;
        const query = manager
            .createQueryBuilder()
            .from(StatusListEntity, "list")
            .where(where);
        for (const [n, position] of positions.entries()) {
            query.addSelect(element(position), `index${n}`);
        }
        const row = await query.getRawOne<Record<string, unknown>>();
        if (!row) {
            // Deleted or bound to another configuration since it was read;
            // the retry picks another list.
            throw new ConflictException(
                "Status list changed during allocation",
            );
        }
        return positions.map((position, n) => {
            const value = row[`index${n}`];
            const index = Number(value);
            if (value == null || value === "" || !Number.isInteger(index)) {
                throw new Error(
                    `Status list has no free index at position ${position}`,
                );
            }
            return index;
        });
    }

    /**
     * Take over a list that an instance of an earlier release wrote: move
     * its free indexes from `stack` to `allocationOrder` and count them.
     *
     * That release keeps exactly the free indexes in `stack` and takes one
     * by writing the shorter array. The migration empties `stack` of every
     * list, so such an instance, still running during a rolling update,
     * finds no free index and creates a list of its own. With `stack` empty
     * afterwards, it does not take from this list again.
     */
    private async adoptEarlierReleaseList(
        manager: EntityManager,
        where: FindOptionsWhere<StatusListEntity>,
    ): Promise<void> {
        const stack = manager.connection.driver.escape("stack");
        await manager.update(
            StatusListEntity,
            { ...where, freeCount: IsNull() },
            {
                allocationOrder: () => stack,
                freeCount: () => `json_array_length(${stack})`,
                stack: () => "'[]'",
                version: () => "version",
            },
        );
    }

    private async createListAndAllocateEntries(
        options: EntryAllocationOptions,
    ): Promise<AllocatedStatusEntry[]> {
        // A list another request of the tenant is creating serves this one
        // too: wait for it instead of creating a second list.
        const running = this.listCreations.get(options.tenantId);
        if (running) {
            await running.done.catch(() => undefined);
            const { entries } = await this.runSerialized(() =>
                this.allocateEntriesTransaction(options),
            );
            if (entries) return entries;
        }
        // Only the insert and the allocation take the write queue: signing
        // and the first push of the new list (publishNewList) must not hold
        // up the allocations and status changes of other tenants.
        const creation = (async () => {
            const created = await this.runSerialized(() =>
                this.insertNewList(options.tenantId),
            );
            return this.publishNewList(
                options.tenantId,
                created.id,
                created.order,
                "created",
            );
        })();
        // An entry of its own, so a later creation's entry is never removed.
        const entry = { done: creation };
        this.listCreations.set(options.tenantId, entry);
        let newList: StatusListEntity;
        try {
            newList = await creation;
        } finally {
            if (this.listCreations.get(options.tenantId) === entry)
                this.listCreations.delete(options.tenantId);
        }
        if ((newList.freeCount ?? 0) < options.count) {
            throw new ConflictException(
                "Status list capacity is smaller than the requested allocation",
            );
        }

        const { entries } = await this.runSerialized(() =>
            this.allocateEntriesTransaction(options),
        );
        if (!entries) {
            throw new ConflictException(
                "No status list available after creating a new list",
            );
        }

        return entries;
    }

    private async retryOnConcurrency<T>(
        operation: () => Promise<T>,
        unavailableMessage: string,
    ): Promise<T> {
        for (let attempt = 0; attempt < this.maxRetries; attempt++) {
            try {
                return await operation();
            } catch (error) {
                if (!this.isRetryableConcurrencyError(error)) {
                    throw error;
                }
                if (attempt < this.maxRetries - 1) {
                    await this.delay(this.retryDelayMs * Math.pow(2, attempt));
                }
            }
        }

        throw new ServiceUnavailableException(unavailableMessage);
    }

    /**
     * Whether the configured driver can run transactions from more than one
     * query runner at a time.
     *
     * TypeORM's SQLite drivers hand every query runner the same underlying
     * connection — `connect()` returns `driver.databaseConnection` — while
     * `isTransactionActive` and `transactionDepth` are per-runner fields. Two
     * runners therefore each believe they are at depth 0 and both issue
     * `BEGIN TRANSACTION` against one connection, which SQLite rejects. The
     * failure then surfaces from the rollback in the catch block, because the
     * per-runner flag says a transaction is active while the connection's real
     * transaction has already been committed or rolled back by the other
     * runner.
     */
    private supportsConcurrentTransactions(): boolean {
        return this.dataSource.driver.options.type !== "better-sqlite3";
    }

    /**
     * Run a write transaction, serialising it against other writes when the
     * driver cannot handle concurrent transactions.
     *
     * On PostgreSQL this is a straight pass-through and transactions run
     * concurrently as before. On SQLite the operations are chained so only one
     * transaction is open at a time, which is what the single shared
     * connection can actually support.
     *
     * This is deliberately not the integrity mechanism: correctness across
     * processes and instances rests on the version checks of value and token
     * writes, on SQLite refusing a write whose read was overtaken (allocation
     * has no version check, see {@link findAvailableListForAllocation}) and on
     * the unique `(tenantId, statusListId, index)` constraint. Serialising only prevents a
     * single process from attempting something the driver cannot do.
     */
    private runSerialized<T>(operation: () => Promise<T>): Promise<T> {
        if (this.supportsConcurrentTransactions()) {
            return operation();
        }

        const result = this.writeQueue.then(operation, operation);
        // Keep the chain alive regardless of whether this operation settles
        // successfully, so one failure cannot stall every later write.
        this.writeQueue = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    }

    /**
     * Roll back a transaction without letting the rollback itself mask the
     * error that caused it.
     *
     * `queryRunner.isTransactionActive` reflects per-runner state, so it can be
     * true while the shared connection has no open transaction. Attempting the
     * rollback anyway raises "cannot rollback - no transaction is active",
     * which would replace the original failure with a misleading one.
     */
    private async safeRollback(queryRunner: QueryRunner): Promise<void> {
        if (!queryRunner.isTransactionActive) {
            return;
        }

        try {
            await queryRunner.rollbackTransaction();
        } catch (rollbackError) {
            this.logger.debug(
                `Rollback skipped: ${
                    rollbackError instanceof Error
                        ? rollbackError.message
                        : String(rollbackError)
                }`,
            );
        }
    }

    /**
     * Helper function to introduce a delay for retry logic.
     */
    private delay(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    private isRetryableConcurrencyError(error: unknown): boolean {
        if (error instanceof ConflictException) {
            return true;
        }

        if (!(error instanceof Error)) {
            return false;
        }

        const databaseError = error as Error & {
            code?: string;
            driverError?: { code?: string };
        };
        const code = databaseError.driverError?.code ?? databaseError.code;
        if (
            code &&
            [
                "23505",
                "40001",
                "40P01",
                "SQLITE_BUSY",
                "SQLITE_BUSY_SNAPSHOT",
                "SQLITE_LOCKED",
            ].includes(code)
        ) {
            return true;
        }

        const message = error.message.toLowerCase();
        return (
            message.includes("version") ||
            message.includes("unique constraint") ||
            message.includes("database is locked")
        );
    }

    /**
     * Update the value of an entry in a specific status list.
     * Uses optimistic locking to ensure atomic updates and prevent lost writes.
     * JWT regeneration depends on the tenant's `immediateUpdate` setting:
     * - If true: JWT is regenerated immediately (after transaction commits)
     * - If false (default): JWT is only regenerated on next request when TTL expires
     * @param listId The ID of the status list.
     * @param index The index in the status list.
     * @param value The new status value.
     * @param tenantId The tenant ID.
     */
    private async setEntry(
        listId: string,
        index: number,
        value: number,
        tenantId: string,
        context: StatusChangeContext,
    ): Promise<{ previousStatus?: number; publishedAt?: Date }> {
        for (let attempt = 0; attempt < this.maxRetries; attempt++) {
            try {
                return await this.setEntryWithRetry(
                    listId,
                    index,
                    value,
                    tenantId,
                    context,
                );
            } catch (error) {
                if (this.isRetryableConcurrencyError(error)) {
                    if (attempt < this.maxRetries - 1) {
                        await this.delay(
                            this.retryDelayMs * Math.pow(2, attempt),
                        );
                        continue;
                    }
                    break;
                }
                throw error;
            }
        }

        throw new ServiceUnavailableException(
            "Could not update status entry after maximum retries",
        );
    }

    /**
     * Internal method that performs a single attempt to update an entry.
     */
    private async setEntryWithRetry(
        listId: string,
        index: number,
        value: number,
        tenantId: string,
        context: StatusChangeContext,
    ): Promise<{ previousStatus?: number; publishedAt?: Date }> {
        const previousStatus = await this.runSerialized(() =>
            this.setEntryTransaction(listId, index, value, tenantId, context),
        );

        const effectiveConfig =
            await this.statusListConfigService.getEffectiveConfig(tenantId);
        const published =
            effectiveConfig.immediateUpdate &&
            (await this.regenerateListTokensAfterUpdate(tenantId, listId));
        return {
            previousStatus,
            publishedAt: published ? new Date() : undefined,
        };
    }

    /**
     * Regenerate a list's tokens after a committed status update.
     *
     * A list that still stores values written before status values were
     * checked against its bits cannot be published until those entries are
     * corrected ({@link createListJWT} logs them). The update itself is stored
     * by then, so it is not reported as failed: that would also break the
     * updates an operator makes to correct those entries one by one.
     *
     * The same holds for a list whose signing certificate chain has expired:
     * the update is stored, and the tokens are signed again on the first
     * fetch after the key chain is rotated or its certificate renewed.
     */
    private async regenerateListTokensAfterUpdate(
        tenantId: string,
        listId: string,
    ): Promise<boolean> {
        try {
            await this.regenerateListTokens(tenantId, listId, "status_changed");
            return true;
        } catch (error) {
            if (error instanceof StatusListSigningCertificateExpired) {
                this.logger.error(
                    `[${tenantId}] Status list ${listId} was updated but cannot be published: ${error.message}`,
                );
                return false;
            }
            if (!(error instanceof StatusListValuesOutOfRange)) {
                throw error;
            }
            return false;
        }
    }

    /**
     * The transactional part of {@link setEntryWithRetry}, separated so it can
     * be serialised as a unit. Token regeneration deliberately happens after
     * the transaction commits, so signing never runs inside it.
     */
    private async setEntryTransaction(
        listId: string,
        index: number,
        value: number,
        tenantId: string,
        context: StatusChangeContext,
    ): Promise<number | undefined> {
        const queryRunner = this.dataSource.createQueryRunner();
        let previousStatus: number | undefined;
        let changes: StatusChangeEvidence[] = [];

        try {
            await queryRunner.connect();
            await queryRunner.startTransaction();

            const manager = queryRunner.manager;

            const entry = await manager.findOne(StatusListEntity, {
                where: { id: listId, tenantId },
            });

            if (!entry) {
                throw new NotFoundException(
                    `Status list ${listId} not found for tenant ${tenantId}`,
                );
            }

            // Every write path ends here, so a value wider than the list's
            // bits can never be stored, whichever caller asked for it.
            this.assertValueFitsLists(value, [entry]);
            // Checked again here, where the read is part of the versioned
            // write; a domain error so the concurrency retry does not retry it.
            assertStatusTransitionAllowed(entry.elements[index] ?? 0, value);

            // Modify the elements array
            const updatedElements = [...entry.elements];
            updatedElements[index] = value;

            // Perform atomic update with version check
            const updateResult = await manager.update(
                StatusListEntity,
                {
                    id: listId,
                    tenantId,
                    version: entry.version,
                },
                {
                    elements: updatedElements,
                    version: () => "version + 1",
                },
            );

            if (updateResult.affected === 0) {
                // Version mismatch - another transaction modified the list
                throw new ConflictException(
                    "Status list version changed concurrently",
                );
            }

            if ((entry.elements[index] ?? 0) !== value) {
                previousStatus = entry.elements[index] ?? 0;
                await manager.update(
                    StatusMapping,
                    { tenantId, statusListId: listId, index },
                    statusChangeColumns(context, new Date(), value),
                );
                changes = await this.statusChangeEvidence(
                    manager,
                    tenantId,
                    listId,
                    // The versioned write above incremented it.
                    entry.version + 1,
                    [index],
                    () => entry.elements[index] ?? 0,
                    value,
                );
            }

            await queryRunner.commitTransaction();
        } catch (error) {
            await this.safeRollback(queryRunner);
            throw error;
        } finally {
            await queryRunner.release();
        }

        await this.recordStatusChanges(tenantId, changes, context);
        return previousStatus;
    }

    /**
     * The current status of every credential issued in a session, ordered by
     * credential configuration, status list and index. Empty when the session
     * holds no status entries, for example a presentation session or an
     * issuance whose credentials carry no status.
     * @param tenantId The tenant ID.
     * @param sessionId The session ID.
     */
    async getSessionStatus(
        tenantId: string,
        sessionId: string,
    ): Promise<CredentialStatusDto[]> {
        const entries = await this.statusMappingRepository.find({
            select: {
                statusListId: true,
                index: true,
                credentialConfigurationId: true,
                statusUpdatedAt: true,
                statusReason: true,
                statusComment: true,
                statusCause: true,
                statusChangedByType: true,
                statusChangedById: true,
                statusChangedByDisplay: true,
                bulkRevocationId: true,
            },
            where: { tenantId, sessionId },
            order: {
                credentialConfigurationId: "ASC",
                statusListId: "ASC",
                index: "ASC",
            },
        });
        if (entries.length === 0) {
            return [];
        }
        const lists = await this.statusListRepository.find({
            select: { id: true, bits: true, elements: true },
            where: {
                tenantId,
                id: In([
                    ...new Set(entries.map((entry) => entry.statusListId)),
                ]),
            },
        });
        const listsById = new Map(lists.map((list) => [list.id, list]));
        return entries.flatMap((entry) => {
            // Mappings are deleted with their list, so a missing list only
            // shows up when the list is deleted while this read runs.
            const list = listsById.get(entry.statusListId);
            if (!list) return [];
            return [
                {
                    credentialConfigurationId: entry.credentialConfigurationId,
                    statusListId: entry.statusListId,
                    index: entry.index,
                    status: list.elements[entry.index] ?? 0,
                    bits: list.bits,
                    statusUpdatedAt: entry.statusUpdatedAt?.toISOString(),
                    ...statusChangeOf(entry),
                },
            ];
        });
    }

    /**
     * @throws BadRequestException when `reason` is not one of
     * `STATUS_CHANGE_REASONS`
     */
    assertStatusChangeReason(reason: string | undefined): void {
        if (
            reason !== undefined &&
            !this.settings.statusChangeReasons.includes(reason)
        ) {
            throw new BadRequestException(
                `Unknown reason "${reason}"; allowed are: ${this.settings.statusChangeReasons.join(", ")}`,
            );
        }
    }

    /**
     * Update the status of a session and its credential configuration.
     * @param value The status update DTO.
     * @param tenantId The tenant ID.
     * @param allowedCredentialConfigurationIds The credential configurations
     * the caller is limited to (`allowedIssuanceConfigs`); none (null) is no
     * limit, an empty list allows no configuration. Decided by the status
     * entries, which outlive their session, so a limited client still
     * revokes after session cleanup.
     * @throws BadRequestException when the status does not fit one of the
     * session's status lists; no entry is changed then.
     * @throws ConflictException when no entry matches, or one of them is of a
     * configuration outside the limit; no entry is changed then.
     */
    async updateStatus(
        value: Omit<StatusUpdateDto, "reason" | "comment">,
        tenantId: string,
        allowedCredentialConfigurationIds: ConfigAllowList | undefined,
        context: StatusChangeContext,
    ): Promise<StatusChangeResult> {
        this.assertStatusChangeReason(context.reason);
        const entries = await this.statusMappingRepository.findBy({
            tenantId,
            sessionId: value.sessionId,
            // TypeORM rejects undefined where values; without a configuration
            // every credential of the session is updated.
            ...(value.credentialConfigurationId !== undefined && {
                credentialConfigurationId: value.credentialConfigurationId,
            }),
        });
        // Entries outside the caller's limit answer like missing ones.
        const outsideLimit = entries.some(
            (entry) =>
                !configAllowListAllows(
                    allowedCredentialConfigurationIds,
                    entry.credentialConfigurationId,
                ),
        );
        if (entries.length === 0 || outsideLimit) {
            throw new ConflictException(
                `No status mapping found for session ${value.sessionId} and credential configuration ${value.credentialConfigurationId}`,
            );
        }
        return this.setEntries(tenantId, entries, value.status, context);
    }

    /**
     * Update the status of every credential issued for offers with the given
     * `reference`, optionally only those of one credential configuration.
     * Entries record the reference at issuance, so this also finds the
     * credentials of deleted sessions; for entries issued before the
     * reference was recorded, the sessions that still exist (`sessionIds`)
     * are searched as well.
     * @param sessionIds The existing sessions of the tenant with the
     * reference, at most one more than {@link MAX_ENTRIES_PER_REQUEST}
     * @throws ConflictException like {@link updateStatus}, and when the
     * reference covers more than {@link MAX_ENTRIES_PER_REQUEST} sessions or
     * credentials; no entry is changed then.
     */
    async updateStatusByReference(
        value: {
            reference: string;
            credentialConfigurationId?: string;
            status: number;
        },
        sessionIds: readonly string[],
        tenantId: string,
        allowedCredentialConfigurationIds: ConfigAllowList | undefined,
        context: StatusChangeContext,
    ): Promise<StatusChangeResult> {
        this.assertStatusChangeReason(context.reason);
        const configurationText =
            value.credentialConfigurationId === undefined
                ? ""
                : ` and credential configuration ${value.credentialConfigurationId}`;
        // A client limited to some configurations gets one answer for both
        // refusals, so it cannot tell how many credentials of other
        // configurations a reference covers.
        const limited = isConfigAllowListLimited(
            allowedCredentialConfigurationIds,
        );
        const notFound = new ConflictException(
            limited
                ? `No status mapping found for reference ${value.reference}${configurationText} within the client's configurations, or more than ${MAX_ENTRIES_PER_REQUEST} credentials, more than a single request changes`
                : `No status mapping found for reference ${value.reference}${configurationText}`,
        );
        const tooMany = limited
            ? notFound
            : new ConflictException(
                  `The reference ${value.reference} covers more than ${MAX_ENTRIES_PER_REQUEST} credentials, more than a single request changes; revoke them with a bulk revocation`,
              );
        // Every session holds at least one credential.
        if (sessionIds.length > MAX_ENTRIES_PER_REQUEST) throw tooMany;
        const configuration =
            value.credentialConfigurationId !== undefined
                ? { credentialConfigurationId: value.credentialConfigurationId }
                : {};
        // At most one entry more than a request changes is read, so a
        // reference covering many credentials is refused without loading them.
        const limit = MAX_ENTRIES_PER_REQUEST + 1;
        const byReference = await this.statusMappingRepository.find({
            where: {
                tenantId,
                reference: value.reference,
                ...configuration,
            },
            take: limit,
        });
        const bySession: StatusMapping[] = [];
        for (
            let start = 0;
            start < sessionIds.length &&
            byReference.length + bySession.length < limit;
            start += MAPPING_LOOKUP_CHUNK_SIZE
        ) {
            bySession.push(
                ...(await this.statusMappingRepository.find({
                    where: {
                        tenantId,
                        sessionId: In(
                            sessionIds.slice(
                                start,
                                start + MAPPING_LOOKUP_CHUNK_SIZE,
                            ),
                        ),
                        ...configuration,
                    },
                    take: limit,
                })),
            );
        }
        const entries = [
            ...new Map(
                [...byReference, ...bySession].map((entry) => [
                    `${entry.statusListId}:${entry.index}`,
                    entry,
                ]),
            ).values(),
        ];
        const outsideLimit = entries.some(
            (entry) =>
                !configAllowListAllows(
                    allowedCredentialConfigurationIds,
                    entry.credentialConfigurationId,
                ),
        );
        if (entries.length === 0 || outsideLimit) throw notFound;
        if (entries.length > MAX_ENTRIES_PER_REQUEST) throw tooMany;
        return this.setEntries(tenantId, entries, value.status, context);
    }

    /**
     * The current non-zero values of the status entries issued under a
     * sealed refresh grant (`refreshTokenClaims: "token"`) that a change
     * other than a renewal left revoked or suspended (`holdsRefreshGrant`),
     * for the check a refresh makes. Entries of lists that no longer exist
     * are left out.
     */
    async refreshGrantStatuses(
        tenantId: string,
        refreshGrantId: string,
    ): Promise<number[]> {
        return this.statusesHoldingRefresh({ tenantId, refreshGrantId });
    }

    /**
     * The same for the status entries issued in one issuance session, for
     * the check a refresh makes whose token carries no claims
     * (`refreshTokenClaims: "session"`).
     *
     * `holdsRefreshGrant` is recorded since 11.3.0. An entry changed before
     * that counts by the cause of its last change, recorded since 11.0.0; a
     * change older than that has no cause and is not counted, as it cannot
     * be told from a renewal.
     */
    async sessionRefreshStatuses(
        tenantId: string,
        sessionId: string,
    ): Promise<number[]> {
        return this.statusesHoldingRefresh({ tenantId, sessionId }, [
            {
                tenantId,
                sessionId,
                holdsRefreshGrant: IsNull(),
                statusCause: Not(In([...RENEWAL_STATUS_CHANGE_CAUSES])),
            },
        ]);
    }

    private async statusesHoldingRefresh(
        of:
            | { tenantId: string; refreshGrantId: string }
            | { tenantId: string; sessionId: string },
        older: FindOptionsWhere<StatusMapping>[] = [],
    ): Promise<number[]> {
        // Only entries a change other than a renewal left revoked or
        // suspended, so a refresh does not read every batch it renewed.
        const entries = await this.statusMappingRepository.find({
            select: { statusListId: true, index: true },
            where: [{ ...of, holdsRefreshGrant: true }, ...older],
        });
        const values = await this.currentValues(of.tenantId, entries);
        return entries.flatMap((entry) => {
            const status = values.get(`${entry.statusListId}:${entry.index}`);
            return status === undefined || status === STATUS_VALID
                ? []
                : [status];
        });
    }

    /**
     * The current values of the given entries of a tenant's status lists,
     * keyed by `<statusListId>:<index>`. Entries of lists that no longer
     * exist are left out.
     */
    async currentValues(
        tenantId: string,
        entries: readonly StatusEntryRef[],
    ): Promise<Map<string, number>> {
        const listIds = [...new Set(entries.map((e) => e.statusListId))];
        const values = new Map<string, number>();
        if (listIds.length === 0) return values;
        const lists = await this.statusListRepository.find({
            select: { id: true, tenantId: true, elements: true },
            where: { tenantId, id: In(listIds) },
        });
        const elementsById = new Map(
            lists.map((list) => [list.id, list.elements]),
        );
        for (const entry of entries) {
            const elements = elementsById.get(entry.statusListId);
            if (elements) {
                values.set(
                    `${entry.statusListId}:${entry.index}`,
                    elements[entry.index] ?? 0,
                );
            }
        }
        return values;
    }

    /**
     * Revoke the given entries of a tenant's status lists. Entries that are
     * already revoked are left as they are.
     * @returns The entries this call revoked
     */
    async revokeEntries(
        tenantId: string,
        entries: readonly StatusEntryRef[],
        context: StatusChangeContext = automaticStatusChange(
            "wallet_unit_revoked",
        ),
    ): Promise<StatusEntryRef[]> {
        const values = await this.currentValues(tenantId, entries);
        const toRevoke = entries.filter((entry) => {
            const value = values.get(`${entry.statusListId}:${entry.index}`);
            return value !== undefined && value !== STATUS_REVOKED;
        });
        await this.setEntries(tenantId, toRevoke, STATUS_REVOKED, context);
        return toRevoke;
    }

    /**
     * Revoke every status entry a tenant allocated for one credential
     * configuration, in all of the tenant's lists. Entries of other
     * configurations that share a list are left as they are, and so are
     * entries that are already revoked.
     *
     * The work is done one list at a time: one versioned write of the list's
     * elements and one publication of the list (when the tenant publishes on
     * every update), however many entries of the list are revoked. Lists
     * already done stay revoked when a later list fails, so calling this
     * again after a failure finishes the job.
     * @returns The number of entries this call revoked
     */
    async revokeCredentialConfigurationEntries(
        tenantId: string,
        credentialConfigurationId: string,
    ): Promise<number> {
        const lists: { statusListId: string }[] =
            await this.statusMappingRepository
                .createQueryBuilder("mapping")
                .select("mapping.statusListId", "statusListId")
                .distinct(true)
                .where("mapping.tenantId = :tenantId", { tenantId })
                .andWhere(
                    "mapping.credentialConfigurationId = :credentialConfigurationId",
                    { credentialConfigurationId },
                )
                .orderBy("mapping.statusListId", "ASC")
                .getRawMany();
        let revoked = 0;
        for (const { statusListId } of lists) {
            const mappings = await this.statusMappingRepository.find({
                select: { index: true },
                where: { tenantId, credentialConfigurationId, statusListId },
            });
            const result = await this.revokeListEntries(
                tenantId,
                statusListId,
                mappings.map((mapping) => mapping.index),
                automaticStatusChange("disclosure_policy_changed"),
            );
            revoked += result.revoked;
        }
        return revoked;
    }

    /**
     * Revoke the given indexes of one of the tenant's lists in a single
     * versioned write, retried on concurrent changes of the list, then
     * publish the list once. Indexes already revoked are left as they are,
     * so calling this again changes nothing. Used per list by the
     * disclosure-policy revocation and by bulk revocation jobs.
     * @returns The number of indexes that were not revoked before
     */
    async revokeListEntries(
        tenantId: string,
        listId: string,
        indexes: readonly number[],
        context: StatusChangeContext,
    ): Promise<{ revoked: number; published: boolean }> {
        const changedAt = new Date();
        const changed = await this.retryOnConcurrency(
            () =>
                this.runSerialized(() =>
                    this.revokeListIndexesTransaction(
                        tenantId,
                        listId,
                        indexes,
                        context,
                        changedAt,
                    ),
                ),
            "Could not update status entries after maximum retries",
        );
        // Published even when nothing changed: a repeated call after the
        // publication failed has nothing left to revoke, but must still
        // publish what the earlier call stored.
        const effectiveConfig =
            await this.statusListConfigService.getEffectiveConfig(tenantId);
        const published =
            effectiveConfig.immediateUpdate &&
            (await this.regenerateListTokensAfterUpdate(tenantId, listId));
        await this.reportChanges(
            tenantId,
            changed,
            STATUS_REVOKED,
            context,
            changedAt,
            new Map([[listId, published ? new Date() : undefined]]),
        );
        return { revoked: changed.length, published: published === true };
    }

    /** The transactional part of {@link revokeListIndexes}. */
    private async revokeListIndexesTransaction(
        tenantId: string,
        listId: string,
        indexes: readonly number[],
        context: StatusChangeContext,
        updatedAt: Date,
    ): Promise<AppliedChange[]> {
        let committed: StatusChangeEvidence[] = [];
        const queryRunner = this.dataSource.createQueryRunner();
        try {
            await queryRunner.connect();
            await queryRunner.startTransaction();
            const manager = queryRunner.manager;
            const entry = await manager.findOne(StatusListEntity, {
                where: { id: listId, tenantId },
            });
            // Mappings are deleted with their list; a list deleted while this
            // runs has nothing left to revoke.
            const changed = entry
                ? indexes.filter(
                      (index) =>
                          (entry.elements[index] ?? 0) !== STATUS_REVOKED,
                  )
                : [];
            if (!entry || changed.length === 0) {
                await queryRunner.commitTransaction();
                return [];
            }
            const updatedElements = [...entry.elements];
            for (const index of changed) {
                updatedElements[index] = STATUS_REVOKED;
            }
            const updateResult = await manager.update(
                StatusListEntity,
                { id: listId, tenantId, version: entry.version },
                {
                    elements: updatedElements,
                    version: () => "version + 1",
                },
            );
            if (updateResult.affected === 0) {
                throw new ConflictException(
                    "Status list version changed concurrently",
                );
            }
            for (
                let start = 0;
                start < changed.length;
                start += MAPPING_LOOKUP_CHUNK_SIZE
            ) {
                await manager.update(
                    StatusMapping,
                    {
                        tenantId,
                        statusListId: listId,
                        index: In(
                            changed.slice(
                                start,
                                start + MAPPING_LOOKUP_CHUNK_SIZE,
                            ),
                        ),
                    },
                    statusChangeColumns(context, updatedAt, STATUS_REVOKED),
                );
            }
            const changes = await this.statusChangeEvidence(
                manager,
                tenantId,
                listId,
                entry.version + 1,
                changed,
                (index) => entry.elements[index] ?? 0,
                STATUS_REVOKED,
            );
            await queryRunner.commitTransaction();
            committed = changes;
            return changed.map((index) => ({
                statusListId: listId,
                index,
                previousStatus: entry.elements[index] ?? 0,
            }));
        } catch (error) {
            await this.safeRollback(queryRunner);
            throw error;
        } finally {
            await queryRunner.release();
            await this.recordStatusChanges(tenantId, committed, context);
        }
    }

    /**
     * Re-apply statuses from the event register to one list and take indexes
     * the register names off its free indexes, in one versioned write. Each
     * change is checked again against the stored value, so a change that is
     * no longer toward a final state, or that another instance applied
     * meanwhile, is skipped. The list is published again when an entry
     * changed, whatever `immediateUpdate` says: the restored token is the
     * one that is wrong.
     */
    async reconcileListEntries(
        tenantId: string,
        listId: string,
        plan: {
            reapply: readonly (ReapplyEntry & { reason?: string })[];
            reserve: readonly number[];
        },
        actor: StatusChangeContext["actor"],
    ): Promise<ReconciledList> {
        const changedAt = new Date();
        const result = await this.retryOnConcurrency(
            () =>
                this.runSerialized(() =>
                    this.reconcileListTransaction(
                        tenantId,
                        listId,
                        plan,
                        actor,
                        changedAt,
                    ),
                ),
            "Could not reconcile the status list after maximum retries",
        );
        const published =
            result.applied.length > 0 &&
            (await this.regenerateListTokensAfterUpdate(tenantId, listId));
        // One report per status and reason, as one change request makes.
        const groups = new Map<string, ReapplyEntry[]>();
        for (const entry of result.applied) {
            const key = `${entry.status}|${entry.reason ?? ""}`;
            const group = groups.get(key);
            if (group) group.push(entry);
            else groups.set(key, [entry]);
        }
        for (const entries of groups.values()) {
            const { status, reason } = entries[0] as ReapplyEntry & {
                reason?: string;
            };
            await this.reportChanges(
                tenantId,
                entries.map((entry) => ({
                    statusListId: listId,
                    index: entry.index,
                    previousStatus: entry.listStatus,
                })),
                status,
                reconcileContext(actor, reason),
                changedAt,
                new Map([[listId, published ? new Date() : undefined]]),
            );
        }
        return { ...result, published: published === true };
    }

    /** The transactional part of {@link reconcileListEntries}. */
    private async reconcileListTransaction(
        tenantId: string,
        listId: string,
        plan: {
            reapply: readonly (ReapplyEntry & { reason?: string })[];
            reserve: readonly number[];
        },
        actor: StatusChangeContext["actor"],
        updatedAt: Date,
    ): Promise<Omit<ReconciledList, "published">> {
        const evidence: {
            context: StatusChangeContext;
            changes: StatusChangeEvidence[];
        }[] = [];
        let committed: typeof evidence = [];
        const queryRunner = this.dataSource.createQueryRunner();
        try {
            await queryRunner.connect();
            await queryRunner.startTransaction();
            const manager = queryRunner.manager;
            // Locked like an allocation, which takes free indexes without
            // changing the version: a read without the lock could put a
            // just-allocated index back among the free ones.
            const entry = await manager.findOne(StatusListEntity, {
                where: { id: listId, tenantId },
                ...(this.supportsConcurrentTransactions() && {
                    lock: { mode: "pessimistic_write" as const },
                }),
            });
            if (!entry) {
                await queryRunner.commitTransaction();
                return { applied: [], reserved: [] };
            }
            const applied = plan.reapply
                .filter(
                    (change) =>
                        change.index < entry.elements.length &&
                        statusValueFits(change.status, entry.bits) &&
                        reconcileTransitionAllowed(
                            entry.elements[change.index] ?? 0,
                            change.status,
                        ),
                )
                .map((change) => ({
                    ...change,
                    listStatus: entry.elements[change.index] ?? 0,
                }));
            const taken = new Set([
                ...plan.reserve,
                ...applied.map((change) => change.index),
            ]);
            const free = freeStatusIndexes(entry);
            const reserved = free.filter((index) => taken.has(index));
            if (applied.length === 0 && reserved.length === 0) {
                await queryRunner.commitTransaction();
                return { applied: [], reserved: [] };
            }
            const updatedElements = [...entry.elements];
            for (const change of applied) {
                updatedElements[change.index] = change.status;
            }
            const updateResult = await manager.update(
                StatusListEntity,
                { id: listId, tenantId, version: entry.version },
                {
                    elements: updatedElements,
                    // Positions shift, so the handed-out ones are dropped.
                    allocationOrder: free.filter((index) => !taken.has(index)),
                    stack: [],
                    freeCount: free.length - reserved.length,
                    version: () => "version + 1",
                },
            );
            if (updateResult.affected === 0) {
                throw new ConflictException(
                    "Status list version changed concurrently",
                );
            }
            // One write per status and reason, in chunks, like a revocation.
            const groups = new Map<string, typeof applied>();
            for (const change of applied) {
                const key = `${change.status}|${change.reason ?? ""}`;
                const group = groups.get(key);
                if (group) group.push(change);
                else groups.set(key, [change]);
            }
            for (const group of groups.values()) {
                const { status, reason } = group[0];
                const context = reconcileContext(actor, reason);
                const indexes = group.map((change) => change.index);
                for (
                    let start = 0;
                    start < indexes.length;
                    start += MAPPING_LOOKUP_CHUNK_SIZE
                ) {
                    await manager.update(
                        StatusMapping,
                        {
                            tenantId,
                            statusListId: listId,
                            index: In(
                                indexes.slice(
                                    start,
                                    start + MAPPING_LOOKUP_CHUNK_SIZE,
                                ),
                            ),
                        },
                        statusChangeColumns(context, updatedAt, status),
                    );
                }
                const previous = new Map(
                    group.map((change) => [change.index, change.listStatus]),
                );
                evidence.push({
                    context,
                    changes: await this.statusChangeEvidence(
                        manager,
                        tenantId,
                        listId,
                        // The versioned write above incremented it.
                        entry.version + 1,
                        indexes,
                        (index) => previous.get(index) ?? 0,
                        status,
                    ),
                });
            }
            await queryRunner.commitTransaction();
            committed = evidence;
            return { applied, reserved: reserved.toSorted((a, b) => a - b) };
        } catch (error) {
            await this.safeRollback(queryRunner);
            throw error;
        } finally {
            await queryRunner.release();
            // The register records the re-applied change like any other, so
            // it survives a later restore of the register without the export.
            for (const { context, changes } of committed)
                await this.recordStatusChanges(tenantId, changes, context);
        }
    }

    /**
     * When a status of the tenant was last changed in the database, from the
     * status entries; `undefined` when none has changed since issuance.
     */
    async latestStatusChangeAt(tenantId: string): Promise<Date | undefined> {
        const latest = await this.statusMappingRepository.findOne({
            select: { statusUpdatedAt: true },
            where: { tenantId, statusUpdatedAt: Not(IsNull()) },
            order: { statusUpdatedAt: "DESC" },
        });
        return latest?.statusUpdatedAt ?? undefined;
    }

    /**
     * What the event register records about changed entries, read in the
     * transaction that changes them: the session of each entry's credential.
     */
    private async statusChangeEvidence(
        manager: EntityManager,
        tenantId: string,
        listId: string,
        listVersion: number,
        indexes: readonly number[],
        previous: (index: number) => number,
        status: number,
    ): Promise<StatusChangeEvidence[]> {
        const sessions = new Map<number, StatusMapping>();
        for (
            let start = 0;
            start < indexes.length;
            start += MAPPING_LOOKUP_CHUNK_SIZE
        ) {
            const mappings = await manager.find(StatusMapping, {
                select: {
                    index: true,
                    sessionId: true,
                    credentialConfigurationId: true,
                    reference: true,
                    list: true,
                },
                where: {
                    tenantId,
                    statusListId: listId,
                    index: In(
                        indexes.slice(start, start + MAPPING_LOOKUP_CHUNK_SIZE),
                    ),
                },
            });
            for (const mapping of mappings)
                sessions.set(mapping.index, mapping);
        }
        return indexes.map((index) => ({
            statusListId: listId,
            listVersion,
            index,
            previousStatus: previous(index),
            status,
            sessionId: sessions.get(index)?.sessionId ?? null,
            reference: sessions.get(index)?.reference ?? null,
            uri:
                sessions.get(index)?.list ??
                this.buildStatusListUri(tenantId, listId),
            credentialConfigurationId:
                sessions.get(index)?.credentialConfigurationId ?? null,
        }));
    }

    /**
     * Record committed status changes in the event register. The change is
     * already stored, so a failure to record is logged, not thrown: the
     * caller would otherwise retry a change that took effect.
     */
    private async recordStatusChanges(
        tenantId: string,
        changes: readonly StatusChangeEvidence[],
        context: StatusChangeContext,
    ): Promise<void> {
        for (const change of changes) {
            await this.events.recordQuietly({
                tenantId,
                sessionId: change.sessionId,
                reference: change.reference,
                type: "credential.status_changed",
                details: {
                    statusListId: change.statusListId,
                    uri: change.uri,
                    // The publication that includes the change is the first
                    // with a `listVersion` at least this one.
                    listVersion: change.listVersion,
                    index: change.index,
                    credentialConfigurationId: change.credentialConfigurationId,
                    previousStatus: change.previousStatus,
                    status: change.status,
                    // Why, not who or the comment: those are in the audit log.
                    cause: context.cause,
                    ...(context.reason && { reason: context.reason }),
                    ...(context.bulkRevocationId && {
                        bulkRevocationId: context.bulkRevocationId,
                    }),
                },
            });
        }
    }

    /**
     * Set `value` on every given entry. The value is checked against the bits
     * per entry of every list involved before the first entry is written, so
     * an update spanning several credential configurations or lists is applied
     * to all of them or to none.
     */
    private async setEntries(
        tenantId: string,
        entries: readonly (StatusEntryRef & { sessionId?: string })[],
        value: number,
        context: StatusChangeContext,
    ): Promise<StatusChangeResult> {
        const listIds = [
            ...new Set(entries.map((entry) => entry.statusListId)),
        ];
        const result: StatusChangeResult = {
            entries: entries.length,
            changed: 0,
            sessionIds: [
                ...new Set(
                    entries.flatMap((entry) =>
                        entry.sessionId ? [entry.sessionId] : [],
                    ),
                ),
            ],
        };
        if (listIds.length === 0) {
            return result;
        }
        const lists = await this.statusListRepository.find({
            select: { id: true, tenantId: true, bits: true, elements: true },
            where: { tenantId, id: In(listIds) },
        });
        this.assertValueFitsLists(value, lists);

        try {
            // Revocation is final. Checked for every entry before the first
            // write, so an update touching several entries is all or nothing.
            const elementsById = new Map(
                lists.map((list) => [list.id, list.elements]),
            );
            for (const entry of entries) {
                assertStatusTransitionAllowed(
                    elementsById.get(entry.statusListId)?.[entry.index] ?? 0,
                    value,
                );
            }
            await this.writeEntries(tenantId, entries, value, context, result);
        } catch (error) {
            if (error instanceof RevokedStatusIsFinal) {
                throw new ConflictException(error.message);
            }
            throw error;
        }
        return result;
    }

    /**
     * Write `value` on every entry, one versioned write each, and report the
     * entries it changed, also those written before a later entry failed.
     */
    private async writeEntries(
        tenantId: string,
        entries: readonly StatusEntryRef[],
        value: number,
        context: StatusChangeContext,
        result: StatusChangeResult,
    ): Promise<void> {
        const changedAt = new Date();
        const changed: AppliedChange[] = [];
        const publishedAt = new Map<string, Date | undefined>();
        try {
            for (const entry of entries) {
                const applied = await this.setEntry(
                    entry.statusListId,
                    entry.index,
                    value,
                    tenantId,
                    context,
                );
                if (applied.previousStatus !== undefined) {
                    changed.push({
                        statusListId: entry.statusListId,
                        index: entry.index,
                        previousStatus: applied.previousStatus,
                    });
                }
                publishedAt.set(entry.statusListId, applied.publishedAt);
            }
        } finally {
            result.changed = changed.length;
            // Entries written before a failure stay changed, so they are
            // reported even when a later entry fails.
            await this.reportChanges(
                tenantId,
                changed,
                value,
                context,
                changedAt,
                publishedAt,
            );
        }
    }

    /**
     * Hand the stored changes to the status change sink (audit log and
     * `credentials.status_changed`), one event per session and credential
     * configuration. Never throws: the changes are stored already.
     */
    private async reportChanges(
        tenantId: string,
        changed: readonly AppliedChange[],
        status: number,
        context: StatusChangeContext,
        changedAt: Date,
        publishedAt: ReadonlyMap<string, Date | undefined>,
    ): Promise<void> {
        if (!this.statusChangeSink || changed.length === 0) return;
        try {
            const mappings: ChangedEntryMapping[] = [];
            for (const listId of new Set(changed.map((c) => c.statusListId))) {
                const indexes = changed
                    .filter((c) => c.statusListId === listId)
                    .map((c) => c.index);
                for (
                    let start = 0;
                    start < indexes.length;
                    start += MAPPING_LOOKUP_CHUNK_SIZE
                ) {
                    mappings.push(
                        ...(await this.statusMappingRepository.find({
                            select: {
                                sessionId: true,
                                credentialConfigurationId: true,
                                reference: true,
                                statusListId: true,
                                index: true,
                                list: true,
                            },
                            where: {
                                tenantId,
                                statusListId: listId,
                                index: In(
                                    indexes.slice(
                                        start,
                                        start + MAPPING_LOOKUP_CHUNK_SIZE,
                                    ),
                                ),
                            },
                        })),
                    );
                }
            }
            await this.statusChangeSink.changed(
                statusChangedEvents(mappings, changed, {
                    tenantId,
                    status,
                    context,
                    changedAt,
                    publishedAt,
                }),
            );
        } catch (error) {
            this.logger.error(
                `[${tenantId}] Could not report ${changed.length} status change(s): ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    /**
     * @throws BadRequestException naming every list whose bits per entry are
     * too few for `value`
     */
    private assertValueFitsLists(
        value: number,
        lists: readonly Pick<StatusListEntity, "id" | "bits">[],
    ): void {
        try {
            assertStatusValueFits(value, lists);
        } catch (error) {
            if (error instanceof StatusValueOutOfRange) {
                throw new BadRequestException(error.message);
            }
            throw error;
        }
    }

    /**
     * Log every stored status list that holds values its bits per entry cannot
     * encode, with the sessions those entries belong to. Such values were
     * written before status updates were checked against the list, and their
     * lists are not published until the entries are corrected. Runs in the
     * background so that a large installation does not delay startup.
     */
    onApplicationBootstrap(): void {
        this.reportOutOfRangeEntries().catch((error: unknown) => {
            this.logger.error(
                `Could not check status lists for values that do not fit their bits per entry: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
        });
    }

    private async reportOutOfRangeEntries(): Promise<void> {
        for (const list of await this.findOutOfRangeEntries()) {
            const entries = list.entries
                .map(
                    (entry) =>
                        `index ${entry.index} = ${entry.value} (session ${entry.sessionId ?? "unknown"}, credential configuration ${entry.credentialConfigurationId ?? "unknown"})`,
                )
                .join("; ");
            this.logger.warn(
                `[${list.tenantId}] Status list ${list.listId} uses ${list.bits} bit(s) per entry but stores values it cannot encode: ${entries}. Its status list token is not published until each of these entries is set to a value the list can hold, for example 1 (revoked) with POST /api/session/revoke.`,
            );
        }
    }

    /**
     * Find stored entries whose values do not fit their list's bits per entry,
     * with the sessions they were allocated to. Lists are loaded one at a time,
     * so memory use is bounded by the largest list.
     */
    async findOutOfRangeEntries(): Promise<OutOfRangeStatusEntries[]> {
        const layouts = await this.statusListRepository.find({
            select: { id: true, tenantId: true },
            order: { createdAt: "ASC" },
        });
        const affected: OutOfRangeStatusEntries[] = [];
        for (const layout of layouts) {
            const list = await this.statusListRepository.findOne({
                select: {
                    id: true,
                    tenantId: true,
                    bits: true,
                    elements: true,
                },
                where: { id: layout.id, tenantId: layout.tenantId },
            });
            if (!list) {
                continue;
            }
            const indexes = findOutOfRangeStatusIndexes(
                list.elements,
                list.bits,
            );
            if (indexes.length > 0) {
                affected.push({
                    tenantId: list.tenantId,
                    listId: list.id,
                    bits: list.bits,
                    entries: await this.describeEntries(list, indexes),
                });
            }
        }
        return affected;
    }

    private async describeEntries(
        list: Pick<StatusListEntity, "id" | "tenantId" | "elements">,
        indexes: readonly number[],
    ): Promise<OutOfRangeStatusEntries["entries"]> {
        const mappings = new Map<number, StatusMapping>();
        for (
            let start = 0;
            start < indexes.length;
            start += MAPPING_LOOKUP_CHUNK_SIZE
        ) {
            const found = await this.statusMappingRepository.findBy({
                tenantId: list.tenantId,
                statusListId: list.id,
                index: In(
                    indexes.slice(start, start + MAPPING_LOOKUP_CHUNK_SIZE),
                ),
            });
            for (const mapping of found) {
                mappings.set(mapping.index, mapping);
            }
        }
        return indexes.map((index) => ({
            index,
            value: list.elements[index],
            sessionId: mappings.get(index)?.sessionId,
            credentialConfigurationId:
                mappings.get(index)?.credentialConfigurationId,
        }));
    }

    /**
     * Delete a status list by ID.
     * Only allows deletion if the list has no used entries.
     * @param tenantId The tenant ID.
     * @param listId The status list ID.
     */
    async deleteList(tenantId: string, listId: string): Promise<void> {
        // Verify the list exists (throws NotFoundException if not)
        await this.getListById(tenantId, listId);

        // Check if any entries are in use (mappings exist)
        const mappingsCount = await this.statusMappingRepository.countBy({
            tenantId,
            statusListId: listId,
        });

        if (mappingsCount > 0) {
            throw new ConflictException(
                `Cannot delete status list ${listId}: ${mappingsCount === 1 ? "1 credential is" : `${mappingsCount} credentials are`} using it`,
            );
        }

        await this.statusListRepository.delete({ id: listId, tenantId });
    }

    /**
     * Update a status list's configuration (credential binding and/or certificate).
     * @param tenantId The tenant ID.
     * @param listId The status list ID.
     * @param updates The updates to apply.
     */
    async updateList(
        tenantId: string,
        listId: string,
        updates: {
            credentialConfigurationId?: string | null;
            keyChainId?: string | null;
        },
    ): Promise<StatusListEntity> {
        const list = await this.getListById(tenantId, listId);

        // Validate new keyChainId if provided
        if (updates.keyChainId !== undefined && updates.keyChainId !== null) {
            const cert = await this.certService.find({
                tenantId,
                type: KeyUsageType.StatusList,
                fallbackType: KeyUsageType.Attestation,
                keyId: updates.keyChainId,
            });
            if (!cert) {
                throw new NotFoundException(
                    `Key chain ${updates.keyChainId} not found for tenant ${tenantId}`,
                );
            }
        }

        // Update bindings only. Saving the previously read entity could overwrite
        // status changes or allocations made while the certificate was validated.
        const changes: Partial<StatusListEntity> = {};
        if (updates.credentialConfigurationId !== undefined)
            changes.credentialConfigurationId =
                updates.credentialConfigurationId;
        if (updates.keyChainId !== undefined) {
            changes.keyChainId = updates.keyChainId;
            changes.jwt = null as any;
            changes.cwt = null as any;
            changes.expiresAt = null as any;
        }
        if (Object.keys(changes).length) {
            const result = await this.statusListRepository.update(
                { tenantId, id: listId, version: list.version },
                changes,
            );
            if (result.affected !== 1)
                throw new ConflictException(
                    "Status list changed concurrently; retry the update",
                );
        }
        return updates.keyChainId !== undefined
            ? this.regenerateListTokens(tenantId, listId, "key_chain_changed")
            : this.getListById(tenantId, listId);
    }

    /**
     * Import status list configurations for a specific tenant.
     */
    async importForTenant(tenantId: string): Promise<void> {
        await this.configImportService.importConfigsForTenant<StatusListImportDto>(
            tenantId,
            {
                subfolder: "issuance/status-lists",
                fileExtension: ".json",
                validationSchema: StatusListImportSchema,
                resourceType: "status list",
                checkExists: async (tid, data) => {
                    // Check if a list with this ID already exists
                    const existing = await this.statusListRepository.findOneBy({
                        id: data.id,
                        tenantId: tid,
                    });
                    return existing !== null;
                },
                processItem: async (tid, config) => {
                    await this.processStatusListConfig(tid, config);
                },
            },
        );
    }

    /**
     * Process a status list config for import.
     */
    async processStatusListConfig(
        tenantId: string,
        config: StatusListImportDto,
    ) {
        const existing = await this.statusListRepository.findOneBy({
            tenantId,
            id: config.id,
        });
        if (existing) {
            if (
                (config.capacity !== undefined &&
                    config.capacity !== existing.elements.length) ||
                (config.bits !== undefined && config.bits !== existing.bits)
            ) {
                throw new BadRequestException(
                    "An existing status list cannot change capacity or bits; create a new list ID instead",
                );
            }
            await this.updateList(tenantId, config.id, {
                credentialConfigurationId: config.credentialConfigurationId,
                keyChainId: config.keyChainId,
            });
            return;
        }
        // Get effective size and bits (from config, tenant defaults, or global defaults)
        const size =
            config.capacity ?? (await this.getEffectiveCapacity(tenantId));
        assertStatusListCapacity(size);
        const bits = config.bits ?? (await this.getEffectiveBits(tenantId));

        // Validate keyChainId if provided
        if (config.keyChainId) {
            const cert = await this.certService.find({
                tenantId,
                type: KeyUsageType.StatusList,
                fallbackType: KeyUsageType.Attestation,
                keyId: config.keyChainId,
            });
            if (!cert) {
                throw new Error(
                    `Key chain ${config.keyChainId} not found for tenant ${tenantId}`,
                );
            }
        }

        // Create the shuffled order only after the input has been checked
        const elements = new Array(size).fill(0).map(() => 0);
        const order = this.shuffleArray(
            new Array(size).fill(0).map((_, i) => i),
        );

        // Save with the provided ID
        const uris = await this.newListUris(tenantId, config.id);
        await this.statusListRepository.insert({
            id: config.id,
            tenantId,
            ...uris,
            credentialConfigurationId: config.credentialConfigurationId ?? null,
            keyChainId: config.keyChainId ?? null,
            elements,
            ...this.newListFreeIndexes(uris, order),
            bits,
        });

        await this.publishNewList(tenantId, config.id, order, "imported");
    }
}

/** The context of a change that reconciling re-applies, with its original reason. */
function reconcileContext(
    actor: StatusChangeContext["actor"],
    reason: string | undefined,
): StatusChangeContext {
    return { cause: "reconcile", actor, ...(reason && { reason }) };
}

/** The status mapping columns a status change to `status` writes. */
function statusChangeColumns(
    context: StatusChangeContext,
    updatedAt: Date,
    status: number,
): Partial<StatusMapping> {
    return {
        // A renewal keeps what the last other change decided for the grant.
        ...(RENEWAL_STATUS_CHANGE_CAUSES.has(context.cause)
            ? {}
            : { holdsRefreshGrant: status !== STATUS_VALID }),
        statusUpdatedAt: updatedAt,
        statusReason: context.reason ?? null,
        statusComment: context.comment ?? null,
        statusCause: context.cause,
        statusChangedByType: context.actor.type,
        statusChangedById: context.actor.id ?? null,
        statusChangedByDisplay: context.actor.display ?? null,
        bulkRevocationId: context.bulkRevocationId ?? null,
    };
}

/** The last status change of an entry, as {@link CredentialStatusDto} reports it. */
function statusChangeOf(
    entry: StatusMapping,
): Pick<
    CredentialStatusDto,
    "reason" | "comment" | "cause" | "changedBy" | "bulkRevocationId"
> {
    if (!entry.statusCause) return {};
    return {
        cause: entry.statusCause as CredentialStatusDto["cause"],
        ...(entry.statusReason && { reason: entry.statusReason }),
        ...(entry.statusComment && { comment: entry.statusComment }),
        ...(entry.statusChangedByType && {
            changedBy: {
                type: entry.statusChangedByType as "user" | "client" | "system",
                ...(entry.statusChangedById && {
                    id: entry.statusChangedById,
                }),
                ...(entry.statusChangedByDisplay && {
                    display: entry.statusChangedByDisplay,
                }),
            },
        }),
        ...(entry.bulkRevocationId && {
            bulkRevocationId: entry.bulkRevocationId,
        }),
    };
}

/** A committed change of one status entry, for the event register. */
interface StatusChangeEvidence {
    statusListId: string;
    /** The list version the change's write produced. */
    listVersion: number;
    index: number;
    previousStatus: number;
    status: number;
    sessionId: string | null;
    reference: string | null;
    credentialConfigurationId: string | null;
    /** The list's (JWT) URI the entry was allocated under. */
    uri: string;
}
