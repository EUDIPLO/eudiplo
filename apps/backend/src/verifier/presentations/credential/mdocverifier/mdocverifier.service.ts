import { Injectable } from "@nestjs/common";
import { hex } from "@owf/identity-common";
import {
    DeviceRequest,
    DeviceResponse,
    DocRequest,
    IdentifierFoundInRevokedListError,
    ItemsRequest,
    type MobileSecurityObject,
    SessionTranscript,
    StatusListEntryNotValidError,
    VerificationError,
    Verifier,
    verifyIdentifierListToken,
    verifyStatusListToken,
} from "@owf/mdoc";
import * as x509 from "@peculiar/x509";
import { Span } from "nestjs-otel";
import { PinoLogger } from "nestjs-pino";
import { noteForSession } from "../../../../platform/observability/log-context.js";
import { VerificationProvenance } from "../../../../session/domain/session-outcome.js";
import {
    decodeBase64UrlStrict,
    MalformedBase64UrlError,
} from "../../../../shared/utils/base64url.util.js";
import { MalformedCborError } from "../../../../shared/utils/cbor-map-keys.js";
import {
    assertCertificateChainLength,
    CERTIFICATE_CHAIN_LENGTH_FAILURE,
    CertificateChainTooLong,
} from "../../../../shared/utils/certificate-chain-length.util.js";
import { CERTIFICATE_PATH_LIMIT_FAILURE } from "../../../../shared/utils/certificate-path.util.js";
import { MalformedStatusReferenceError } from "../../../../trust/domain/status-list-reference.js";
import {
    RevocationListUnavailableError,
    resolveRevocationPolicy,
} from "../../../../trust/revocation-policy.util.js";
import {
    InvalidStatusListTokenError,
    StatusListVerifierService,
} from "../../../../trust/status-list-verifier.service.js";
import { VerifierOptions } from "../../../../trust/types.js";
import { pidWithoutStatusProblem } from "../../domain/pid-status-requirement.js";
import {
    CERTIFICATE_PATH_CONSTRAINT_FAILURE,
    CERTIFICATE_VALIDITY_FAILURE,
    mdocContext,
    withFetch,
} from "../../mdoc-context.js";
import {
    ChainValidationResult,
    CredentialChainValidationService,
} from "../credential-chain-validation.service.js";
import {
    type FailureLevel,
    failureLogLevel,
    mapChainErrorToFailureType,
    statusFailureType,
    type VerificationFailureType,
} from "../verification-failure.js";
import { toProvenance } from "../verification-provenance.js";
import { assertUniqueDeviceResponseMapKeys } from "./cbor-map-keys.js";
import { flattenMdocClaims } from "./flatten-mdoc-claims.js";
import { toJsonClaims } from "./mdoc-claim-json.js";

/**
 * Session data for the standard OID4VP flow (direct_post or direct_post.jwt).
 */
type MdocSessionDataOid4vp = {
    protocol: "openid4vp";
    nonce: string;
    responseMode: string;
    clientId: string;
    responseUri: string;
    /** SHA-256 JWK thumbprint (raw bytes) of the verifier's JAR signing key. */
    jwkThumbprint?: Uint8Array;
};

/**
 * Session data for OID4VP via DC API (openid4vp-v1-unsigned, response_mode=dc_api.jwt).
 * Uses OID4VPDCAPIHandover transcript: SHA256(CBOR([origin, nonce, jwkThumbprint?])).
 */
type MdocSessionDataDcApi = {
    protocol: "dc_api";
    nonce: string;
    origin: string;
    jwkThumbprint?: Uint8Array;
};

/**
 * Session data for ISO 18013-7 Annex C (org-iso-mdoc via DC API).
 * The DCAPIHandover session transcript is pre-built by the caller.
 */
type MdocSessionDataIso18013 = {
    protocol: "iso-18013-7";
    /** Pre-built DCAPIHandover SessionTranscript for verifyDeviceResponse. */
    sessionTranscript: SessionTranscript;
};

export type MdocSessionData =
    MdocSessionDataOid4vp | MdocSessionDataDcApi | MdocSessionDataIso18013;

export type RequestedMdocClaimPath = string[];

export type MdocVerificationResult = {
    verified: boolean;
    claims: Record<string, unknown>;
    /**
     * The claims of a verified mDOC per namespace: a requested claim
     * `[namespace, element]` is checked against its own namespace.
     */
    claimsByNamespace?: Record<string, Record<string, unknown>>;
    payload: string;
    docType?: string;
    failureType?: VerificationFailureType;
    failureReason?: string;
    /** Trust provenance for a successful verification. */
    provenance?: VerificationProvenance;
};

/**
 * Error details extracted from an mDOC document for debugging.
 */
interface MdocErrorDetails {
    docType: string;
    issuerCertInfo: string;
    issuerThumbprint: string;
    issuerValidity: string;
    trustedCertsSummary: string;
}

/** What a refused `vp_token` entry is called in its failure reason. */
const PRESENTATION = "mDOC presentation";

/**
 * Failure types of the issuer chain that replace `signature_invalid` after
 * the chain probe in {@link MdocverifierService.handleVerificationError}: the
 * chain is missing, leads to no trusted certificate or is outside its validity
 * period. A revoked chain, or a trust list or CRL that cannot be loaded, is no
 * reason to give for a document whose signature does not verify.
 */
const SIGNATURE_PROBE_FAILURE_TYPES: ReadonlySet<VerificationFailureType> =
    new Set([
        "x5c_missing",
        "trust_chain_not_trusted",
        "no_trust_chain_to_root",
        "certificate_expired",
    ]);

@Injectable()
export class MdocverifierService {
    constructor(
        private readonly chainValidation: CredentialChainValidationService,
        private readonly statusListVerifier: StatusListVerifierService,
        private readonly logger: PinoLogger,
    ) {
        this.logger.setContext(MdocverifierService.name);
    }

    /**
     * Verifies an mDOC credential.
     * @param vp The base64url encoded device response
     * @param sessionData Session data for transcript generation
     * @param options Verification options including trust list
     * @returns Verification result with claims
     */
    @Span("mdoc.verify")
    async verify(
        vp: string,
        sessionData: MdocSessionData,
        options: VerifierOptions,
        requestedClaimPaths?: RequestedMdocClaimPath[],
    ): Promise<MdocVerificationResult> {
        try {
            const revocationPolicy = resolveRevocationPolicy(options);

            // 1) Decode the device response. Buffer.from would skip
            // characters outside the base64url alphabet (RFC 4648 Section 3.3).
            const uint8Array = decodeBase64UrlStrict(vp, PRESENTATION);
            const deviceResponse = decodeDeviceResponse(uint8Array);
            // The decoder keeps the last entry of a map that repeats a key,
            // so a repeated COSE header label is checked on the bytes.
            assertUniqueDeviceResponseMapKeys(uint8Array, deviceResponse);
            const mdocDocument = deviceResponse.documents?.[0];

            if (!mdocDocument) {
                throw new MalformedDeviceResponseError(
                    "mDOC document not found in device response",
                );
            }

            // 2) Extract claims from the issuer signed data
            const issuerSigned = mdocDocument.issuerSigned;
            const docType = mdocDocument.docType;

            // Collect claims from all available namespaces.
            // getPrettyClaims() requires an exact namespace string, so we iterate
            // the namespaces present in the credential rather than guessing from docType.
            const namespacesMap =
                issuerSigned.issuerNamespaces?.issuerNamespaces ??
                new Map<string, unknown>();
            // No prototype: a namespace may have any name, `__proto__`
            // included.
            const claimsByNamespace: Record<
                string,
                Record<string, unknown>
            > = Object.create(null);
            for (const [ns] of namespacesMap.entries()) {
                const prettyClaims = issuerSigned.getPrettyClaims(ns);
                if (prettyClaims) {
                    // Decoded CBOR values (maps, byte strings, bigints,
                    // tagged dates) as plain JSON for the session result.
                    claimsByNamespace[ns] = toJsonClaims(prettyClaims);
                }
            }
            const claims = flattenMdocClaims(
                claimsByNamespace,
                requestedClaimPaths,
            );

            // 3) Build the session transcript for verification
            let sessionTranscript: SessionTranscript | Uint8Array;
            if (sessionData.protocol === "iso-18013-7") {
                // DCAPIHandover: pre-built by Iso18013Service
                sessionTranscript = sessionData.sessionTranscript;
            } else if (sessionData.protocol === "dc_api") {
                // OID4VP DC API: SHA256 hash of CBOR([origin, nonce, jwkThumbprint?])
                sessionTranscript = await SessionTranscript.forOid4VpDcApi(
                    {
                        origin: sessionData.origin,
                        nonce: sessionData.nonce,
                        jwkThumbprint: sessionData.jwkThumbprint,
                    },
                    mdocContext,
                );
            } else {
                // Standard OID4VP: OpenID4VPHandover
                sessionTranscript = await SessionTranscript.forOid4Vp(
                    sessionData,
                    mdocContext,
                );
            }

            // 4) Build a device request (currently requesting all claims that were received)
            const deviceRequest = this.buildDeviceRequest(
                docType,
                requestedClaimPaths,
                claimsByNamespace,
            );

            const issuerX5Chain =
                mdocDocument?.issuerSigned?.issuerAuth?.x5chain;
            // Refused before the certificates are parsed below; @owf/mdoc
            // checks the length again in mdocContext, also for status lists.
            assertCertificateChainLength(issuerX5Chain ?? [], "x5chain");
            const trustedEntries =
                await this.chainValidation.getTrustedCertificateEntries(
                    options.trustListSource,
                );

            const normalizeDer = (certificate: Uint8Array): Uint8Array => {
                try {
                    const parsed = new x509.X509Certificate(certificate as any);
                    return new Uint8Array(parsed.rawData);
                } catch {
                    return certificate;
                }
            };

            // @owf/mdoc checks a status list against the status anchors of
            // the entry whose issuance anchor the credential chain ended at:
            // one entry per trusted issuance service, with the status list
            // signers paired with it. When LoTE issuance anchors are
            // available, pass only those instead of the presented x5chain.
            // Trust-list entries are DER already and share their status
            // arrays, so they are passed on without parsing them again.
            const presentedChain = (issuerX5Chain ?? []).map(normalizeDer);
            const anchorEntries =
                trustedEntries.length > 0 || presentedChain.length === 0
                    ? trustedEntries
                    : [{ issuance: presentedChain, status: presentedChain }];
            const buildTrustedCertificates = (attachStatus: boolean) =>
                anchorEntries.map(({ issuance, status }) => ({
                    issuance,
                    ...(attachStatus && status.length > 0 ? { status } : {}),
                }));

            // 5) Verify the device response (signature, device binding, etc.)
            // @owf/mdoc validates the issuer chain and the status list or
            // identifier list signer chain with mdocContext: signatures and
            // validity periods. Step 6 checks the issuer chain against the
            // trust list entries again via CredentialChainValidationService.
            // @owf/mdoc requires trusted status certificates when status validation data
            // is present in the credential. We attach status anchors unconditionally and
            // use revocation policy only to control fail-open/fail-closed behavior.
            const includeStatusCheck = revocationPolicy.enabled;

            // Status lists and identifier lists named in the presented MSO are
            // fetched under the outbound URL policy, not with the global
            // `fetch`. The message of a failed status check can contain the
            // list's URI (for a revoked identifier list, for example), so an
            // unavailable list is recorded here instead of being recognised by
            // the message.
            let revocationListUnavailable = false;
            // A list uri that is not a URI is not fetched, and a status list
            // that cannot be decompressed within its size limit is refused.
            // The library wraps these errors in one that reads like an
            // unavailable status list, so they are recorded here too.
            let refusedListReason: string | undefined;
            let refusedListLevel: FailureLevel = "error";
            const verificationContext = withFetch(async (input, init) => {
                try {
                    return await this.statusListVerifier.mdocFetch(
                        input,
                        init,
                        options.trustListSource?.tenantId ??
                            options.federationTrustSource?.tenantId,
                    );
                } catch (error) {
                    if (error instanceof RevocationListUnavailableError) {
                        revocationListUnavailable = true;
                    }
                    if (
                        error instanceof MalformedStatusReferenceError ||
                        error instanceof InvalidStatusListTokenError
                    ) {
                        refusedListReason = error.message;
                        // A malformed uri is the credential's fault.
                        refusedListLevel =
                            error instanceof MalformedStatusReferenceError
                                ? "warn"
                                : "error";
                    }
                    throw error;
                }
            });
            const attachStatusAnchorsForMdoc = true;
            let trustedCertificates = buildTrustedCertificates(
                attachStatusAnchorsForMdoc,
            );

            if (!revocationPolicy.enabled) {
                this.logger.debug(
                    "Revocation policy is disabled, but status anchors are still attached for mDOC library compatibility",
                );
                noteForSession(
                    "The credential's status was not checked: the status check is disabled",
                );
            }

            try {
                await this.logStatusValidationCertificates(
                    issuerX5Chain,
                    trustedEntries.flatMap((entry) => entry.issuance),
                    // Entries of a service type share one status array.
                    [
                        ...new Set(
                            [
                                ...new Set(
                                    trustedEntries.map((entry) => entry.status),
                                ),
                            ].flat(),
                        ),
                    ],
                    attachStatusAnchorsForMdoc,
                );
            } catch (error: any) {
                this.logger.debug(
                    `Skipping mDOC cert identifier debug logging: ${error?.message ?? error}`,
                );
            }

            try {
                await Verifier.verifyDeviceResponse(
                    {
                        deviceRequest,
                        deviceResponse,
                        sessionTranscript,
                        trustedCertificates,
                        status: { disableValidation: !includeStatusCheck },
                    },
                    verificationContext,
                );
            } catch (error) {
                if (refusedListReason) {
                    this.logger[refusedListLevel](
                        `mDOC verification failed: ${refusedListReason}`,
                    );
                    return {
                        verified: false,
                        claims: {},
                        payload: vp,
                        docType,
                        failureType: "verification_error",
                        failureReason: refusedListReason,
                    };
                }
                if (
                    !includeStatusCheck ||
                    revocationPolicy.failClosed ||
                    !revocationListUnavailable
                ) {
                    throw error;
                }

                this.logger.warn(
                    {
                        error:
                            error instanceof Error
                                ? error.message
                                : String(error),
                    },
                    "Status list or identifier list unavailable in best-effort mode, retrying mDOC verification without status check",
                );
                noteForSession(
                    `The credential's status could not be checked: ${error instanceof Error ? error.message : String(error)}; accepted in best-effort mode`,
                );

                trustedCertificates = buildTrustedCertificates(false);
                await Verifier.verifyDeviceResponse(
                    {
                        deviceRequest,
                        deviceResponse,
                        sessionTranscript,
                        trustedCertificates,
                        status: { disableValidation: true },
                    },
                    verificationContext,
                );

                // That retry skipped every status mechanism of the MSO, also
                // one whose list can be fetched: an mDOC revoked through its
                // identifier list must not pass because its status list is
                // down. Each mechanism is checked on its own; only the one
                // whose list is unavailable is let through.
                const status =
                    mdocDocument?.issuerSigned?.issuerAuth?.mobileSecurityObject
                        ?.status;
                const statusAnchors = [
                    ...new Set(anchorEntries.flatMap((entry) => entry.status)),
                ];
                const mechanisms = [
                    status?.statusList &&
                        (() =>
                            verifyStatusListToken(
                                {
                                    statusListInfo: status.statusList!,
                                    trustedCertificates: statusAnchors,
                                    checkFreshness: true,
                                },
                                verificationContext,
                            )),
                    status?.identifierList &&
                        (() =>
                            verifyIdentifierListToken(
                                {
                                    identifierListInfo: status.identifierList!,
                                    trustedCertificates: statusAnchors,
                                    checkFreshness: true,
                                },
                                verificationContext,
                            )),
                ].filter((check) => typeof check === "function");
                // Without status anchors the library cannot check a list.
                for (const check of statusAnchors.length > 0
                    ? mechanisms
                    : []) {
                    revocationListUnavailable = false;
                    try {
                        await check();
                    } catch (mechanismError) {
                        if (!revocationListUnavailable) throw mechanismError;
                    }
                }
            }

            // 6) Validate certificate chain using shared CredentialChainValidationService
            // This ensures consistent trust validation with SD-JWT-VC and other formats
            const chainResult = await this.validateIssuerCertificateChain(
                mdocDocument,
                options,
            );

            if (!chainResult.verified) {
                const failureType = this.mapChainErrorToFailureType(
                    chainResult.error,
                );
                if (chainResult.errorDetails) {
                    this.logger[failureLogLevel(failureType)](
                        `Certificate chain validation failed: ${chainResult.errorDetails}`,
                    );
                }

                const failureReason =
                    chainResult.errorDetails ||
                    chainResult.error ||
                    "Certificate chain validation failed";

                return {
                    verified: false,
                    claims,
                    payload: vp,
                    docType,
                    failureType,
                    failureReason,
                };
            }

            const statusProblem = includeStatusCheck
                ? this.checkStatusMechanism(
                      mdocDocument,
                      revocationPolicy.failClosed,
                      chainResult.pidIssuer ?? false,
                  )
                : undefined;
            if (statusProblem) {
                this.logger.warn(`mDOC verification failed: ${statusProblem}`);
                return {
                    verified: false,
                    claims: {},
                    payload: vp,
                    docType,
                    failureType: "verification_error",
                    failureReason: statusProblem,
                };
            }

            this.logger.debug(
                `MDL device response verified successfully for docType: ${docType}`,
            );

            return {
                verified: true,
                claims,
                claimsByNamespace,
                payload: vp,
                docType,
                provenance: toProvenance(chainResult.matchedEntity),
            };
        } catch (error: any) {
            return this.handleVerificationError(vp, error, options);
        }
    }

    /**
     * @owf/mdoc checks only the status list and identifier list of the MSO's
     * `status` and skips a `status` that names neither, as the SD-JWT VC
     * library does. An empty one is malformed (Token Status List Section
     * 6.3) and is rejected in every mode that checks status.
     *
     * Two cases leave a status the verifier could not check: strict mode
     * rejects them, best-effort mode logs them and accepts the credential.
     * - a `status` that names only another mechanism;
     * - no `status` in the MSO of a PID valid for more than 24 hours (see
     *   {@link pidWithoutStatusProblem}), from `validFrom` to `validUntil`.
     *   Other mDOCs without `status` cannot be revoked and are accepted.
     *
     * @param pid Whether the issuer is listed as a PID provider
     * @returns Why the credential is rejected, or `undefined`
     */
    private checkStatusMechanism(
        mdocDocument: any,
        failClosed: boolean,
        pid: boolean,
    ): string | undefined {
        const mso: MobileSecurityObject | undefined =
            mdocDocument?.issuerSigned?.issuerAuth?.mobileSecurityObject;
        const status = mso?.status;
        if (status?.statusList || status?.identifierList) {
            return undefined;
        }
        if (status?.encodedStructure.size === 0) {
            return "The MSO's status names no status mechanism";
        }
        const reason = status
            ? "The MSO's status contains no supported status mechanism, so its status could not be checked"
            : mso &&
              pidWithoutStatusProblem({
                  pid,
                  validFrom: epochSeconds(mso.validityInfo.validFrom),
                  validUntil: epochSeconds(mso.validityInfo.validUntil),
              });
        if (!reason) {
            return undefined;
        }
        if (failClosed) {
            return reason;
        }
        this.logger.warn(`${reason}; accepting it in best-effort mode`);
        noteForSession(`${reason}; accepted in best-effort mode`);
        return undefined;
    }

    /**
     * Validates the issuer certificate chain from the mDOC's IssuerAuth.
     * Extracts x5chain from the COSE Sign1 structure and validates it using
     * the shared CredentialChainValidationService.
     *
     * @param checkRevocation Whether the path is checked against its CRLs
     * under the revocation policy of `options`; `false` checks no CRL
     */
    private async validateIssuerCertificateChain(
        mdocDocument: any,
        options: VerifierOptions,
        { checkRevocation = true }: { checkRevocation?: boolean } = {},
    ): Promise<ChainValidationResult> {
        // An mDOC names no issuer entity, so OpenID Federation cannot bind
        // its signing key to trusted federation metadata.
        if (options.federationTrustSource) {
            return {
                verified: false,
                matchedEntity: null,
                error: "federation_not_supported",
                errorDetails:
                    "OpenID Federation trust is only supported for SD-JWT VCs; add an etsi_tl trusted authority for mso_mdoc",
            };
        }

        // Extract x5chain from IssuerAuth: @owf/cose reads the protected
        // header first, then the unprotected one.
        const issuerAuth = mdocDocument?.issuerSigned?.issuerAuth;
        const x5chain: Uint8Array[] | undefined = issuerAuth?.x5chain;

        if (!x5chain || x5chain.length === 0) {
            // No x5c in the credential
            if (options.policy?.requireX5c) {
                return {
                    verified: false,
                    matchedEntity: null,
                    error: "x5c_required",
                    errorDetails:
                        "Policy requires x5c but none was found in IssuerAuth",
                };
            }
            // If x5c not required, skip trust validation
            return { verified: true, matchedEntity: null };
        }

        // Convert Uint8Array[] to base64 string[] for CredentialChainValidationService
        const x5cBase64 = x5chain.map((cert) =>
            Buffer.from(cert).toString("base64"),
        );

        return this.chainValidation.validateChain(
            x5cBase64,
            options.trustListSource,
            {
                requireX5c: options.policy?.requireX5c,
                pinnedCertMode: options.policy?.pinnedCertMode ?? "leaf",
                revocation: checkRevocation
                    ? resolveRevocationPolicy(options)
                    : undefined,
            },
        );
    }

    /**
     * Handle verification errors with detailed logging.
     */
    private async handleVerificationError(
        vp: string,
        error: any,
        options: VerifierOptions,
    ): Promise<MdocVerificationResult> {
        const configuredTrustLists =
            options.trustListSource?.lotes?.map((l) => l.url).join(", ") ||
            "none configured";

        const details = await this.extractErrorDetails(vp, options);

        const errorDetails = [
            `Error: ${error?.message ?? error}`,
            `DocType: ${details.docType}`,
            `Issuer cert: ${details.issuerCertInfo}`,
            `Issuer thumbprint: ${details.issuerThumbprint}`,
            `Issuer validity: ${details.issuerValidity}`,
            `Configured trust lists: ${configuredTrustLists}`,
            `Trusted certs: ${details.trustedCertsSummary}`,
        ].join(" | ");

        let failureType = this.classifyVerificationError(error);
        this.logger[isRefusal(error) ? "warn" : "error"](
            `mDOC verification failed: ${errorDetails}`,
        );

        let failureReason = error?.message ?? String(error);

        // In some failing cases the mDOC library throws a signature-related error first,
        // even though the underlying trust chain is also not valid for the configured trust list.
        // Probe chain validation here to return a more actionable trust-specific reason.
        // Anyone can copy a trusted x5chain into a document with a broken
        // signature, so the probe fetches none of its CRLs and reports only
        // SIGNATURE_PROBE_FAILURE_TYPES.
        if (failureType === "signature_invalid") {
            try {
                const uint8Array = decodeBase64UrlStrict(vp, PRESENTATION);
                const deviceResponse = DeviceResponse.decode(uint8Array);
                const mdocDocument = deviceResponse.documents?.[0];

                if (mdocDocument) {
                    const chainResult =
                        await this.validateIssuerCertificateChain(
                            mdocDocument,
                            options,
                            { checkRevocation: false },
                        );
                    const chainFailureType = this.mapChainErrorToFailureType(
                        chainResult.error,
                    );

                    if (
                        !chainResult.verified &&
                        SIGNATURE_PROBE_FAILURE_TYPES.has(chainFailureType)
                    ) {
                        failureType = chainFailureType;
                        failureReason =
                            chainResult.errorDetails ||
                            chainResult.error ||
                            failureReason;

                        this.logger.warn(
                            `mDOC verification encountered signature error but trust chain check also failed: ${failureReason}`,
                        );
                    }
                }
            } catch (chainProbeError: any) {
                this.logger.debug(
                    `Could not probe chain failure after signature error: ${chainProbeError?.message ?? chainProbeError}`,
                );
            }
        }

        // An issuer listed only in a list discarded as outdated is not
        // trusted; name those lists so the session log tells it apart from an
        // issuer that is not listed at all.
        if (
            failureType === "trust_chain_not_trusted" ||
            failureType === "no_trust_chain_to_root"
        ) {
            const discarded =
                await this.chainValidation.discardedTrustListsDetail(
                    options.trustListSource,
                );
            if (discarded && !failureReason.includes(discarded)) {
                failureReason = `${failureReason} | ${discarded}`;
            }
        }

        return {
            verified: false,
            claims: {},
            payload: vp,
            docType:
                details.docType === "unknown" ? undefined : details.docType,
            failureType,
            failureReason,
        };
    }

    private mapChainErrorToFailureType(
        errorCode?: string,
    ): VerificationFailureType {
        return mapChainErrorToFailureType(errorCode);
    }

    private classifyVerificationError(error: any): VerificationFailureType {
        // Not by its message, which names the structure ("DeviceSignature")
        // and a map key the wallet chose.
        if (
            error instanceof MalformedCborError ||
            error instanceof MalformedBase64UrlError
        ) {
            return "verification_error";
        }

        // A status list or identifier list that says the mDOC is not valid
        // (revoked or suspended) is a statement about the credential, not a
        // list that could not be loaded. @owf/mdoc reports it as data; its
        // message names the status list and would read as unavailable below.
        const revocation = revocationFailureType(error);
        if (revocation) {
            return revocation;
        }

        const message = String(error?.message ?? error).toLowerCase();

        // A certificate of the issuer or status list path outside its
        // validity period. Checked first: the message also carries the
        // certificate subjects, whose words would decide otherwise.
        if (CERTIFICATE_VALIDITY_FAILURE.test(message)) {
            return "certificate_expired";
        }

        // A path that breaks an RFC 5280 constraint is no valid path to a
        // trusted certificate, as in the SD-JWT VC chain check.
        if (CERTIFICATE_PATH_CONSTRAINT_FAILURE.test(message)) {
            return "no_trust_chain_to_root";
        }

        // A path past MAX_CERTIFICATE_PATH_LENGTH or MAX_PATH_SIGNATURE_CHECKS
        // is a chain that cannot be built, not an invalid signature, which
        // the words "signature checks" would decide otherwise. An x5chain
        // past MAX_CERTIFICATE_CHAIN_LENGTH is refused, not unavailable,
        // although @owf/mdoc names the status list in the message.
        if (
            CERTIFICATE_PATH_LIMIT_FAILURE.test(message) ||
            CERTIFICATE_CHAIN_LENGTH_FAILURE.test(message)
        ) {
            return "verification_error";
        }

        if (message.includes("signature")) {
            return "signature_invalid";
        }

        // @owf/mdoc reports an untrusted issuer from inside verifyDeviceResponse
        // as "No trusted certificate was found while validating the X.509
        // chain", which never reaches mapChainErrorToFailureType. Left
        // unclassified it surfaces as a generic verification error, which erases
        // the distinction a relying party most needs — a malformed or expired
        // credential versus an issuer that is simply not trusted. For age
        // verification those call for opposite actions.
        if (
            /no trusted certificate|trust\s*chain|trusted\s*root|trusted\s*entity/.test(
                message,
            )
        ) {
            return "trust_chain_not_trusted";
        }

        if (message.includes("status list") || message.includes("trust list")) {
            return "trust_list_unavailable";
        }

        return "verification_error";
    }

    /**
     * Extract error details from the mDOC document for debugging.
     */
    private async extractErrorDetails(
        vp: string,
        options: VerifierOptions,
    ): Promise<MdocErrorDetails> {
        const details: MdocErrorDetails = {
            docType: "unknown",
            issuerCertInfo: "unknown",
            issuerThumbprint: "unknown",
            issuerValidity: "unknown",
            trustedCertsSummary: "unknown",
        };

        try {
            const uint8Array = decodeBase64UrlStrict(vp, PRESENTATION);
            const deviceResponse = DeviceResponse.decode(uint8Array);
            const mdocDoc = deviceResponse.documents?.[0];

            if (mdocDoc?.docType) {
                details.docType = mdocDoc.docType;
            }

            // Extract issuer certificate info from the MSO
            await this.extractIssuerCertInfo(mdocDoc, details);

            // Summarize trusted certificates
            details.trustedCertsSummary = await this.summarizeTrustedCerts(
                options.trustListSource,
            );
        } catch (parseError: any) {
            this.logger.debug(
                `Could not extract additional debug info: ${parseError?.message ?? parseError}`,
            );
        }

        return details;
    }

    /**
     * Extract issuer certificate information from the mDOC document.
     */
    private async extractIssuerCertInfo(
        mdocDoc: any,
        details: MdocErrorDetails,
    ): Promise<void> {
        const issuerAuth = mdocDoc?.issuerSigned?.issuerAuth;
        if (!issuerAuth) return;

        const x5chain = issuerAuth?.x5chain;
        if (!x5chain?.length) return;

        try {
            const leafCertBytes = x5chain[0];
            const leafCert = new x509.X509Certificate(leafCertBytes);
            const thumbprint = await leafCert.getThumbprint("SHA-256");

            details.issuerThumbprint = hex.encode(new Uint8Array(thumbprint));
            details.issuerValidity = `${leafCert.notBefore.toISOString()} - ${leafCert.notAfter.toISOString()}`;
            details.issuerCertInfo = `subject="${leafCert.subject}", issuer="${leafCert.issuer}"`;
        } catch {
            // Ignore certificate parsing errors
        }
    }

    /**
     * Summarize trusted certificates for error logging.
     */
    private async summarizeTrustedCerts(
        trustListSource: VerifierOptions["trustListSource"],
    ): Promise<string> {
        const trustedCerts = (
            await this.chainValidation.getTrustedCertificateEntries(
                trustListSource,
            )
        ).flatMap((entry) => entry.issuance);

        if (trustedCerts.length === 0) {
            return "none loaded";
        }

        const certSummaries: string[] = [];
        for (const certBuf of trustedCerts.slice(0, 5)) {
            try {
                const cert = new x509.X509Certificate(new Uint8Array(certBuf));
                const thumb = hex.encode(
                    new Uint8Array(await cert.getThumbprint("SHA-256")),
                );
                certSummaries.push(
                    `${cert.subject} (${thumb.substring(0, 16)}...)`,
                );
            } catch {
                // Skip invalid certs
            }
        }

        let summary =
            certSummaries.length > 0 ? certSummaries.join("; ") : "none valid";
        if (trustedCerts.length > 5) {
            summary += ` ...and ${trustedCerts.length - 5} more`;
        }

        return summary;
    }

    /**
     * Logs certificate identifiers used by mDOC status verification to help diagnose
     * trust-anchor / status-anchor mismatches.
     */
    private async logStatusValidationCertificates(
        issuerX5Chain: Uint8Array[] | undefined,
        trustedIssuanceAnchors: Uint8Array[],
        trustedStatusAnchors: Uint8Array[],
        statusAnchorsAttached: boolean,
    ): Promise<void> {
        const toDebug = async (certBytes: Uint8Array) => {
            try {
                const cert = new x509.X509Certificate(certBytes as any);
                const thumbprint = hex.encode(
                    new Uint8Array(await cert.getThumbprint("SHA-256")),
                );
                const ski = this.extractExtensionKeyId(
                    cert.getExtension("2.5.29.14") as any,
                );
                const aki = this.extractExtensionKeyId(
                    cert.getExtension("2.5.29.35") as any,
                );

                return {
                    subject: cert.subject,
                    issuer: cert.issuer,
                    thumbprint,
                    ski,
                    aki,
                };
            } catch (error: any) {
                return {
                    parseError: error?.message ?? String(error),
                };
            }
        };

        const [issuerChain, issuanceAnchors, statusAnchors] = await Promise.all(
            [
                Promise.all((issuerX5Chain ?? []).map((cert) => toDebug(cert))),
                Promise.all(
                    trustedIssuanceAnchors.map((cert) => toDebug(cert)),
                ),
                Promise.all(trustedStatusAnchors.map((cert) => toDebug(cert))),
            ],
        );

        this.logger.debug(
            {
                statusAnchorsAttached,
                issuerChain,
                trustedIssuanceAnchors: issuanceAnchors,
                trustedStatusAnchors: statusAnchors,
            },
            "mDOC status validation certificate identifiers (SKI/AKI)",
        );
    }

    private extractExtensionKeyId(
        extension: { keyId?: string } | undefined,
    ): string | undefined {
        const keyId = extension?.keyId;
        return typeof keyId === "string" && keyId.length > 0
            ? keyId.toLowerCase()
            : undefined;
    }

    /**
     * Build a device request based on the docType and received claims.
     * This creates a request that matches what was received for verification.
     */
    private buildDeviceRequest(
        docType: string,
        requestedClaimPaths: RequestedMdocClaimPath[] | undefined,
        claimsByNamespace: Record<string, Record<string, unknown>>,
    ): DeviceRequest {
        // Prefer original DCQL claim paths because deviceAuth is bound to the
        // request semantics, not just the disclosed claims returned by the wallet.
        // Collected in maps: a configured path or the wallet's docType may
        // be any string, `__proto__` included, and must never be written to
        // an object's prototype.
        const requested = new Map<string, Map<string, boolean>>();
        const request = (namespace: string, element: string) => {
            const elements = requested.get(namespace) ?? new Map();
            elements.set(element, true);
            requested.set(namespace, elements);
        };

        for (const path of requestedClaimPaths ?? []) {
            if (path.length === 0) {
                continue;
            }
            request(
                String(path.length > 1 ? path[0] : docType),
                path.length > 1 ? path.slice(1).join(".") : String(path[0]),
            );
        }

        if (requested.size === 0) {
            // Fallback: build namespace map from disclosed claims.
            // This is less strict than using original DCQL but keeps compatibility
            // for flows where no explicit mDOC claims were requested.
            for (const ns of Object.keys(claimsByNamespace)) {
                for (const claimKey of Object.keys(claimsByNamespace[ns])) {
                    request(ns, claimKey);
                }
            }
        }

        // `Object.fromEntries` defines own properties, whatever the key.
        const namespaces: Record<
            string,
            Record<string, boolean>
        > = Object.fromEntries(
            [...requested].map(([namespace, elements]) => [
                namespace,
                Object.fromEntries(elements),
            ]),
        );

        return DeviceRequest.create({
            docRequests: [
                DocRequest.create({
                    itemsRequest: ItemsRequest.create({
                        docType,
                        namespaces,
                    }),
                }),
            ],
        });
    }
}

/** A date as epoch seconds. */
function epochSeconds(date: Date): number {
    return Math.floor(date.getTime() / 1000);
}

/** The wallet sent something that is no device response with a document. */
class MalformedDeviceResponseError extends Error {}

function decodeDeviceResponse(bytes: Uint8Array): DeviceResponse {
    try {
        return DeviceResponse.decode(bytes);
    } catch (error) {
        throw new MalformedDeviceResponseError(
            error instanceof Error ? error.message : String(error),
            { cause: error },
        );
    }
}

/**
 * Whether a check found the mDOC at fault. Anything else is worth an error in
 * the log: a status list or identifier list that could not be fetched or
 * verified, and errors nobody expected. The failure type does not tell them
 * apart: a list with a broken signature is `signature_invalid` as well.
 */
function isRefusal(error: unknown): boolean {
    if (
        error instanceof MalformedCborError ||
        error instanceof MalformedBase64UrlError ||
        error instanceof MalformedDeviceResponseError ||
        error instanceof CertificateChainTooLong ||
        revocationFailureType(error)
    ) {
        return true;
    }
    return (
        error instanceof VerificationError &&
        error.assessment.check !== "Status information must be valid"
    );
}

/**
 * The failure type when @owf/mdoc refused the mDOC because its status list
 * entry is not Valid or its identifier is in the identifier list, as opposed
 * to a list that could not be fetched or verified; otherwise `undefined`.
 */
function revocationFailureType(
    error: unknown,
): VerificationFailureType | undefined {
    // Thrown as they are by the check of one status mechanism on its own
    // (best-effort retry): the same outcome as on the usual path.
    if (error instanceof IdentifierFoundInRevokedListError) {
        return "credential_revoked";
    }
    if (error instanceof StatusListEntryNotValidError) {
        return statusFailureType(error.status);
    }
    if (!(error instanceof VerificationError)) {
        return undefined;
    }
    const result = error.assessment.result;
    switch (result?.type) {
        case "statusListEntryNotValid":
            return statusFailureType(result.status);
        case "identifierListEntryRevoked":
            return "credential_revoked";
        default:
            return undefined;
    }
}
