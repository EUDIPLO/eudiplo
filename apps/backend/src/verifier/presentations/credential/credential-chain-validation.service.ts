import { Inject, Injectable } from "@nestjs/common";
import * as x509 from "@peculiar/x509";
import { PinoLogger } from "nestjs-pino";
import { noteForSession } from "../../../platform/observability/log-context.js";
import { CertificateChainTooLong } from "../../../shared/utils/certificate-chain-length.util.js";
import { CertificatePathLimitExceeded } from "../../../shared/utils/certificate-path.util.js";
import {
    assertCertificatePathConstraints,
    CertificatePathConstraintViolation,
} from "../../../shared/utils/certificate-path-constraints.util.js";
import { parseX509Certificate } from "../../../shared/utils/x509-certificate-cache.js";
import {
    type CrlCheck,
    crlCheckEnds,
    crlChecksBelow,
} from "../../../trust/domain/issuer-path-crl-checks.js";
import { getRevocationServices } from "../../../trust/domain/status-list-signers.js";
import {
    describeDiscardedTrustLists,
    discardedTrustListsAdjective,
} from "../../../trust/domain/trust-list-freshness.js";
import {
    CERTIFICATE_PATH_REVOCATION,
    type CertificatePathRevocation,
    type CertificateRevocationStatus,
} from "../../../trust/ports/certificate-path-revocation.js";
import {
    BuiltTrustStore,
    TrustStoreService,
} from "../../../trust/trust-store.service.js";
import {
    credentialIssuerServiceTypes,
    isCredentialIssuerServiceType,
    ServiceTypeIdentifiers,
    TrustedEntity,
    TrustListSource,
} from "../../../trust/types.js";
import {
    MatchedTrustedEntity,
    ServiceTypeFilter,
    X509ValidationService,
} from "../../../trust/x509-validation.service.js";

/**
 * Raised when a trust list WAS configured for a credential but could not be
 * turned into a usable trust store — the fetch/parse/signature check failed, or
 * every one of its lists is past its `NextUpdate`.
 *
 * This is deliberately distinct from "no trust list configured": the latter is a
 * legitimate opt-out (trust validation is opt-in per credential), whereas this
 * error means a requested security control is unavailable and verification MUST
 * fail closed rather than silently accept the credential.
 */
class TrustListUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TrustListUnavailableError";
    }
}

/**
 * How long the CRL check of a presented issuer path may take in all. The
 * issuer's CA chooses the CRL distribution points, and each download has
 * its own timeout, so the response to the wallet waits at most this long.
 * A certificate whose check has not finished by then counts as one whose
 * CRL cannot be fetched.
 */
export const PATH_REVOCATION_DEADLINE_MS = 15_000;

/**
 * Error-detail line naming the lists left out of the store as outdated, or as
 * unavailable Trusted Lists reached through a list of trusted lists, so an
 * operator can tell a lapsed list from an issuer that is not listed.
 */
function discardedDetail(store: BuiltTrustStore): string[] {
    return store.discarded.length > 0
        ? [
              `Discarded ${discardedTrustListsAdjective(store.discarded)} trust lists (their issuers are not trusted): ${describeDiscardedTrustLists(store.discarded)}`,
          ]
        : [];
}

/**
 * Error detail for an `x5c` that `parseX5c` refused: the length limit's own
 * message, or why a certificate could not be parsed.
 */
function invalidX5cDetail(error: any): string {
    return error instanceof CertificateChainTooLong
        ? error.message
        : `Failed to parse x5c chain: ${error?.message ?? error}`;
}

/**
 * Why the part of `path` a trust decision in `matchMode` rests on breaks an
 * RFC 5280 constraint ({@link assertCertificatePathConstraints}), or
 * undefined: up to the listed certificate at the path end, only the signing
 * certificate when it is pinned.
 */
function pathConstraintViolation(
    path: x509.X509Certificate[],
    matchMode: MatchedTrustedEntity["matchMode"],
): CertificatePathConstraintViolation | undefined {
    try {
        assertCertificatePathConstraints(
            matchMode === "leaf-pinned" ? path.slice(0, 1) : path,
        );
        return undefined;
    } catch (error) {
        if (error instanceof CertificatePathConstraintViolation) return error;
        throw error;
    }
}

/**
 * The certificates of `path` to check against CRLs, up to the topmost of
 * `ends` ({@link crlChecksBelow}). When that part breaks an RFC 5280
 * constraint, only the signing certificate: with a signing key under a
 * listed CA, which is no CA itself, the presenter can issue certificates
 * that lead there, and each would make the backend fetch the CRLs it names.
 */
function crlChecksOfPath(
    path: x509.X509Certificate[],
    ends: x509.X509Certificate[],
): CrlCheck[] {
    const checks = crlChecksBelow(path, ends);
    const trusted = path.slice(0, checks.length + 1);
    return pathConstraintViolation(trusted, "ca") ? checks.slice(0, 1) : checks;
}

/**
 * Policy options for certificate chain validation.
 */
export interface ChainValidationPolicy {
    /** Whether to require x5c header in the credential */
    requireX5c?: boolean;
    /** How to match pinned certificates: "leaf" or "pathEnd" */
    pinnedCertMode?: "leaf" | "pathEnd";
    /** Whether to verify status list (revocation) */
    verifyStatusList?: boolean;
    /**
     * Whether to check the certificates of the issuer's path against the
     * CRLs their CRL distribution points name, and whether a CRL that
     * cannot be fetched or verified rejects the credential. Unset: no CRL
     * check. See {@link CredentialChainValidationService.validateChain}.
     */
    revocation?: { enabled: boolean; failClosed: boolean };
}

/**
 * A trust anchor entry of the mdoc library: issuance certificates and the
 * certificates the status lists of credentials issued under them must be
 * signed under.
 */
export interface MdocTrustedCertificates {
    issuance: Uint8Array[];
    status: Uint8Array[];
}

/**
 * An mdoc trust anchor entry and the service type it was listed with.
 * `issuerSigns` marks an entry whose `status` is the issuance certificate
 * itself, because its entity lists no revocation service for the type.
 */
export interface TypedMdocEntry {
    serviceType: string;
    entry: MdocTrustedCertificates;
    issuerSigns: boolean;
}

/**
 * The entries of `typed`, those of one issuance certificate and service type
 * merged into the first of them with the `status` certificates of all, each
 * once. The mdoc library takes the status signers of the first entry whose
 * issuance certificate ends the chain; without the merge, a second entity
 * that lists the same issuer with the same service type could not sign its
 * status lists. As in `getSharedStatusListSigners`, the issuance certificate
 * signs only when no entry of the group names revocation certificates: an
 * entry with `issuerSigns` adds nothing once another one does. Entries of the
 * same entity and type share one `status` array, which is added once, so the
 * work stays linear in the size of the list.
 */
export function mergeEntriesSharingCertificate(
    typed: TypedMdocEntry[],
): MdocTrustedCertificates[] {
    const groups = new Map<
        string,
        {
            issuance: Uint8Array[];
            revocationArrays: Set<Uint8Array[]>;
            issuerStatus?: Uint8Array[];
        }
    >();
    for (const { serviceType, entry, issuerSigns } of typed) {
        const key = `${serviceType} ${Buffer.from(entry.issuance[0]).toString("hex")}`;
        let group = groups.get(key);
        if (!group) {
            group = { issuance: entry.issuance, revocationArrays: new Set() };
            groups.set(key, group);
        }
        if (issuerSigns) {
            group.issuerStatus ??= entry.status;
        } else {
            group.revocationArrays.add(entry.status);
        }
    }
    return [...groups.values()].map(
        ({ issuance, revocationArrays, issuerStatus }) => {
            if (revocationArrays.size === 0) {
                return { issuance, status: issuerStatus ?? [] };
            }
            if (revocationArrays.size === 1) {
                return { issuance, status: [...revocationArrays][0] };
            }
            const status = new Map<string, Uint8Array>();
            for (const certs of revocationArrays) {
                for (const cert of certs) {
                    const hex = Buffer.from(cert).toString("hex");
                    if (!status.has(hex)) status.set(hex, cert);
                }
            }
            return { issuance, status: [...status.values()] };
        },
    );
}

/**
 * Result of a status list signer check: `error` is a
 * {@link ChainValidationResult.error} code.
 */
export interface StatusListSignatureResult {
    verified: boolean;
    error?: string;
    errorDetails?: string;
}

/**
 * Result of certificate chain validation.
 */
export interface ChainValidationResult {
    /** Whether the chain is valid */
    verified: boolean;
    /** The matched trusted entity (if any) */
    matchedEntity: MatchedTrustedEntity | null;
    /** Error message if validation failed */
    error?: string;
    /** Detailed error information for debugging */
    errorDetails?: string;
    /**
     * The validated path, leaf first, when the chain matched a trusted
     * entity of the trust list.
     */
    path?: x509.X509Certificate[];
    /**
     * Whether the path matches a PID issuance service of the trust lists,
     * also when `matchedEntity` is another service the same certificate is
     * listed with. A credential under it counts as a PID.
     */
    pidIssuer?: boolean;
}

/** What a chain that matched a trusted entity was matched with. */
interface MatchedChainInput {
    presented: x509.X509Certificate[];
    /** The path as built, before it was cut at the topmost listed CA */
    builtPath: x509.X509Certificate[];
    /** The certificates of all trust-list services, those of the requested types first */
    anchors: x509.X509Certificate[];
    store: BuiltTrustStore;
}

/**
 * Shared service for certificate chain validation.
 * Used by both mDOC and SD-JWT-VC verifiers to ensure consistent behavior.
 *
 * Responsibilities:
 * - X.509 certificate chain building and validation
 * - Trust anchor matching against trust lists: LoTEs and ETSI TS 119 612
 *   Trusted Lists
 * - Status list (revocation) verification
 * - Detailed error reporting
 */
@Injectable()
export class CredentialChainValidationService {
    constructor(
        private readonly trustStore: TrustStoreService,
        private readonly x509v: X509ValidationService,
        private readonly logger: PinoLogger,
        @Inject(CERTIFICATE_PATH_REVOCATION)
        private readonly revocation: CertificatePathRevocation,
    ) {
        this.logger.setContext(CredentialChainValidationService.name);
    }

    /**
     * Validate a certificate chain against the trust store. The chain must
     * match a service of {@link credentialIssuerServiceTypes}, compared
     * exactly: a PID, Pub-EAA or EAA issuance service of a LoTE or a granted
     * qualified QEAA service of a Trusted List, never, for example, the
     * `WalletSolution/Issuance` service of the same entity.
     *
     * With `policy.revocation` enabled, the certificates below the listed
     * certificate ({@link crlChecks}) are then checked against their CRLs
     * ({@link pathRevocationFailure}).
     *
     * @param x5c The x5c chain from the credential (base64 DER encoded)
     * @param trustListSource The trust list source configuration
     * @param policy Validation policy options
     * @returns Validation result with matched entity information
     */
    async validateChain(
        x5c: string[],
        trustListSource: TrustListSource | undefined,
        policy: ChainValidationPolicy = {},
    ): Promise<ChainValidationResult> {
        const { matchedWith, ...result } = await this.validateChainPreferring(
            x5c,
            trustListSource,
            policy,
            credentialIssuerServiceTypes,
            [],
        );
        if (!policy.revocation?.enabled || !matchedWith) {
            return result;
        }
        let checks: CrlCheck[];
        try {
            checks = await this.crlChecks(
                matchedWith,
                policy.pinnedCertMode ?? "leaf",
            );
        } catch (error) {
            // The presenter can make this path fail, for example with
            // certificates that issue each other in a circle. It must not
            // end the CRL check, so the credential is rejected.
            return this.chainBuildFailed(
                matchedWith.presented,
                matchedWith.store,
                trustListSource,
                error,
            );
        }
        return (
            (await this.pathRevocationFailure(
                checks,
                policy.revocation.failClosed,
            )) ?? result
        );
    }

    /**
     * The certificates of a matched chain to check against CRLs, each with
     * its issuer: those below a listed CA that ends the check
     * ({@link crlCheckEnds}), in the path as built and, unless that one ends
     * at such a CA, also in the path built again with the listed CAs ahead
     * of the presented certificates.
     *
     * The presenter chooses the certificates of an mDOC's unsigned
     * `x5chain`, and whoever holds a stolen signing key also those of an
     * `x5c`. Anyone can issue a certificate with the subject and key of a
     * listed CA; the path as built, which prefers presented certificates,
     * then goes past that CA, and a revoked certificate below it would
     * escape the check. The second path adds checks and never drops one,
     * and it does not change which entity matched.
     *
     * A chain that leaves out an intermediate the lists do not name, or
     * replaces it, does not lead to the listed CA in either path: a pinned
     * signing certificate is then left to the trust list.
     * @throws if the second path cannot be built
     */
    private async crlChecks(
        { presented, builtPath, anchors, store }: MatchedChainInput,
        pinnedCertMode: "leaf" | "pathEnd",
    ): Promise<CrlCheck[]> {
        const leaf = builtPath[0];
        const ends = crlCheckEnds(
            leaf,
            this.x509v.listedCertificates(
                store.entities,
                credentialIssuerServiceTypes,
            ),
            pinnedCertMode,
        );
        if (ends.length === 0) {
            return [];
        }
        const checks = crlChecksOfPath(builtPath, ends);
        const builtEnd = builtPath.at(-1)!;
        if (ends.some((end) => end.equal(builtEnd))) {
            return checks;
        }
        const listedFirst = await this.x509v.buildPath(
            leaf,
            [],
            [
                ...anchors.filter((cert) => this.x509v.isCaCert(cert)),
                ...presented,
            ],
        );
        // A certificate both paths hold below different copies of its issuer
        // is checked with each: a copy without the cRLSign key usage
        // verifies no CRL.
        const added = crlChecksOfPath(listedFirst, ends).filter(
            ({ cert, issuer }) =>
                !checks.some(
                    (check) =>
                        check.cert.equal(cert) && check.issuer.equal(issuer),
                ),
        );
        return [...checks, ...added];
    }

    /**
     * Checks certificates of the issuer's path ({@link crlChecks}) against
     * the CRLs their CRL distribution points name (RFC 5280, section 6.3).
     * The listed certificate is not among them: the trust list vouches for
     * it and drops it to revoke it. A certificate without a CRL distribution
     * point is not checked. Each CRL must be signed by the issuer of the
     * checked certificate ({@link CertificatePathRevocation}).
     *
     * A revoked certificate rejects the credential in every mode. A CRL that
     * cannot be fetched, is outdated or does not verify rejects it only with
     * `failClosed`, as an unavailable status list does. So does a check that
     * rejects or has not finished after {@link PATH_REVOCATION_DEADLINE_MS}.
     *
     * @returns the failure, or `undefined` if the credential passes
     */
    private async pathRevocationFailure(
        checks: CrlCheck[],
        failClosed: boolean,
    ): Promise<ChainValidationResult | undefined> {
        if (checks.length === 0) {
            return undefined;
        }
        const finished: Array<CertificateRevocationStatus | undefined> = [];
        let deadline: NodeJS.Timeout | undefined;
        try {
            await Promise.race([
                Promise.all(
                    checks.map(async ({ cert, issuer }, index) => {
                        try {
                            finished[index] =
                                await this.revocation.checkRevocation(
                                    cert,
                                    issuer,
                                );
                        } catch (error) {
                            finished[index] = {
                                isValid: false,
                                error: `revocation check failed: ${error instanceof Error ? error.message : String(error)}`,
                            };
                        }
                    }),
                ),
                new Promise<void>((resolve) => {
                    deadline = setTimeout(
                        resolve,
                        PATH_REVOCATION_DEADLINE_MS,
                    ).unref();
                }),
            ]);
        } finally {
            clearTimeout(deadline);
        }
        const results = checks.map(({ cert }, index) => ({
            cert,
            result: finished[index] ?? {
                isValid: false,
                error: `CRL check did not finish within ${PATH_REVOCATION_DEADLINE_MS / 1000} s`,
            },
        }));

        const revoked = results.find(({ result }) => result.revokedAt);
        if (revoked) {
            const { cert, result } = revoked;
            const reasonSuffix = result.reason
                ? `, reason=${result.reason}`
                : "";
            return {
                verified: false,
                matchedEntity: null,
                error: "certificate_revoked",
                errorDetails: `Certificate revoked: subject="${cert.subject}", serialNumber=${cert.serialNumber}, revokedAt=${result.revokedAt!.toISOString()}${reasonSuffix}`,
            };
        }

        const unchecked = results.filter(({ result }) => !result.isValid);
        if (unchecked.length === 0) {
            return undefined;
        }
        const errorDetails = `Revocation of the issuer certificate path could not be checked: ${unchecked
            .map(
                ({ cert, result }) =>
                    `subject="${cert.subject}": ${result.error ?? "no CRL could be checked"}`,
            )
            .join("; ")}`;
        if (failClosed) {
            return {
                verified: false,
                matchedEntity: null,
                error: "certificate_revocation_unavailable",
                errorDetails,
            };
        }
        this.logger.warn(
            `${errorDetails}; accepting the credential in best-effort mode`,
        );
        noteForSession(`${errorDetails}; accepted in best-effort mode`);
        return undefined;
    }

    /**
     * The listed CAs that may end a path in {@link validateChainPreferring}:
     * the preferred anchors, or else the certificates of the requested
     * service types.
     */
    private pathEndCandidates(
        preferredAnchors: Array<{ certValue: string }>,
        entities: TrustedEntity[],
        serviceTypeFilter: ServiceTypeFilter,
    ): x509.X509Certificate[] {
        if (preferredAnchors.length > 0) {
            return this.x509v.parseTrustAnchors(preferredAnchors);
        }
        return this.x509v.listedCertificates(entities, serviceTypeFilter);
    }

    /**
     * The match of `leaf` as a pinned end-entity certificate instead of
     * `firstListed`, when the path as built goes on past the listed CA it
     * was cut at (`pastListedCa`): the CA matches only because of that cut,
     * whichever of the two the trust list names first. `firstListed` in every
     * other case, also when no entity pins `leaf`.
     *
     * Only the entities that pin `leaf` are searched, so a certificate of
     * another entity that does not parse cannot fail a credential that also
     * matches a listed CA. One of a pinning entity does: its status list
     * signers cannot be told.
     */
    private async preferPinnedLeaf(
        firstListed: MatchedTrustedEntity,
        leaf: x509.X509Certificate,
        pastListedCa: boolean,
        entities: TrustedEntity[],
        pinnedCertMode: "leaf" | "pathEnd",
        serviceTypeFilter: ServiceTypeFilter,
    ): Promise<MatchedTrustedEntity> {
        if (
            !pastListedCa ||
            firstListed.matchMode !== "ca" ||
            pinnedCertMode !== "leaf" ||
            this.x509v.isCaCert(leaf)
        ) {
            return firstListed;
        }
        const pinning = entities.filter((entity) =>
            this.x509v
                .listedCertificates([entity], serviceTypeFilter)
                .some((cert) => cert.equal(leaf)),
        );
        const pinned = await this.x509v.pathMatchesTrustedEntities(
            [leaf],
            pinning,
            "leaf",
            serviceTypeFilter,
        );
        return pinned ?? firstListed;
    }

    /**
     * {@link validateChain} against the services of `serviceTypeFilter`,
     * trying `preferredAnchors` as path anchors before all other trust-list
     * certificates. The status list check uses it with the status list
     * signers of the entity the status list must belong to. A chain that
     * matched comes with `matchedWith`, for {@link crlChecks}.
     */
    private async validateChainPreferring(
        x5c: string[],
        trustListSource: TrustListSource | undefined,
        policy: ChainValidationPolicy,
        serviceTypeFilter: ServiceTypeFilter,
        preferredAnchors: Array<{ certValue: string }>,
    ): Promise<ChainValidationResult & { matchedWith?: MatchedChainInput }> {
        const { requireX5c = false, pinnedCertMode = "leaf" } = policy;

        // 1) Check x5c requirement
        if (!x5c || x5c.length === 0) {
            if (requireX5c) {
                return {
                    verified: false,
                    matchedEntity: null,
                    error: "x5c_required",
                    errorDetails: "Policy requires x5c but none was provided",
                };
            }
            // No x5c and not required - skip trust validation
            return { verified: true, matchedEntity: null };
        }

        // 2) Parse the presented certificate chain, refusing one longer than
        // MAX_CERTIFICATE_CHAIN_LENGTH, also when no trust list is configured
        let presented: x509.X509Certificate[];
        try {
            presented = this.x509v.parseX5c(x5c);
        } catch (e: any) {
            return {
                verified: false,
                matchedEntity: null,
                error: "invalid_x5c",
                errorDetails: invalidX5cDetail(e),
            };
        }

        const leaf = presented[0];

        // 3) Load trust store for LoTE-based validation.
        // A configured-but-unavailable trust list (fetch/parse/signature failure,
        // or every list outdated) MUST fail closed — never accept a credential
        // when a requested trust list cannot be evaluated. Outdated lists next
        // to current ones are left out of the store and add no trust.
        let store: BuiltTrustStore | null;
        try {
            store = await this.getTrustStoreIfConfigured(trustListSource);
        } catch (error) {
            if (error instanceof TrustListUnavailableError) {
                return {
                    verified: false,
                    matchedEntity: null,
                    error: "trust_list_unavailable",
                    errorDetails: error.message,
                };
            }
            throw error;
        }
        if (!store) {
            // No trust list configured - preserve existing behavior
            this.logger.debug(
                "No trust list source configured, returning verified without LoTE trust validation",
            );
            return { verified: true, matchedEntity: null };
        }

        // 4) Get all certificates from entities for path building: the
        // preferred ones first, then those of the requested service type, so
        // that the path ends at the anchor being checked when anchors share
        // subject and key.
        const anchors = this.x509v.parseTrustAnchors([
            ...preferredAnchors,
            ...this.x509v.anchorCertValuesFor(
                store.entities,
                serviceTypeFilter,
            ),
        ]);

        // 5) Build the certificate path. It ends at the topmost listed CA
        // that may end it, also when the presented chain goes on to a root
        // the trust list does not name: the preferred anchors, or else the
        // certificates of the requested service types.
        let builtPath: x509.X509Certificate[];
        try {
            builtPath = await this.x509v.buildPath(
                leaf,
                presented,
                anchors,
                [],
            );
        } catch (e: any) {
            return this.chainBuildFailed(presented, store, trustListSource, e);
        }
        const path = this.x509v.trimPathToListedCa(
            builtPath,
            this.pathEndCandidates(
                preferredAnchors,
                store.entities,
                serviceTypeFilter,
            ),
        );

        await this.logChainKeyIdentifiers(path, anchors);

        // 6) Check time validity
        const now = new Date();
        const outOfPeriod = path.find(
            (cert) => !this.x509v.isTimeValid(cert, now),
        );
        if (outOfPeriod) {
            return {
                verified: false,
                matchedEntity: null,
                error: "certificate_expired",
                errorDetails: `Certificate expired or not yet valid: subject="${outOfPeriod.subject}", notBefore=${outOfPeriod.notBefore.toISOString()}, notAfter=${outOfPeriod.notAfter.toISOString()}`,
            };
        }

        // 7) Match against TrustedEntities
        const firstListed = await this.x509v.pathMatchesTrustedEntities(
            path,
            store.entities,
            pinnedCertMode,
            serviceTypeFilter,
        );

        if (!firstListed) {
            const errorDetails = await this.buildNoMatchErrorDetails(
                path,
                store,
                trustListSource,
                pinnedCertMode,
                serviceTypeFilter,
            );

            return {
                verified: false,
                matchedEntity: null,
                error: "no_trusted_entity_match",
                errorDetails,
            };
        }

        const pastListedCa = path.length < builtPath.length;
        const matchedEntity = await this.preferPinnedLeaf(
            firstListed,
            leaf,
            pastListedCa,
            store.entities,
            pinnedCertMode,
            serviceTypeFilter,
        );

        // 8) RFC 5280 constraints of the trusted part of the path
        const violation = pathConstraintViolation(
            path,
            matchedEntity.matchMode,
        );
        if (violation) {
            return {
                verified: false,
                matchedEntity: null,
                error: "certificate_path_invalid",
                errorDetails: violation.message,
            };
        }

        this.logger.debug(
            `Certificate chain validated successfully. Matched entity: ${matchedEntity.entity.entityId ?? "unknown"}, mode: ${matchedEntity.matchMode}`,
        );

        let pidIssuer: boolean;
        try {
            pidIssuer = await this.isPidIssuer(
                [
                    matchedEntity.issuanceServiceType,
                    firstListed.issuanceServiceType,
                ],
                serviceTypeFilter,
                leaf,
                presented,
                store,
                pinnedCertMode,
            );
        } catch (e: any) {
            // A credential that cannot be classified is rejected, rather
            // than spared the rules for PIDs.
            if (!(e instanceof CertificatePathLimitExceeded)) throw e;
            return this.chainBuildFailed(presented, store, trustListSource, e);
        }

        return {
            verified: true,
            matchedEntity,
            path,
            pidIssuer,
            matchedWith: { presented, builtPath, anchors, store },
        };
    }

    /**
     * Whether the credential's issuer counts as a PID issuer. The first
     * matching service decides the status list signers; a certificate
     * listed as PID and as EAA issuer still issues PIDs
     * ({@link leadsToPidIssuer}), and so does one pinned as EAA issuer below
     * the PID issuer CA its path ends at.
     * @param matchedServiceTypes The types of the services the path matched
     * @throws CertificatePathLimitExceeded if the path to a PID issuance
     * certificate is past the path limits
     */
    private async isPidIssuer(
        matchedServiceTypes: string[],
        serviceTypeFilter: ServiceTypeFilter,
        leaf: x509.X509Certificate,
        presented: x509.X509Certificate[],
        store: BuiltTrustStore,
        pinnedCertMode: "leaf" | "pathEnd",
    ): Promise<boolean> {
        return (
            matchedServiceTypes.includes(ServiceTypeIdentifiers.PIDIssuance) ||
            (serviceTypeFilter.includes(ServiceTypeIdentifiers.PIDIssuance) &&
                (await this.leadsToPidIssuer(
                    leaf,
                    presented,
                    store,
                    pinnedCertMode,
                )))
        );
    }

    /**
     * Whether `leaf` also chains to a certificate listed with a PID issuance
     * service. The path is built again with those certificates first in the
     * pool, ahead of the presented ones: two certificates can share subject
     * and key, for example a CA listed once as EAA and once as PID issuer,
     * and the path built for the match could end at the EAA copy, also one
     * the wallet put in an mDOC's unprotected `x5chain`. The chain is
     * already trusted; this only classifies the issuer, so a PID-listed
     * certificate counts also outside its validity period.
     * @throws CertificatePathLimitExceeded if the path is past the path
     * limits, so that the caller rejects the credential instead of treating
     * it as no PID
     */
    private async leadsToPidIssuer(
        leaf: x509.X509Certificate,
        presented: x509.X509Certificate[],
        store: BuiltTrustStore,
        pinnedCertMode: "leaf" | "pathEnd",
    ): Promise<boolean> {
        const pidTypes = [ServiceTypeIdentifiers.PIDIssuance];
        // Only PID services whose certificate parses: one that does not can
        // end no path, and matching it would throw and reject a credential
        // that already matched another service.
        const pidEntities = store.entities.map((entity) => ({
            ...entity,
            services: entity.services.filter(
                (service) =>
                    service.serviceTypeIdentifier ===
                        ServiceTypeIdentifiers.PIDIssuance &&
                    this.x509v.parseTrustAnchors([service]).length === 1,
            ),
        }));
        const pidCertificates = this.x509v.parseTrustAnchors(
            pidEntities.flatMap((entity) => entity.services),
        );
        if (pidCertificates.length === 0) {
            return false;
        }
        let path: x509.X509Certificate[];
        try {
            path = await this.x509v.buildPath(
                leaf,
                [],
                [...pidCertificates, ...presented],
            );
        } catch (error) {
            if (error instanceof CertificatePathLimitExceeded) throw error;
            this.logger.debug(
                `No path to a PID issuance certificate: ${error instanceof Error ? error.message : String(error)}`,
            );
            return false;
        }
        return (
            (await this.x509v.pathMatchesTrustedEntities(
                this.x509v.trimPathToListedCa(path, pidCertificates),
                pidEntities,
                pinnedCertMode,
                pidTypes,
            )) !== null
        );
    }

    /**
     * Verify a status list JWT signature against the revocation certificates
     * paired with the matched issuance service by every entity that lists it
     * with that type, or the matched issuance certificate if none of them
     * lists such a revocation service (`getSharedStatusListSigners` in
     * `trust/domain/status-list-signers.ts`).
     *
     * A refused status list comes with `error`, a
     * {@link ChainValidationResult.error} code (absent for a status list
     * without `x5c`), and `errorDetails`, the reason the caller logs.
     */
    async checkStatusListSignature(
        x5c: string[] | undefined,
        matchedEntity: MatchedTrustedEntity | null,
        trustListSource: TrustListSource | undefined,
        policy: ChainValidationPolicy = {},
    ): Promise<StatusListSignatureResult> {
        // If no entity was matched (no x5c in original credential), accept
        if (!matchedEntity) {
            return { verified: true };
        }

        if (!x5c?.length) {
            const errorDetails =
                "Status list JWT missing x5c, but credential had x5c trust chain";
            this.logger.debug(errorDetails);
            return { verified: false, errorDetails };
        }

        // The status list must be signed under a revocation certificate of
        // the entity that issued the credential, of the type paired with the
        // matched issuance service (PID/Revocation for PID/Issuance), or, if
        // the entity lists none, under the certificate the credential
        // matched. Any other signer could serve a list in which a revoked
        // credential is valid.
        const entityId = matchedEntity.entity.entityId ?? "unknown";
        const signers = this.x509v.statusListSigners(matchedEntity);
        const signerTypes = [
            ...new Set(signers.map((s) => s.serviceTypeIdentifier)),
        ];
        // The status list must chain to these certificates; try them before
        // same-subject anchors of other entities.
        const result = await this.validateChainPreferring(
            x5c,
            trustListSource,
            policy,
            signerTypes,
            signers.map((s) => ({ certValue: s.certValue })),
        );
        if (!result.verified || !result.path) {
            const errorDetails = `Status list chain validation failed for TrustedEntity ${entityId}: ${result.errorDetails ?? "no trusted entity matched"}`;
            this.logger.debug(errorDetails);
            return {
                verified: false,
                error: result.error ?? "no_trusted_entity_match",
                errorDetails,
            };
        }

        // Same rule as for credentials: a CA certificate must be the path
        // end, a pinned one the leaf or path end per pinnedCertMode.
        const signerMatchMode = await this.x509v.statusListSignerMatchMode(
            result.path,
            matchedEntity,
            policy.pinnedCertMode ?? "leaf",
        );
        if (signerMatchMode) {
            // The constraints were checked for the first entity the path
            // matched, which can be another one that pins the signing
            // certificate; check the part this signer's match rests on.
            const violation = pathConstraintViolation(
                result.path,
                signerMatchMode,
            );
            if (violation) {
                const errorDetails = `Status list chain validation failed for TrustedEntity ${entityId}: ${violation.message}`;
                this.logger.debug(errorDetails);
                return {
                    verified: false,
                    error: "certificate_path_invalid",
                    errorDetails,
                };
            }
            return { verified: true };
        }

        const leafThumb = await this.getThumbprint(result.path[0]);
        const endThumb = await this.getThumbprint(result.path.at(-1)!);
        const errorDetails = `Status list is not signed under a ${signerTypes.join(" or ")} certificate of TrustedEntity ${entityId} matched with ${matchedEntity.issuanceServiceType}. Status list leaf: ${leafThumb}, path end: ${endThumb}`;
        this.logger.debug(errorDetails);
        return {
            verified: false,
            error: "no_trusted_entity_match",
            errorDetails,
        };
    }

    /**
     * Trust anchors for the mdoc library, one per credential issuer service
     * ({@link credentialIssuerServiceTypes}) of the trust list: its
     * certificate as `issuance`, and the certificates its status lists must
     * be signed under (`getSharedStatusListSigners`) as `status`. The mdoc
     * library checks a status list against the `status` certificates of the
     * first entry whose `issuance` certificate the credential chain ended at,
     * so a status list signer of another service or entity is not accepted.
     * Entries of one certificate and service type are merged into the first
     * of them, with the `status` certificates of all and the issuance
     * certificate only when none of them names revocation certificates, as
     * `X509ValidationService.statusListSigners` does for SD-JWT VCs; entries
     * of another service type stay apart.
     */
    async getTrustedCertificateEntries(
        trustListSource?: TrustListSource,
    ): Promise<MdocTrustedCertificates[]> {
        const store = await this.getTrustStoreForAugmentation(trustListSource);
        if (!store) {
            return [];
        }

        const entries = mergeEntriesSharingCertificate(
            store.entities.flatMap((entity) => this.mdocEntriesOf(entity)),
        );

        this.logger.debug(
            `Loaded ${entries.length} trusted issuance certificate(s) for verification`,
        );

        return entries;
    }

    /**
     * The mdoc trust anchor entries of one entity, see
     * {@link getTrustedCertificateEntries}. A list may repeat certificates
     * and services: each certificate is parsed once, and the entries of a
     * service type share one status array, since their paired revocation
     * services are the same. Otherwise the work grows with issuance times
     * revocation services.
     */
    private mdocEntriesOf(entity: TrustedEntity): TypedMdocEntry[] {
        const parsed = new Map<string, Uint8Array | undefined>();
        const parse = (certValue: string) => {
            if (!parsed.has(certValue)) {
                parsed.set(certValue, this.parseCertificate(certValue, entity));
            }
            return parsed.get(certValue);
        };
        // Per service type: the paired revocation certificates, or null
        // when the entity lists none (see getSharedStatusListSigners).
        const revocationByType = new Map<string, Uint8Array[] | null>();
        const revocationOf = (type: string) => {
            if (!revocationByType.has(type)) {
                const services = getRevocationServices(entity, type);
                revocationByType.set(
                    type,
                    services.length > 0
                        ? services
                              .map((signer) => parse(signer.certValue))
                              .filter((cert) => cert !== undefined)
                        : null,
                );
            }
            return revocationByType.get(type) ?? null;
        };

        const entries: TypedMdocEntry[] = [];
        for (const svc of entity.services) {
            const type = svc.serviceTypeIdentifier;
            if (!isCredentialIssuerServiceType(type)) continue;
            const issuance = parse(svc.certValue);
            if (!issuance) continue;
            // An entity without paired revocation services signs status
            // lists under the matched certificate. Paired ones that do not
            // parse leave no signer: the status check then fails.
            const revocation = revocationOf(type);
            entries.push({
                serviceType: type,
                entry: {
                    issuance: [issuance],
                    status: revocation ?? [issuance],
                },
                issuerSigns: revocation === null,
            });
        }
        return entries;
    }

    /** DER bytes of a trust-list certificate, or nothing if it does not parse. */
    private parseCertificate(
        certValue: string,
        entity: TrustedEntity,
    ): Uint8Array | undefined {
        try {
            const cert = parseX509Certificate(certValue);
            return new Uint8Array(cert.rawData.slice(0));
        } catch (e: any) {
            this.logger.warn(
                `Failed to parse certificate from entity ${entity.entityId}: ${e?.message ?? e}`,
            );
            return undefined;
        }
    }

    /**
     * Names the configured lists left out as outdated, for verifiers whose
     * trust failure does not go through {@link validateChain} (mDOC checks
     * its anchors itself). Undefined when none was left out.
     */
    async discardedTrustListsDetail(
        trustListSource?: TrustListSource,
    ): Promise<string | undefined> {
        const store = await this.getTrustStoreForAugmentation(trustListSource);
        return store ? discardedDetail(store)[0] : undefined;
    }

    /**
     * Best-effort trust store load for NON-authoritative anchor augmentation
     * (supplying extra certificates to the mDOC signature check).
     *
     * Unlike {@link getTrustStoreIfConfigured}, an unavailable trust list, or
     * one whose lists are all outdated, is swallowed to `null` here: the
     * authoritative trust decision is made by {@link validateChain}, which
     * fails closed on {@link TrustListUnavailableError}. Returning no extra
     * anchors from this path is therefore safe.
     */
    private async getTrustStoreForAugmentation(
        trustListSource?: TrustListSource,
    ): Promise<BuiltTrustStore | null> {
        try {
            return await this.getTrustStoreIfConfigured(trustListSource);
        } catch (error) {
            if (error instanceof TrustListUnavailableError) {
                return null;
            }
            throw error;
        }
    }

    /**
     * Load the configured trust store.
     *
     * Returns `null` ONLY when no trust list is configured for the credential
     * (legitimate opt-out). When a trust list IS configured but cannot be turned
     * into a usable store — the fetch/parse/signature check fails, or every
     * one of its lists is past its `NextUpdate` — it throws
     * {@link TrustListUnavailableError} so callers can fail closed instead of
     * silently accepting the credential.
     */
    private async getTrustStoreIfConfigured(
        trustListSource?: TrustListSource,
    ): Promise<BuiltTrustStore | null> {
        if (!trustListSource?.lotes?.length) {
            return null;
        }

        try {
            return await this.trustStore.getTrustStore(trustListSource);
        } catch (error: any) {
            const message = `Failed to load configured trust store: ${error?.message ?? error}`;
            this.logger.error(message);
            throw new TrustListUnavailableError(message);
        }
    }

    /** The result for a certificate path that could not be built. */
    private async chainBuildFailed(
        presented: x509.X509Certificate[],
        store: BuiltTrustStore,
        trustListSource: TrustListSource | undefined,
        error: unknown,
    ): Promise<ChainValidationResult> {
        return {
            verified: false,
            matchedEntity: null,
            error: "chain_build_failed",
            errorDetails: await this.buildChainErrorDetails(
                presented,
                store,
                trustListSource,
                error,
            ),
        };
    }

    /**
     * Build detailed error information when chain building fails.
     */
    private async buildChainErrorDetails(
        presented: x509.X509Certificate[],
        store: BuiltTrustStore,
        trustListSource: TrustListSource | undefined,
        error: any,
    ): Promise<string> {
        const leaf = presented[0];
        const leafThumb = await this.getThumbprint(leaf);

        const configuredTrustLists =
            trustListSource?.lotes?.map((l) => l.url).join(", ") ||
            "none configured";

        const trustedCertsSummary = await this.summarizeTrustedCerts(
            store.entities,
        );

        return [
            `Error: ${error?.message ?? error}`,
            `Presented leaf: subject="${leaf.subject}", issuer="${leaf.issuer}", thumbprint=${leafThumb}`,
            `Presented chain length: ${presented.length}`,
            `Configured trust lists: ${configuredTrustLists}`,
            ...discardedDetail(store),
            `Trusted entities (${store.entities.length}): ${trustedCertsSummary}`,
        ].join(" | ");
    }

    /**
     * Build detailed error information when no trusted entity matches.
     */
    private async buildNoMatchErrorDetails(
        path: x509.X509Certificate[],
        store: BuiltTrustStore,
        trustListSource: TrustListSource | undefined,
        pinnedMode: string,
        serviceTypeFilter: ServiceTypeFilter,
    ): Promise<string> {
        const leaf = path[0];
        const end = path.at(-1)!;
        const leafThumb = await this.getThumbprint(leaf);
        const endThumb = await this.getThumbprint(end);

        const configuredTrustLists =
            trustListSource?.lotes?.map((l) => l.url).join(", ") ||
            "none configured";

        const trustedCertsSummary = await this.summarizeTrustedCerts(
            store.entities,
        );

        // Collect thumbprints of allowed certificates
        const allowedThumbprints: string[] = [];
        for (const entity of store.entities) {
            for (const svc of entity.services) {
                if (serviceTypeFilter.includes(svc.serviceTypeIdentifier)) {
                    try {
                        const cert = new x509.X509Certificate(
                            svc.certValue as any,
                        );
                        const thumb = await this.getThumbprint(cert);
                        allowedThumbprints.push(
                            `${cert.subject} (${thumb.substring(0, 16)}...)`,
                        );
                    } catch {
                        // Skip invalid certs
                    }
                }
            }
        }

        return [
            `Presented leaf: subject="${leaf.subject}", issuer="${leaf.issuer}", thumbprint=${leafThumb}`,
            `Presented path end: subject="${end.subject}", thumbprint=${endThumb}`,
            `Pinned mode: ${pinnedMode}`,
            `Path length: ${path.length}`,
            `Configured trust lists: ${configuredTrustLists}`,
            ...discardedDetail(store),
            `Loaded entities (${store.entities.length}): ${trustedCertsSummary}`,
            `Allowed cert thumbprints: ${allowedThumbprints.length > 0 ? allowedThumbprints.join("; ") : "none"}`,
        ].join(" | ");
    }

    /**
     * Summarize trusted entities for error logging.
     */
    private async summarizeTrustedCerts(
        entities: TrustedEntity[],
    ): Promise<string> {
        const summaries: string[] = [];
        for (const entity of entities.slice(0, 5)) {
            const issuanceSvcs = entity.services.filter((s) =>
                isCredentialIssuerServiceType(s.serviceTypeIdentifier),
            );
            summaries.push(
                `${entity.entityId ?? "unknown"} (${issuanceSvcs.length} issuance cert(s))`,
            );
        }
        if (entities.length > 5) {
            summaries.push(`...and ${entities.length - 5} more`);
        }
        return summaries.length > 0 ? summaries.join("; ") : "none";
    }

    /**
     * Get hex thumbprint of a certificate.
     */
    private async getThumbprint(cert: x509.X509Certificate): Promise<string> {
        const buffer = await cert.getThumbprint("SHA-256");
        return Array.from(new Uint8Array(buffer))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
    }

    private extractExtensionKeyId(
        extension: { keyId?: string } | undefined,
    ): string | undefined {
        const keyId = extension?.keyId;
        return typeof keyId === "string" && keyId.length > 0
            ? keyId.toLowerCase()
            : undefined;
    }

    private async logChainKeyIdentifiers(
        path: x509.X509Certificate[],
        anchors: x509.X509Certificate[],
    ): Promise<void> {
        const mapCert = async (cert: x509.X509Certificate) => ({
            subject: cert.subject,
            issuer: cert.issuer,
            thumbprint: await this.getThumbprint(cert),
            ski: this.extractExtensionKeyId(
                cert.getExtension("2.5.29.14") as any,
            ),
            aki: this.extractExtensionKeyId(
                cert.getExtension("2.5.29.35") as any,
            ),
        });

        const pathCerts = await Promise.all(path.map((cert) => mapCert(cert)));
        const rootOfTrust = path.at(-1)
            ? await mapCert(path.at(-1)!)
            : undefined;

        this.logger.debug(
            {
                rootOfTrust,
                validatedPath: pathCerts,
            },
            "X.509 chain identifiers (SKI/AKI) for trust matching",
        );
    }
}
