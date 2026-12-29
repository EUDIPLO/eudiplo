import { X509Certificate } from "node:crypto";
import {
    Inject,
    Injectable,
    Logger,
    Optional,
    UnauthorizedException,
} from "@nestjs/common";
import { Openid4vciIssuer } from "@openid4vc/openid4vci";
import type { Counter } from "@opentelemetry/api";
import type { StatusListReference } from "@owf/token-status-list";
import * as x509 from "@peculiar/x509";
import { decodeJwt, decodeProtectedHeader, JWK } from "jose";
import { MetricService, Span } from "nestjs-otel";
import { CryptoService } from "../crypto/crypto.service.js";
import { CryptoImplementationService } from "../crypto/key/crypto-implementation/crypto-implementation.service.js";
import { noteForSession } from "../platform/observability/log-context.js";
import { TrustListRef } from "../verifier/presentations/entities/presentation-config.entity.js";
import { mdocContext } from "../verifier/presentations/mdoc-context.js";
import { isAttestationChainRejection } from "./domain/attestation-certificate-validity.js";
import {
    type AttestationKind,
    attestationMaintenanceEnd,
} from "./domain/attestation-status-claims.js";
import { AttestationStatusRejected } from "./domain/attestation-status-rejected.js";
import type { IdentifierListReference } from "./domain/status-list-reference.js";
import {
    discardedTrustListsNote,
    walletSafeTrustFailure,
} from "./domain/trust-list-freshness.js";
import {
    RevocationListUnavailableError,
    revocationModeToPolicy,
} from "./revocation-policy.util.js";
import {
    type FetchedIdentifierList,
    StatusCheckResult,
    StatusListIndexOutOfRange,
    StatusListVerifierService,
} from "./status-list-verifier.service.js";
import { BuiltTrustStore, TrustStoreService } from "./trust-store.service.js";
import {
    normalizeTrustListRefs,
    RevocationCheckMode,
    TrustListSource,
    walletSolutionServiceTypes,
} from "./types.js";
import {
    WALLET_ATTESTATION_SETTINGS,
    type WalletAttestationSettings,
} from "./wallet-attestation-settings.js";
import {
    MatchedTrustedEntity,
    X509ValidationService,
} from "./x509-validation.service.js";

/** How status check messages name the attestation. */
type AttestationLabel = "Wallet attestation" | "Key attestation";

export interface ClientAttestation {
    clientAttestationJwt: string;
    clientAttestationPopJwt?: string;
}

/**
 * The status entries of an accepted wallet or key attestation, to follow it
 * after issuance: its `status_list` entry, its `identifier_list` entry, or
 * both (ETSI TS 119 472-1 EAA-6.2.10.1-14 and -16). Each is the entry of
 * its TS3 claim if it has one, else that of its top-level `status` claim.
 */
export interface AttestationStatusReference {
    /** The `status_list` entry (uri and idx). */
    statusList?: StatusListReference;
    /** The `identifier_list` entry (uri and id). */
    identifierList?: IdentifierListReference;
    /**
     * End of the provider's status maintenance period, epoch seconds
     * (`client_status.exp` or `key_storage_status.exp`, TS3 1.5), when the
     * attestation has one.
     */
    maintainedUntil?: number;
}

/**
 * The status entries of an accepted wallet attestation, to follow the
 * wallet instance after issuance (TS3 1.5 section 2.4.3).
 */
export interface WalletAttestationStatusReference
    extends AttestationStatusReference {
    /**
     * `x5c` of the attestation, leaf first, to match its provider again and
     * check who signs its status list or identifier list.
     */
    certificates: string[];
}

/**
 * The entries of an attestation to follow, or undefined when it names
 * neither a status list nor an identifier list entry.
 */
function followedEntries(
    statusList: StatusListReference | undefined,
    identifierList: IdentifierListReference | undefined,
    maintainedUntil: number | undefined,
): AttestationStatusReference | undefined {
    if (!statusList && !identifierList) return undefined;
    return {
        ...(statusList && { statusList }),
        ...(identifierList && { identifierList }),
        ...(maintainedUntil !== undefined && { maintainedUntil }),
    };
}

/**
 * The check a refused wallet attestation failed, as a metric label: none was
 * sent although one is required, its JWT or proof of possession, its
 * provider in the trust lists (also when these cannot be loaded), or its
 * revocation status.
 */
type FailedAttestationCheck = "missing" | "signature" | "provider" | "status";

/** Answer when the wallet-provider trust lists cannot be loaded. */
const WALLET_PROVIDER_TRUST_LISTS_UNAVAILABLE =
    "Wallet provider trust lists could not be loaded";

/** Start of every answer that rejects a status list's signature. */
const STATUS_LIST_SIGNATURE_FAILED =
    "Status list JWT signature verification failed";

/** Start of every answer that rejects an identifier list's signature. */
const IDENTIFIER_LIST_SIGNATURE_FAILED =
    "Identifier list signature verification failed";

/**
 * A revocation list of a wallet provider whose signature is checked: a
 * status list JWT, or an identifier list CWT (COSE_Sign1).
 */
type ProviderRevocationList =
    | { type: "statusList"; jwt: string }
    | { type: "identifierList"; list: FetchedIdentifierList };

/** How log messages name a revocation list. */
const revocationListName = (list: ProviderRevocationList) =>
    list.type === "statusList" ? "Status list" : "Identifier list";

/**
 * Service for verifying wallet attestations.
 * Handles validation of client attestation JWTs, X.509 certificate chains,
 * and status list verification for wallet providers.
 */
@Injectable()
export class WalletAttestationService {
    private readonly logger = new Logger(WalletAttestationService.name);
    private readonly checks?: Counter;

    constructor(
        private readonly cryptoService: CryptoService,
        private readonly cryptoImplementationService: CryptoImplementationService,
        private readonly trustStoreService: TrustStoreService,
        private readonly x509ValidationService: X509ValidationService,
        private readonly statusListVerifierService: StatusListVerifierService,
        @Inject(WALLET_ATTESTATION_SETTINGS)
        private readonly settings: WalletAttestationSettings,
        @Optional() metrics?: MetricService,
    ) {
        this.checks = metrics?.getCounter("eudiplo_wallet_attestation_checks", {
            description:
                "Wallet attestation checks by result and, when refused, the failed check",
        });
    }

    private countCheck(tenantId: string, failed?: FailedAttestationCheck) {
        this.checks?.add(1, {
            tenant_id: tenantId,
            result: failed ? "refused" : "accepted",
            failed_check: failed ?? "",
        });
    }

    /**
     * Get the OID4VCI issuer instance for a specific tenant.
     * Used for wallet attestation verification.
     * @param tenantId The ID of the tenant.
     * @returns The OID4VCI issuer instance.
     */
    private getIssuer(tenantId: string, sessionId?: string): Openid4vciIssuer {
        const callbacks = this.cryptoService.getCallbackContext(
            tenantId,
            sessionId,
        );
        return new Openid4vciIssuer({
            callbacks,
            allowedSkewInSeconds: this.settings.cryptoToleranceSeconds,
        });
    }

    /**
     * Verify wallet attestation if provided or required.
     * Validates the attestation JWT signature, checks the X.509 certificate chain
     * against configured trust lists, and verifies the status list if present.
     * @param tenantId The tenant ID
     * @param clientAttestation The client attestation from the request
     * @param authorizationServer The authorization server URL
     * @param walletAttestationRequired Whether wallet attestation is required
     * @param walletProviderTrustLists Trust lists containing trusted wallet providers
     * @param statusCheckMode How to handle the attestation's status list:
     * strict rejects on any status check failure, best_effort accepts when the
     * list cannot be fetched, disabled skips the check
     * @returns The status list and identifier list entries of the
     * attestation (`client_status.status`, else `status`) with its `x5c`,
     * also when the check is disabled or a list could not be fetched in
     * best_effort; undefined without attestation or, outside strict,
     * without entry
     * @throws UnauthorizedException if attestation is required but not provided, or if provided but invalid
     * (in strict mode also when it names no status entry);
     * message and cause as the `ClientAttestationVerifier` port describes
     */
    @Span("walletAttestation.verify")
    async verifyWalletAttestation(
        tenantId: string,
        clientAttestation: ClientAttestation | undefined,
        authorizationServer: string,
        walletAttestationRequired: boolean,
        walletProviderTrustLists: TrustListRef[],
        statusCheckMode: RevocationCheckMode,
    ): Promise<WalletAttestationStatusReference | undefined> {
        if (!clientAttestation) {
            if (walletAttestationRequired) {
                this.countCheck(tenantId, "missing");
                throw new UnauthorizedException(
                    "Wallet attestation is required but not provided",
                );
            }
            return undefined;
        }

        let check: FailedAttestationCheck = "signature";
        try {
            const issuer = this.getIssuer(tenantId);
            // First verify the attestation JWT structure and PoP. The reason
            // is about what the wallet sent (format, signature, audience,
            // expiry), so it stays in the answer.
            try {
                await issuer.verifyWalletAttestation({
                    authorizationServer,
                    clientAttestationJwt:
                        clientAttestation.clientAttestationJwt,
                    clientAttestationPopJwt:
                        clientAttestation.clientAttestationPopJwt!,
                    allowedSkewInSeconds: this.settings.cryptoToleranceSeconds,
                });
            } catch (err) {
                throw new UnauthorizedException(
                    `Wallet attestation verification failed: ${err instanceof Error ? err.message : "Unknown error"}`,
                    { cause: err instanceof Error ? err : undefined },
                );
            }

            check = "provider";
            // Then validate the X.509 certificate against trust lists and get the matched entity
            const { matchedEntity, trustStore, certificates } =
                await this.validateWalletSolutionCertificate(
                    clientAttestation.clientAttestationJwt,
                    walletProviderTrustLists,
                    tenantId,
                );

            check = "status";
            // Check the status list if present in the attestation JWT
            // Pass the matched entity and trust store for signature verification
            const statusEntry = await this.validateAttestationStatus(
                tenantId,
                clientAttestation.clientAttestationJwt,
                matchedEntity,
                trustStore,
                statusCheckMode,
            );

            this.logger.debug("Wallet attestation verified successfully");
            this.countCheck(tenantId);
            return statusEntry && { ...statusEntry, certificates };
        } catch (err) {
            this.countCheck(tenantId, check);
            if (err instanceof UnauthorizedException) {
                throw err;
            }
            // Any other error comes from the server side, not from what the
            // wallet sent: fixed message, reason as cause.
            throw new UnauthorizedException(
                "Wallet attestation verification failed",
                { cause: err instanceof Error ? err : undefined },
            );
        }
    }

    /**
     * Fetch and verify the wallet-provider trust lists of a source.
     * @throws UnauthorizedException when every list is outdated, with the
     * message of {@link OutdatedTrustListsError}, which names no list
     * @throws UnauthorizedException with a fixed message when a list cannot
     * be fetched, read or verified; the reason, which names the list URL (for
     * a managed list one built from `INTERNAL_URL`), is the cause
     */
    private async loadTrustStore(
        source: TrustListSource,
    ): Promise<BuiltTrustStore> {
        try {
            return await this.trustStoreService.getTrustStore(source);
        } catch (err) {
            const { message, cause } = walletSafeTrustFailure(
                err,
                WALLET_PROVIDER_TRUST_LISTS_UNAVAILABLE,
                "Wallet attestation verification failed: ",
            );
            throw new UnauthorizedException(message, { cause });
        }
    }

    /**
     * Validate the wallet provider's X.509 certificate against configured trust lists.
     * Returns the matched entity and trust store for use in status list verification.
     * @param clientAttestationJwt The wallet attestation JWT
     * @param trustListInputs Trust lists to validate against
     * @returns The matched entity and trust store
     * @throws UnauthorizedException if certificate is not trusted, or a
     * certificate of its path is outside its validity period
     */
    private async validateWalletSolutionCertificate(
        clientAttestationJwt: string,
        trustListInputs: TrustListRef[],
        tenantId: string,
    ): Promise<{
        matchedEntity: MatchedTrustedEntity | null;
        trustStore: BuiltTrustStore | null;
        /** The attestation's `x5c`, leaf first. */
        certificates: string[];
    }> {
        const trustListRefs = normalizeTrustListRefs(trustListInputs);

        if (trustListRefs.length === 0) {
            throw new UnauthorizedException(
                "No wallet provider trust lists configured for wallet attestation verification",
            );
        }

        // Extract X.509 certificate chain from JWT header
        const header = decodeProtectedHeader(clientAttestationJwt);
        const x5c = header.x5c;

        if (!x5c || x5c.length === 0) {
            throw new UnauthorizedException(
                "Wallet attestation JWT does not contain X.509 certificate chain (x5c header)",
            );
        }

        // Build trust list source from configured URLs
        const trustListSource: TrustListSource = {
            lotes: trustListRefs,
            tenantId,
            acceptedServiceTypes: [...walletSolutionServiceTypes],
        };

        // Fetch and build the trust store
        const trustStore = await this.loadTrustStore(trustListSource);

        // Says when outdated lists were left out, so a missing provider is
        // not mistaken for one that is not listed at all.
        const note = discardedTrustListsNote(trustStore.discarded);
        if (trustStore.entities.length === 0) {
            throw new UnauthorizedException(
                `No trusted wallet providers found in configured trust lists${note}`,
            );
        }

        try {
            const match =
                await this.x509ValidationService.matchAttestationSigner(
                    x5c,
                    trustStore.entities,
                );

            if (!match) {
                throw new UnauthorizedException(
                    `Wallet provider certificate is not trusted - no matching entity in trust list${note}`,
                );
            }

            this.logger.debug(
                `Wallet attestation validated against trusted entity: ${match.entity.entityId ?? "unknown"}`,
            );

            return { matchedEntity: match, trustStore, certificates: x5c };
        } catch (err) {
            if (err instanceof UnauthorizedException) {
                throw err;
            }
            if (isAttestationChainRejection(err)) {
                throw new UnauthorizedException(
                    `Wallet attestation certificate chain is not valid: ${err.message}`,
                );
            }
            throw new UnauthorizedException(
                `Certificate chain validation failed: ${err instanceof Error ? err.message : "Unknown error"}${note}`,
            );
        }
    }

    /**
     * Check the status of a key attestation (OpenID4VCI 1.0, Appendix D.1)
     * whose signer the caller matched in the wallet-provider trust lists. In
     * the EUDI Wallet, this is the wallet unit attestation; its status list
     * says whether the wallet unit was revoked. The checks are those of a
     * wallet attestation's status list.
     * @param tenantId The tenant the key attestation was presented to
     * @param keyAttestationJwt The key attestation JWT
     * @param matchedEntity The trusted entity that signed the attestation
     * @param trustStore The trust store the entity was matched in
     * @param statusCheckMode strict, best_effort or disabled
     * @returns The attestation's `status_list` and `identifier_list`
     * entries to follow (`key_storage_status.status` if it has one, else
     * `status`), also when the check is disabled or a list could not be
     * fetched in best_effort; undefined when the attestation has neither
     * (best_effort and disabled only). When the check is disabled, a
     * malformed claim is left out and the other claim, if valid, is used.
     * @throws AttestationStatusRejected if the attestation is revoked or
     * suspended, if the status check failed and the mode does not
     * tolerate it, or if the mode is strict and the attestation names no
     * status entry; the message starts with "Key attestation" or names the
     * status list signature
     */
    async checkKeyAttestationStatus(
        tenantId: string,
        keyAttestationJwt: string,
        matchedEntity: MatchedTrustedEntity,
        trustStore: BuiltTrustStore,
        statusCheckMode: RevocationCheckMode,
    ): Promise<AttestationStatusReference | undefined> {
        try {
            return await this.validateAttestationStatus(
                tenantId,
                keyAttestationJwt,
                matchedEntity,
                trustStore,
                statusCheckMode,
                "key",
            );
        } catch (error) {
            if (error instanceof UnauthorizedException) {
                throw new AttestationStatusRejected(error.message, {
                    cause: error.cause,
                });
            }
            throw error;
        }
    }

    /**
     * Read the current status of wallet unit attestations (key attestations)
     * from their status list, for credentials issued under them. The
     * provider is matched again in the current wallet-provider trust lists,
     * and the list must be signed as at issuance. The list is verified once
     * for all indexes. The validity periods of the attestations'
     * certificates are not checked again; those of the list's certificate
     * path are, as at issuance.
     * @param tenantId The tenant whose trust lists apply
     * @param certificates The attestations' `x5c`, leaf first
     * @param uri The `status_list.uri` the attestations name
     * @param indexes The `status_list.idx` values they name
     * @param trustLists The tenant's wallet-provider trust lists
     * @returns The status value per index; an index outside the list is
     * left out and logged
     * @throws Error when the provider is no longer trusted, or the list
     * cannot be fetched, is not signed by the provider, is signed under a
     * certificate path with a certificate outside its validity period, or
     * cannot be read; the caller then revokes nothing
     */
    async readWalletUnitStatuses(
        tenantId: string,
        certificates: string[],
        uri: string,
        indexes: number[],
        trustLists: TrustListRef[],
    ): Promise<Map<number, number>> {
        const { matchedEntity, trustStore } = await this.walletUnitProvider(
            tenantId,
            certificates,
            trustLists,
        );
        const statusListJwt =
            await this.statusListVerifierService.getStatusListJwt(
                uri,
                tenantId,
            );
        // Unlike the attestation's, the list's certificates are checked: the
        // list is signed anew, and one signed under an expired or not yet
        // valid key must not revoke wallet units. The credentials then stay
        // as they are until the provider signs it under a valid certificate.
        const signatureFailure = await this.revocationListSignatureFailure(
            { type: "statusList", jwt: statusListJwt },
            matchedEntity,
            trustStore,
        );
        if (signatureFailure) {
            throw new Error(signatureFailure);
        }
        const statuses = new Map<number, number>();
        for (const idx of indexes) {
            try {
                statuses.set(
                    idx,
                    this.statusListVerifierService.getStatusFromStatusListJwt(
                        statusListJwt,
                        { uri, idx },
                        this.settings.cryptoToleranceSeconds,
                    ).status,
                );
            } catch (error) {
                // A claim problem of the token fails every index alike; only
                // an index outside the list is particular to one attestation.
                if (!(error instanceof StatusListIndexOutOfRange)) throw error;
                this.logger.warn(
                    `Wallet unit status in ${uri}: ${error.message}`,
                );
            }
        }
        return statuses;
    }

    /**
     * Read which wallet unit attestations an identifier list lists, for
     * credentials issued under them, with the checks of
     * {@link readWalletUnitStatuses}: the provider is matched again in the
     * current wallet-provider trust lists, and the list must be signed by it
     * as at issuance, name `uri` as its `sub` and be within its validity
     * period. A listed identifier is a revoked attestation
     * (EAA-6.2.10.1-10.1); an identifier list has no other status.
     * @param tenantId The tenant whose trust lists apply
     * @param certificates The attestations' `x5c`, leaf first
     * @param uri The `identifier_list.uri` the attestations name
     * @param ids The `identifier_list.id` values they name, base64url
     * @param trustLists The tenant's wallet-provider trust lists
     * @returns The ids of `ids` that the list holds
     * @throws Error when the provider is no longer trusted, or the list
     * cannot be fetched, is not signed by the provider, is signed under a
     * certificate path with a certificate outside its validity period, or
     * must not be used; the caller then revokes nothing
     */
    async readWalletUnitIdentifierList(
        tenantId: string,
        certificates: string[],
        uri: string,
        ids: string[],
        trustLists: TrustListRef[],
    ): Promise<Set<string>> {
        const { matchedEntity, trustStore } = await this.walletUnitProvider(
            tenantId,
            certificates,
            trustLists,
        );
        const list = await this.statusListVerifierService.getIdentifierList(
            uri,
            tenantId,
        );
        // The list's certificates are checked, as for status lists.
        const signatureFailure = await this.revocationListSignatureFailure(
            { type: "identifierList", list },
            matchedEntity,
            trustStore,
        );
        if (signatureFailure) {
            throw new Error(signatureFailure);
        }
        const listed = new Set<string>();
        for (const id of ids) {
            // A claim problem of the token throws and fails every id alike.
            const { isValid } =
                this.statusListVerifierService.getStatusFromIdentifierList(
                    list,
                    { uri, id: new Uint8Array(Buffer.from(id, "base64url")) },
                    this.settings.cryptoToleranceSeconds,
                );
            if (!isValid) listed.add(id);
        }
        return listed;
    }

    /**
     * The wallet provider of attestations a credential was issued under, as
     * the current wallet-provider trust lists name it, to check who signs
     * its status list or identifier list.
     * @throws Error when no trust list is configured or the provider is no
     * longer in them
     */
    private async walletUnitProvider(
        tenantId: string,
        certificates: string[],
        trustLists: TrustListRef[],
    ): Promise<{
        matchedEntity: MatchedTrustedEntity;
        trustStore: BuiltTrustStore;
    }> {
        const trustListRefs = normalizeTrustListRefs(trustLists);
        if (trustListRefs.length === 0) {
            throw new Error("No wallet provider trust lists are configured");
        }
        const trustStore = await this.trustStoreService.getTrustStore({
            lotes: trustListRefs,
            tenantId,
            acceptedServiceTypes: [...walletSolutionServiceTypes],
        });
        // The attestation's certificates were checked when it was presented.
        // They expire while the provider keeps its list; checking them here
        // would stop the revocation of a wallet unit once they have. A
        // provider without a revocation certificate signs its list under the
        // attestation certificate, which the list check then requires to be
        // valid.
        const matchedEntity =
            await this.x509ValidationService.matchAttestationSigner(
                certificates,
                trustStore.entities,
                { ignoreValidityPeriods: true },
            );
        if (!matchedEntity) {
            throw new Error(
                `The wallet provider is no longer in the wallet provider trust lists${discardedTrustListsNote(trustStore.discarded)}`,
            );
        }
        return { matchedEntity, trustStore };
    }

    /**
     * Validate the status of an attestation JWT if it names a status list
     * or identifier list entry: in its TS3 1.5 claim (`client_status.status`
     * for a wallet attestation, `key_storage_status.status` for a key
     * attestation), in its top-level `status` claim (OpenID4VCI 1.0 Appendix
     * D.1 and E), or in both, in which case every entry is checked. Both
     * claims are optional in OpenID4VCI, so without an entry, validation
     * passes in best_effort; strict rejects such an attestation, since the
     * EUDI profile (TS3 2.4.1) requires the status.
     * Also verifies that the status list JWT or identifier list CWT is
     * signed by a revocation certificate from the same trusted entity that
     * issued the attestation, or by its wallet attestation certificate if it
     * has no revocation certificate.
     * @param tenantId The tenant the attestation was presented to
     * @param attestationJwt The wallet or key attestation JWT
     * @param matchedEntity The matched trusted entity from certificate validation
     * @param trustStore The trust store used for validation
     * @param statusCheckMode strict, best_effort or disabled
     * @param kind Whether it is a wallet or a key attestation; decides the
     * TS3 claim that is read and how messages name the attestation
     * @returns The `status_list` and `identifier_list` entries to follow for
     * the attestation: of each mechanism, that of its TS3 claim if it has
     * one, else that of its `status` claim, with the end of its status
     * maintenance period (`client_status.exp` or `key_storage_status.exp`)
     * when the attestation has one
     * @throws UnauthorizedException if the attestation has been revoked or
     * suspended, if the status check failed and the mode does not
     * tolerate it, including a TS3 `exp` that is not a NumericDate, or if
     * the mode is strict and the attestation names no status list or
     * identifier list entry
     */
    private async validateAttestationStatus(
        tenantId: string,
        attestationJwt: string,
        matchedEntity: MatchedTrustedEntity | null,
        trustStore: BuiltTrustStore | null,
        statusCheckMode: RevocationCheckMode,
        kind: AttestationKind = "wallet",
    ): Promise<AttestationStatusReference | undefined> {
        const label: AttestationLabel =
            kind === "key" ? "Key attestation" : "Wallet attestation";
        const policy = revocationModeToPolicy(statusCheckMode);
        if (!policy.enabled) {
            this.logger.debug(
                `${label} status check disabled - skipping status check`,
            );
            noteForSession(
                `${label} status not checked: the status check is disabled`,
            );
            // Malformed claims are accepted when the check is disabled.
            let statusList: StatusListReference | undefined;
            let identifierList: IdentifierListReference | undefined;
            try {
                statusList =
                    this.statusListVerifierService.getAttestationStatusEntries(
                        attestationJwt,
                        kind,
                        { skipMalformed: true },
                    )[0];
                identifierList =
                    this.statusListVerifierService.getAttestationIdentifierListEntries(
                        attestationJwt,
                        kind,
                        { skipMalformed: true },
                    )[0];
            } catch {
                return undefined;
            }
            let maintainedUntil: number | undefined;
            try {
                maintainedUntil = attestationMaintenanceEnd(
                    decodeJwt(attestationJwt),
                    kind,
                );
            } catch {
                maintainedUntil = undefined;
            }
            return followedEntries(statusList, identifierList, maintainedUntil);
        }

        let statusEntries: StatusListReference[];
        let identifierListEntries: IdentifierListReference[];
        let maintainedUntil: number | undefined;
        try {
            // A malformed status claim throws and rejects in both strict and
            // best_effort.
            statusEntries =
                this.statusListVerifierService.getAttestationStatusEntries(
                    attestationJwt,
                    kind,
                );
            identifierListEntries =
                this.statusListVerifierService.getAttestationIdentifierListEntries(
                    attestationJwt,
                    kind,
                );
            maintainedUntil = attestationMaintenanceEnd(
                decodeJwt(attestationJwt),
                kind,
            );
        } catch (err) {
            this.handleStatusCheckError(err, policy.failClosed, label);
            return undefined;
        }

        // No status entry: OpenID4VCI 1.0 makes the status claim optional,
        // but the EUDI profile requires one (TS3 2.4.1: the WIA SHALL carry
        // `client_status`, the KA `key_storage_status`), and without it the
        // issuer has no status to check or follow. strict refuses it,
        // best_effort accepts it.
        if (statusEntries.length === 0 && identifierListEntries.length === 0) {
            if (policy.failClosed) {
                this.logger.warn(
                    `${label} names no status list or identifier list entry - rejecting (strict)`,
                );
                throw new UnauthorizedException(
                    `${label} names no status entry: a status_list or identifier_list in ${kind === "key" ? "key_storage_status.status" : "client_status.status"} or status is required`,
                );
            }
            this.logger.debug(
                `${label} does not contain status claim - skipping status check`,
            );
            noteForSession(
                `${label} status not checked: it names no status entry; accepted in best-effort mode`,
            );
            return undefined;
        }

        // Each entry is checked on its own, so that best_effort accepting
        // one list that cannot be fetched still checks the other.
        for (const statusEntry of statusEntries) {
            await this.checkStatusEntry(
                tenantId,
                statusEntry,
                matchedEntity,
                trustStore,
                policy.failClosed,
                label,
            );
        }
        for (const identifierListEntry of identifierListEntries) {
            await this.checkIdentifierListEntry(
                tenantId,
                identifierListEntry,
                matchedEntity,
                trustStore,
                policy.failClosed,
                label,
            );
        }
        return followedEntries(
            statusEntries[0],
            identifierListEntries[0],
            maintainedUntil,
        );
    }

    /**
     * Check one status list entry of an attestation, see
     * {@link validateAttestationStatus}.
     * @throws UnauthorizedException if the entry is revoked or suspended, or
     * if the check failed and the mode does not tolerate it
     */
    private async checkStatusEntry(
        tenantId: string,
        statusEntry: StatusListReference,
        matchedEntity: MatchedTrustedEntity | null,
        trustStore: BuiltTrustStore | null,
        failClosed: boolean | undefined,
        label: AttestationLabel,
    ): Promise<void> {
        try {
            // Fetch the status list JWT
            const statusListJwt =
                await this.statusListVerifierService.getStatusListJwt(
                    statusEntry.uri,
                    tenantId,
                );

            // Verify the status list JWT signature against the revocation cert
            const signatureFailure = await this.revocationListSignatureFailure(
                { type: "statusList", jwt: statusListJwt },
                matchedEntity,
                trustStore,
            );
            if (signatureFailure) {
                throw new UnauthorizedException(signatureFailure);
            }

            // Read the status from the token whose signature was just
            // verified. Fetching the list again could return another token.
            // A token signed by the provider that is not the list this
            // attestation names (another sub), has expired or cannot be read
            // rejects the attestation.
            let statusResult: StatusCheckResult;
            try {
                statusResult =
                    this.statusListVerifierService.getStatusFromStatusListJwt(
                        statusListJwt,
                        statusEntry,
                        this.settings.cryptoToleranceSeconds,
                    );
            } catch (err) {
                // Fail closed: the list is signed by the provider, so any
                // error reading it rejects rather than skips the check.
                throw new UnauthorizedException(
                    `${label} status list rejected: ${err instanceof Error ? err.message : "Unknown error"}`,
                );
            }

            // Check if the status indicates the attestation is valid
            if (!statusResult.isValid) {
                this.logger.warn(
                    `${label} status check failed: ${statusResult.description}`,
                );
                throw new UnauthorizedException(
                    `${label} is not valid: ${statusResult.description}`,
                );
            }

            this.logger.debug(
                `${label} status verified: ${statusResult.description}`,
            );
        } catch (err) {
            this.handleStatusCheckError(err, failClosed, label);
        }
    }

    /**
     * Check one identifier list entry of an attestation, see
     * {@link validateAttestationStatus}: the identifier list must be signed
     * as a status list is, and the attestation is revoked when its
     * identifier is listed. Best effort accepts a list that cannot be
     * fetched, as for status lists.
     * @throws UnauthorizedException if the entry is revoked, or if the
     * check failed and the mode does not tolerate it
     */
    private async checkIdentifierListEntry(
        tenantId: string,
        entry: IdentifierListReference,
        matchedEntity: MatchedTrustedEntity | null,
        trustStore: BuiltTrustStore | null,
        failClosed: boolean | undefined,
        label: AttestationLabel,
    ): Promise<void> {
        try {
            const list = await this.statusListVerifierService.getIdentifierList(
                entry.uri,
                tenantId,
            );

            const signatureFailure = await this.revocationListSignatureFailure(
                { type: "identifierList", list },
                matchedEntity,
                trustStore,
            );
            if (signatureFailure) {
                throw new UnauthorizedException(signatureFailure);
            }

            // Read from the token whose signature was just verified.
            let statusResult: StatusCheckResult;
            try {
                statusResult =
                    this.statusListVerifierService.getStatusFromIdentifierList(
                        list,
                        entry,
                        this.settings.cryptoToleranceSeconds,
                    );
            } catch (err) {
                // Signed by the provider, so it rejects rather than skips.
                throw new UnauthorizedException(
                    `${label} identifier list rejected: ${err instanceof Error ? err.message : "Unknown error"}`,
                );
            }

            if (!statusResult.isValid) {
                this.logger.warn(
                    `${label} identifier list check failed: ${statusResult.description}`,
                );
                throw new UnauthorizedException(
                    `${label} is not valid: ${statusResult.description}`,
                );
            }

            this.logger.debug(
                `${label} identifier list verified: ${statusResult.description}`,
            );
        } catch (err) {
            this.handleStatusCheckError(err, failClosed, label);
        }
    }

    /**
     * Decide on a status check that threw. Rejections keep their message;
     * best_effort (not fail-closed) only tolerates a list that could not be
     * fetched, and an unreadable list or a bad index still rejects.
     */
    private handleStatusCheckError(
        err: unknown,
        failClosed: boolean | undefined,
        label: AttestationLabel,
    ): void {
        if (err instanceof UnauthorizedException) {
            throw err;
        }
        const reason = err instanceof Error ? err.message : "Unknown error";
        if (!failClosed && err instanceof RevocationListUnavailableError) {
            this.logger.warn(
                `${label} status list or identifier list unavailable, accepting (best_effort): ${reason}`,
            );
            noteForSession(
                `${label} status could not be checked: ${reason}; accepted in best-effort mode`,
            );
            return;
        }
        // The reason names the status list URI and the fetch error; it stays
        // in the log so the wallet cannot probe the network with it.
        this.logger.warn(`${label} status check failed: ${reason}`);
        throw new UnauthorizedException(`${label} status check failed`, {
            cause: err instanceof Error ? err : undefined,
        });
    }

    /**
     * Why a status list's signature is not accepted, as the rejection
     * answers it, or undefined if it is accepted
     * ({@link verifyRevocationListSignature}). The reason for a certificate
     * outside its validity period names its place in the path and its
     * period, not its subject, the one for an `x5c` with too many
     * certificates names their number, and the one for a path past the path
     * limits names the limit: it reaches the wallet.
     */
    private async revocationListSignatureFailure(
        revocationList: ProviderRevocationList,
        matchedEntity: MatchedTrustedEntity | null,
        trustStore: BuiltTrustStore | null,
    ): Promise<string | undefined> {
        const failed =
            revocationList.type === "statusList"
                ? STATUS_LIST_SIGNATURE_FAILED
                : IDENTIFIER_LIST_SIGNATURE_FAILED;
        try {
            if (
                await this.verifyRevocationListSignature(
                    revocationList,
                    matchedEntity,
                    trustStore,
                )
            ) {
                return undefined;
            }
            return `${failed} - not signed by the wallet provider's trusted revocation or wallet attestation certificate`;
        } catch (err) {
            if (isAttestationChainRejection(err)) {
                return `${failed} - certificate chain is not valid: ${err.message}`;
            }
            throw err;
        }
    }

    /**
     * The certificate chain a revocation list is signed under, leaf first,
     * base64 DER as in `x5c`: the JWT's `x5c` header, or the CWT's protected
     * `x5chain` header (EAA-6.2.10.1-08).
     */
    private revocationListChain(
        revocationList: ProviderRevocationList,
    ): string[] | undefined {
        if (revocationList.type === "statusList") {
            return decodeProtectedHeader(revocationList.jwt).x5c;
        }
        return revocationList.list.cwt.x5chain?.map((der) =>
            Buffer.from(der).toString("base64"),
        );
    }

    /**
     * Whether the revocation list's signature verifies with the public key
     * of `leaf`. The verifiers resolve to false on a bad signature; one that
     * cannot be checked at all is logged and counts as bad. A certificate or
     * key that cannot be read throws to the caller, which logs it as an
     * error.
     */
    private async revocationListSignatureValid(
        revocationList: ProviderRevocationList,
        leaf: string,
    ): Promise<boolean> {
        const der = Buffer.from(leaf, "base64");
        const failed = (e: any) => {
            this.logger.debug(
                `${revocationListName(revocationList)} signature check failed: ${e?.message ?? e}`,
            );
            return false;
        };
        if (revocationList.type === "identifierList") {
            // The COSE_Sign1 alg is bound to the key's curve, as for mDOCs
            // and their status lists.
            const key = await mdocContext.x509.getPublicKey({
                certificate: new Uint8Array(der),
            });
            return revocationList.list.cwt
                .verifySignature({ key }, mdocContext.cose.sign1)
                .catch(failed);
        }
        const cert = new X509Certificate(der);
        const publicKey = cert.publicKey.export({ format: "jwk" }) as JWK;
        const crypto =
            this.cryptoImplementationService.getCryptoFromJwk(publicKey);
        const verifier = await crypto.getVerifier(publicKey);
        const [headerB64, payloadB64, signatureB64] =
            revocationList.jwt.split(".");
        return verifier(`${headerB64}.${payloadB64}`, signatureB64).catch(
            failed,
        );
    }

    /**
     * Verify the signature of a status list JWT or identifier list CWT
     * against the revocation certificates of the matched trusted entity, any
     * of which may sign it, or its wallet attestation (issuance) certificate
     * if it has no revocation certificate.
     * @param revocationList The status list JWT or identifier list to verify
     * @param matchedEntity The matched trusted entity
     * @param trustStore The trust store
     * @returns true if the signature is valid and from the trusted signer cert
     * @throws AttestationCertificateNotValid if the list is signed under
     * that certificate, but a certificate of its path, from the one that
     * signs the list to the trusted signer, is outside its validity period
     * @throws CertificateChainTooLong if the list's `x5c` holds more
     * certificates than `MAX_CERTIFICATE_CHAIN_LENGTH`
     * @throws CertificatePathLimitExceeded if the list's path is longer than
     * `MAX_CERTIFICATE_PATH_LENGTH` or not found within
     * `MAX_PATH_SIGNATURE_CHECKS` signature checks
     */
    private async verifyRevocationListSignature(
        revocationList: ProviderRevocationList,
        matchedEntity: MatchedTrustedEntity | null,
        trustStore: BuiltTrustStore | null,
    ): Promise<boolean> {
        try {
            const x5c = this.revocationListChain(revocationList);

            if (!x5c || x5c.length === 0) {
                return this.acceptWithoutChain(revocationList, matchedEntity);
            }

            const sigOk = await this.revocationListSignatureValid(
                revocationList,
                x5c[0],
            );
            if (!sigOk) {
                this.logger.debug(
                    `${revocationListName(revocationList)} signature invalid`,
                );
                return false;
            }

            // If no entity was matched (no trust list configured), accept if signature is valid
            if (!matchedEntity || !trustStore) {
                return true;
            }

            // The status list must be signed under one of the entity's
            // revocation certificates: every WalletSolution/Revocation
            // service, or else every EAA/Revocation service. An entity
            // without one must sign it under the certificate that its wallet
            // attestations are signed under. CA: a path that continues past it
            // is cut at the topmost listed signer CA. Pinned (non-CA): the leaf
            // must match. Every
            // certificate up to that signer must be within its validity
            // period: a list signed under an expired or not yet valid key is
            // rejected with the reason.
            let path: x509.X509Certificate[];
            let statusMatchesSigner: boolean;
            try {
                ({ path, matched: statusMatchesSigner } =
                    await this.x509ValidationService.matchAttestationStatusListSigner(
                        x5c,
                        matchedEntity,
                        trustStore.entities,
                    ));
            } catch (e: any) {
                if (isAttestationChainRejection(e)) throw e;
                this.logger.debug(
                    `${revocationListName(revocationList)} chain build failed: ${e?.message ?? e}`,
                );
                return false;
            }

            const entityId = matchedEntity.entity.entityId ?? "unknown";
            const kind =
                this.x509ValidationService.statusListSigners(matchedEntity)[0]
                    .serviceTypeIdentifier === matchedEntity.issuanceServiceType
                    ? "the wallet attestation certificate"
                    : "a revocation certificate";
            if (!statusMatchesSigner) {
                // Thumbprints of the path's ends, for the log only.
                const statusLeafThumb = await this.getThumbprint(path[0]);
                const statusEndThumb = await this.getThumbprint(path.at(-1)!);
                const name = revocationListName(revocationList);
                this.logger.warn(
                    `${name} is NOT signed by ${kind} from the same TrustedEntity. ` +
                        `Entity: ${entityId}, ` +
                        `${name} leaf cert: ${statusLeafThumb}, ` +
                        `${name} end cert: ${statusEndThumb}`,
                );
                return false;
            }

            this.logger.debug(
                `${revocationListName(revocationList)} verified against ${kind} from entity: ${entityId}`,
            );
            return true;
        } catch (e: any) {
            if (isAttestationChainRejection(e)) throw e;
            this.logger.error(
                `Error verifying ${revocationListName(revocationList).toLowerCase()} signature: ${e?.message ?? e}`,
            );
            return false;
        }
    }

    /**
     * Whether a revocation list without certificate chain is accepted: a
     * status list JWT without `x5c` only when no trust validation is
     * configured (no matched entity); an identifier list never, as it must
     * carry `x5chain` (EAA-6.2.10.1-08).
     */
    private acceptWithoutChain(
        revocationList: ProviderRevocationList,
        matchedEntity: MatchedTrustedEntity | null,
    ): boolean {
        if (!matchedEntity && revocationList.type === "statusList") {
            return true;
        }
        this.logger.warn(
            `${revocationList.type === "statusList" ? "Status list JWT missing x5c header" : "Identifier list missing protected x5chain header"} - cannot verify against trust chain`,
        );
        return false;
    }

    /**
     * Calculate the SHA-256 thumbprint of an X.509 certificate.
     */
    private async getThumbprint(cert: x509.X509Certificate): Promise<string> {
        const thumbBuffer = await cert.getThumbprint("SHA-256");
        return Buffer.from(thumbBuffer).toString("hex").toLowerCase();
    }
}
