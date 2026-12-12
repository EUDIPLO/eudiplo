import { createHash } from "node:crypto";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { AsnConvert } from "@peculiar/asn1-schema";
import { CertificateList } from "@peculiar/asn1-x509";
import * as x509 from "@peculiar/x509";
import { parseX509Certificate } from "../../../shared/utils/x509-certificate-cache.js";
import type { CertificatePathRevocation } from "../../../trust/ports/certificate-path-revocation.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";

/** Upper bound for a CRL download. */
const CRL_MAX_BYTES = 20 * 1024 * 1024;

/** The axios client used for CRL downloads before followed five redirects. */
const CRL_MAX_REDIRECTS = 5;

/**
 * CRL distribution point URLs tried per certificate. The certificate names
 * them, and a credential presented to the verifier can come from any CA on
 * a trust list, so each URL tried costs a download of up to the fetch
 * timeout that the presenter chooses.
 */
export const CRL_MAX_URLS_PER_CERTIFICATE = 3;

/** deltaCRLIndicator (RFC 5280, section 5.2.4). */
const DELTA_CRL_INDICATOR = "2.5.29.27";
/** issuingDistributionPoint (RFC 5280, section 5.2.5). */
const ISSUING_DISTRIBUTION_POINT = "2.5.29.28";

/**
 * Critical CRL extensions the service can process: their content is not
 * needed to use the CRL as a complete CRL for every certificate of its
 * issuer. Authority key identifier and CRL number (RFC 5280, sections
 * 5.2.1 and 5.2.3) are non-critical in conforming CRLs.
 */
const PROCESSED_CRL_EXTENSIONS = new Set([
    "2.5.29.35", // authorityKeyIdentifier
    "2.5.29.20", // cRLNumber
]);

/**
 * Critical CRL entry extensions the service can process: the reason code
 * and the invalidity date (RFC 5280, sections 5.3.1 and 5.3.2). Not the
 * certificate issuer of an indirect CRL (section 5.3.3).
 */
const PROCESSED_CRL_ENTRY_EXTENSIONS = new Set([
    "2.5.29.21", // reasonCode
    "2.5.29.24", // invalidityDate
]);

/**
 * Bounds of the caches. The service is shared by every tenant, and a tenant
 * chooses the CRL distribution points of the certificates it uploads, so
 * the caches must not grow with what a tenant asks for.
 */
export interface CrlCacheLimits {
    /** CRLs kept at most; the least recently used go first. */
    maxCrls: number;
    /** Sum of the encoded sizes of the kept CRLs. */
    maxCrlBytes: number;
    /**
     * How long a CRL is kept at most, whatever its `nextUpdate` says, so a
     * CRL that claims a lifetime of years is fetched again.
     */
    maxCrlAgeMs: number;
    /** Validation results kept at most; the least recently used go first. */
    maxResults: number;
    /**
     * URLs whose newest `thisUpdate` is remembered, by a digest of the URL;
     * the least recently used go first. Each takes under 100 bytes, so many
     * more than {@link maxCrls}.
     */
    maxSeenCrls: number;
}

const DEFAULT_CRL_CACHE_LIMITS: CrlCacheLimits = {
    maxCrls: 256,
    maxCrlBytes: 64 * 1024 * 1024,
    maxCrlAgeMs: 24 * 60 * 60 * 1000,
    maxResults: 10_000,
    maxSeenCrls: 100_000,
};

/** Overrides {@link DEFAULT_CRL_CACHE_LIMITS}, for tests. */
const CRL_CACHE_LIMITS = Symbol("CRL_CACHE_LIMITS");

/** Puts `key` last, the most recently used, and drops the oldest past `max`. */
function remember<T>(
    map: Map<string, T>,
    key: string,
    value: T,
    max: number,
    onDrop: (value: T) => void = () => {},
): void {
    const previous = map.get(key);
    if (previous !== undefined) {
        map.delete(key);
        onDrop(previous);
    }
    map.set(key, value);
    while (map.size > max) {
        const [oldest, dropped] = map.entries().next().value as [string, T];
        map.delete(oldest);
        onDrop(dropped);
    }
}

/**
 * Cached CRL with metadata.
 */
interface CachedCrl {
    /** The parsed CRL, verified against its issuer when it was fetched */
    crl: x509.X509Crl;
    /** When the cache entry was fetched */
    fetchedAt: number;
    /** Next update time from the CRL (if available) */
    nextUpdate?: Date;
    /** Size of the encoded CRL, counted against `maxCrlBytes` */
    bytes: number;
}

/**
 * Result of a CRL validation check.
 */
export interface CrlValidationResult {
    /** Whether the certificate is valid (not revoked) */
    isValid: boolean;
    /** If revoked, the revocation date */
    revokedAt?: Date;
    /** If revoked, the reason code */
    reason?: string;
    /** Error message if validation failed */
    error?: string;
    /** Whether CRL was fetched from cache */
    fromCache?: boolean;
}

/**
 * Service for validating certificates against Certificate Revocation Lists (CRL).
 *
 * This service:
 * - Extracts CRL Distribution Points from certificates
 * - Fetches and caches CRL data
 * - Verifies that a CRL is signed by the CA that issued the certificate
 * - Checks if certificates are revoked
 *
 * CRLs are usually served over plain HTTP, so a CRL counts only if its
 * issuer name matches the certificate's issuer and its signature verifies
 * with the issuing CA's key. Only complete CRLs count: not a delta CRL, a
 * CRL with an issuing distribution point or one with a critical extension
 * the service cannot process. A CRL that fails these checks is treated
 * like an unreachable one.
 */
@Injectable()
export class CrlValidationService implements CertificatePathRevocation {
    private readonly logger = new Logger(CrlValidationService.name);
    /** Verified CRLs by URL, least recently used first. */
    private readonly crlCache = new Map<string, CachedCrl>();
    /** Sum of `bytes` of {@link crlCache}. */
    private crlCacheBytes = 0;
    /**
     * The `thisUpdate` of the newest CRL accepted per URL, keyed by the
     * SHA-256 of the URL. Kept apart from
     * {@link crlCache}, whose entries a tenant can push out: a CRL issued
     * before one already seen is refused, so an attacker on the plain HTTP
     * path cannot serve an older CRL from before a revocation.
     */
    private readonly newestThisUpdate = new Map<string, number>();
    /** Downloads in progress, so concurrent checks share one. */
    private readonly fetching = new Map<
        string,
        Promise<{ crl: x509.X509Crl; bytes: number }>
    >();

    /**
     * Short-lived cache for certificate validation results.
     * Prevents repeated validation of the same certificate within a request.
     * Key is the certificate fingerprint, value is the result and timestamp.
     */
    private readonly certValidationCache = new Map<
        string,
        { result: CrlValidationResult; timestamp: number }
    >();

    /** Cache TTL for certificate validation results (30 seconds) */
    private readonly certValidationCacheTtlMs = 30 * 1000;

    /** Default cache TTL in milliseconds (1 hour) */
    private readonly defaultCacheTtlMs = 60 * 60 * 1000;

    /** Timeout for CRL fetch in milliseconds */
    private readonly fetchTimeoutMs = 10000;

    private readonly limits: CrlCacheLimits;

    constructor(
        private readonly outboundUrlPolicy: OutboundUrlPolicyService,
        @Optional()
        @Inject(CRL_CACHE_LIMITS)
        limits?: Partial<CrlCacheLimits>,
    ) {
        this.limits = { ...DEFAULT_CRL_CACHE_LIMITS, ...limits };
    }

    /**
     * {@link checkCertificateRevocation} of `cert` with `issuer` as the CA
     * that must have signed its CRL: the {@link CertificatePathRevocation}
     * the verifier checks the certificates of an issuer path with.
     */
    checkRevocation(
        cert: x509.X509Certificate,
        issuer: x509.X509Certificate,
    ): Promise<CrlValidationResult> {
        return this.checkCertificateRevocation(cert.toString("base64"), [
            issuer.toString("base64"),
        ]);
    }

    /**
     * Check if a certificate is revoked according to its CRL.
     *
     * The CRL must be signed by the CA that issued the certificate. That CA
     * is looked up in `chainPems`: the certificate whose subject is the
     * certificate's issuer and whose key verifies the certificate's
     * signature. Without it, no CRL is fetched and the result is
     * inconclusive (`isValid: false` without `revokedAt`).
     *
     * A self-signed certificate is not checked: no CA could have revoked it.
     * Of the certificate's CRL distribution points, the first
     * {@link CRL_MAX_URLS_PER_CERTIFICATE} are tried in turn.
     *
     * @param certPem - PEM-encoded certificate to check
     * @param chainPems - PEM-encoded certificates that may include the issuing CA
     * @returns CRL validation result
     */
    async checkCertificateRevocation(
        certPem: string,
        chainPems: string[] = [],
    ): Promise<CrlValidationResult> {
        try {
            const cert = parseX509Certificate(certPem);

            // Check certificate validation cache first (avoids repeated validation within short window)
            const certFingerprint = await cert.getThumbprint("SHA-256");
            const cacheKey = Buffer.from(certFingerprint).toString("hex");
            const cached = this.certValidationCache.get(cacheKey);
            if (cached) {
                if (
                    Date.now() - cached.timestamp <
                    this.certValidationCacheTtlMs
                ) {
                    remember(
                        this.certValidationCache,
                        cacheKey,
                        cached,
                        this.limits.maxResults,
                    );
                    return { ...cached.result, fromCache: true };
                }
                this.certValidationCache.delete(cacheKey);
            }

            const crlUrls = this.extractCrlDistributionPoints(cert);

            if (crlUrls.length === 0) {
                this.logger.debug(
                    `No CRL Distribution Points found in certificate ${cert.subject}`,
                );
                return {
                    isValid: true,
                    error: "No CRL Distribution Points in certificate",
                };
            }

            if (await cert.isSelfSigned()) {
                this.logger.debug(
                    `Skipping CRL check for self-signed certificate ${cert.subject}`,
                );
                return {
                    isValid: true,
                    error: "Self-signed certificate; no CA to revoke it",
                };
            }

            const issuer = await this.findIssuer(cert, chainPems);
            if (!issuer) {
                this.logger.warn(
                    `Cannot check CRL for ${cert.subject}: the certificate of its issuer ${cert.issuer} is not in the chain`,
                );
                const noIssuerResult: CrlValidationResult = {
                    isValid: false,
                    error: `Issuer certificate not in the chain; cannot verify the CRL of ${cert.subject}`,
                };
                this.rememberResult(cacheKey, noIssuerResult);
                return noIssuerResult;
            }

            if (crlUrls.length > CRL_MAX_URLS_PER_CERTIFICATE) {
                this.logger.warn(
                    `Certificate ${cert.subject} names ${crlUrls.length} CRL distribution points; trying the first ${CRL_MAX_URLS_PER_CERTIFICATE} only`,
                );
            }
            const tried = crlUrls.slice(0, CRL_MAX_URLS_PER_CERTIFICATE);

            // Try each CRL URL until we get a successful check
            for (const url of tried) {
                try {
                    const result = await this.checkAgainstCrl(
                        cert,
                        issuer,
                        url,
                    );
                    // Cache the result
                    this.rememberResult(cacheKey, result);
                    return result;
                } catch (error: any) {
                    this.logger.warn(
                        `Failed to check CRL at ${url}: ${error.message}`,
                    );
                    continue;
                }
            }

            // All CRL URLs failed
            const failResult: CrlValidationResult = {
                isValid: false,
                error: `Failed to validate against any CRL: ${tried.join(", ")}`,
            };
            this.rememberResult(cacheKey, failResult);
            return failResult;
        } catch (error: any) {
            this.logger.error(
                `CRL validation error: ${error.message}`,
                error.stack,
            );
            return {
                isValid: false,
                error: `CRL validation failed: ${error.message}`,
            };
        }
    }

    private rememberResult(key: string, result: CrlValidationResult): void {
        remember(
            this.certValidationCache,
            key,
            { result, timestamp: Date.now() },
            this.limits.maxResults,
        );
    }

    /**
     * Extract CRL Distribution Point URLs from a certificate.
     *
     * @param cert - The X.509 certificate
     * @returns Array of CRL URLs
     */
    extractCrlDistributionPoints(cert: x509.X509Certificate): string[] {
        const urls: string[] = [];

        // CRL Distribution Points OID: 2.5.29.31
        const cdpExtension = cert.getExtension("2.5.29.31");
        if (!cdpExtension) {
            return urls;
        }

        try {
            // Parsed by @peculiar/x509: the URIs of every distribution point.
            // No fallback here that could pick up a cRLIssuer URI.
            if (cdpExtension instanceof x509.CRLDistributionPointsExtension) {
                return this.extractHttpUrlsFromParsedCdp(cdpExtension);
            }

            // The extension value is ASN.1 encoded
            // CRLDistributionPoints ::= SEQUENCE SIZE (1..MAX) OF DistributionPoint
            // We need to parse the raw value to extract URLs
            const extValue = (cdpExtension as any).value;

            if (extValue && typeof extValue === "object") {
                // @peculiar/x509 may provide parsed data
                this.extractUrlsFromParsedCdp(extValue, urls);
            }

            // If we couldn't extract from parsed data, try raw ASN.1
            if (urls.length === 0 && cdpExtension.rawData) {
                this.extractUrlsFromRawCdp(cdpExtension.rawData, urls);
            }
        } catch (error: any) {
            this.logger.warn(
                `Failed to parse CRL Distribution Points: ${error.message}`,
            );
        }

        return urls;
    }

    /**
     * Collect the http(s) URIs of every distribution point of a CDP extension
     * parsed by @peculiar/x509.
     */
    private extractHttpUrlsFromParsedCdp(
        cdpExtension: x509.CRLDistributionPointsExtension,
    ): string[] {
        const urls: string[] = [];
        for (const point of cdpExtension.distributionPoints) {
            for (const name of point.distributionPoint?.fullName ?? []) {
                const uri = name.uniformResourceIdentifier;
                if (uri?.startsWith("http://") || uri?.startsWith("https://")) {
                    urls.push(uri);
                }
            }
        }
        return urls;
    }

    /**
     * Extract URLs from parsed CDP extension data.
     */
    private extractUrlsFromParsedCdp(value: any, urls: string[]): void {
        if (Array.isArray(value)) {
            for (const item of value) {
                this.extractUrlsFromParsedCdp(item, urls);
            }
        } else if (typeof value === "object" && value !== null) {
            // Look for fullName or uniformResourceIdentifier
            if (value.type === "url" && typeof value.value === "string") {
                urls.push(value.value);
            } else if (
                value.uniformResourceIdentifier &&
                typeof value.uniformResourceIdentifier === "string"
            ) {
                urls.push(value.uniformResourceIdentifier);
            } else if (value.fullName) {
                this.extractUrlsFromParsedCdp(value.fullName, urls);
            } else if (value.distributionPoint) {
                this.extractUrlsFromParsedCdp(value.distributionPoint, urls);
            } else {
                // Recursively check all properties
                for (const key of Object.keys(value)) {
                    this.extractUrlsFromParsedCdp(value[key], urls);
                }
            }
        } else if (
            typeof value === "string" &&
            (value.startsWith("http://") || value.startsWith("https://"))
        ) {
            urls.push(value);
        }
    }

    /**
     * Extract URLs from raw ASN.1 CDP extension data.
     * This is a fallback when the library doesn't parse it for us.
     */
    private extractUrlsFromRawCdp(rawData: ArrayBuffer, urls: string[]): void {
        const bytes = new Uint8Array(rawData);
        const str = new TextDecoder("utf-8", { fatal: false }).decode(bytes);

        // Simple regex to find HTTP URLs in the raw data
        // Match only printable ASCII characters (space 0x20 to tilde 0x7E)
        const urlRegex = /https?:\/\/[\u0020-\u007E]+/g;
        const matches = str.match(urlRegex);
        if (matches) {
            for (const match of matches) {
                // Clean up any trailing non-printable characters
                const cleanUrl = match.replace(/[^\u0020-\u007E]/g, "");
                if (
                    cleanUrl.startsWith("http://") ||
                    cleanUrl.startsWith("https://")
                ) {
                    urls.push(cleanUrl);
                }
            }
        }
    }

    /**
     * Find the certificate in `chainPems` that issued `cert`: its subject is
     * `cert`'s issuer and its key verifies `cert`'s signature.
     */
    private async findIssuer(
        cert: x509.X509Certificate,
        chainPems: string[],
    ): Promise<x509.X509Certificate | undefined> {
        for (const pem of chainPems) {
            let candidate: x509.X509Certificate;
            try {
                candidate = parseX509Certificate(pem);
            } catch {
                continue;
            }
            if (
                candidate.subject === cert.issuer &&
                (await cert.verify({
                    publicKey: candidate,
                    signatureOnly: true,
                }))
            ) {
                return candidate;
            }
        }
        return undefined;
    }

    /**
     * Check a certificate against a specific CRL URL.
     */
    private async checkAgainstCrl(
        cert: x509.X509Certificate,
        issuer: x509.X509Certificate,
        crlUrl: string,
    ): Promise<CrlValidationResult> {
        const { crl, fromCache, stale } = await this.getVerifiedCrl(
            crlUrl,
            cert,
            issuer,
        );

        // Revocation is final (RFC 5280): a CRL its CA signed that lists the
        // certificate counts however old it is. Only "not listed" needs a
        // current CRL.
        const revoked = crl.findRevoked(cert);
        if (!revoked) {
            if (stale) throw new Error(stale);
            return { isValid: true, fromCache };
        }

        return {
            isValid: false,
            revokedAt: revoked.revocationDate,
            reason:
                revoked.reason === undefined
                    ? undefined
                    : (x509.X509CrlReason[revoked.reason] ??
                      `unknown(${revoked.reason})`),
            fromCache,
        };
    }

    /**
     * Return the CRL at `url`, verified against the certificate's issuer.
     * Only verified CRLs are cached, so a forged response cannot displace
     * the CA's CRL for the lifetime it claims.
     */
    private async getVerifiedCrl(
        url: string,
        cert: x509.X509Certificate,
        issuer: x509.X509Certificate,
    ): Promise<{ crl: x509.X509Crl; fromCache: boolean; stale?: string }> {
        const cached = this.crlCache.get(url);
        if (cached && this.isCacheValid(cached)) {
            this.logger.debug(`Using cached CRL for ${url}`);
            // Another certificate may name the same URL with a different issuer.
            await this.verifyCrl(cached.crl, cert, issuer);
            this.storeCrl(url, cached);
            return { crl: cached.crl, fromCache: true };
        }
        if (cached) this.dropCrl(url);

        const { crl, bytes } = await this.fetchShared(url);
        await this.verifyCrl(crl, cert, issuer);
        this.assertCompleteCrl(crl, url);
        const stale = this.staleness(url, crl);
        // A stale CRL is used for this check only, never kept.
        if (stale) return { crl, fromCache: false, stale };
        this.storeCrl(url, {
            crl,
            fetchedAt: Date.now(),
            nextUpdate: crl.nextUpdate,
            bytes,
        });
        return { crl, fromCache: false };
    }

    /**
     * Why `crl` is not current, or undefined when it is: its `nextUpdate`
     * has passed, or it was issued before the newest CRL accepted from
     * `url`. A current CRL becomes the newest one of `url`.
     */
    private staleness(url: string, crl: x509.X509Crl): string | undefined {
        if (crl.nextUpdate && crl.nextUpdate.getTime() <= Date.now())
            return `CRL at ${url} is outdated: its nextUpdate ${crl.nextUpdate.toISOString()} has passed`;
        // A digest, so a long URL takes no more memory than a short one.
        const key = createHash("sha256").update(url).digest("base64");
        const issued = crl.thisUpdate.getTime();
        const newest = this.newestThisUpdate.get(key);
        if (newest !== undefined && issued < newest)
            return `CRL at ${url} was issued before the CRL already seen there (${new Date(newest).toISOString()})`;
        remember(
            this.newestThisUpdate,
            key,
            Math.max(issued, newest ?? issued),
            this.limits.maxSeenCrls,
        );
        return undefined;
    }

    /** One download per URL at a time; concurrent checks wait for it. */
    private fetchShared(
        url: string,
    ): Promise<{ crl: x509.X509Crl; bytes: number }> {
        let pending = this.fetching.get(url);
        if (!pending) {
            pending = this.fetchCrl(url).finally(() =>
                this.fetching.delete(url),
            );
            this.fetching.set(url, pending);
        }
        return pending;
    }

    /**
     * Keeps `entry` as the most recently used, then drops the least
     * recently used until the count and byte limits hold. A CRL larger
     * than the byte limit is not kept.
     */
    private storeCrl(url: string, entry: CachedCrl): void {
        if (entry.bytes > this.limits.maxCrlBytes) {
            this.dropCrl(url);
            return;
        }
        remember(
            this.crlCache,
            url,
            entry,
            this.limits.maxCrls,
            (dropped) => (this.crlCacheBytes -= dropped.bytes),
        );
        this.crlCacheBytes += entry.bytes;
        for (const [oldest, dropped] of this.crlCache) {
            if (this.crlCacheBytes <= this.limits.maxCrlBytes) break;
            this.crlCache.delete(oldest);
            this.crlCacheBytes -= dropped.bytes;
        }
    }

    private dropCrl(url: string): void {
        const entry = this.crlCache.get(url);
        if (!entry) return;
        this.crlCache.delete(url);
        this.crlCacheBytes -= entry.bytes;
    }

    /**
     * Throw unless `crl` was issued by `issuer` for certificates of `cert`'s
     * issuer (RFC 5280, section 6.3.3): matching issuer name, cRLSign key
     * usage if the issuer certificate restricts its key usage, and a
     * signature that verifies with the issuer's key.
     */
    private async verifyCrl(
        crl: x509.X509Crl,
        cert: x509.X509Certificate,
        issuer: x509.X509Certificate,
    ): Promise<void> {
        if (crl.issuer !== cert.issuer) {
            throw new Error(
                `CRL issuer "${crl.issuer}" does not match certificate issuer "${cert.issuer}"`,
            );
        }

        const keyUsage = issuer.getExtension(x509.KeyUsagesExtension);
        if (keyUsage && (keyUsage.usages & x509.KeyUsageFlags.cRLSign) === 0) {
            throw new Error(
                `Issuer certificate ${issuer.subject} lacks the cRLSign key usage`,
            );
        }

        if (!(await crl.verify({ publicKey: issuer.publicKey }))) {
            throw new Error(
                `CRL signature does not verify with the key of ${issuer.subject}`,
            );
        }
    }

    /**
     * Throw unless `crl` can be used as a complete CRL for every certificate
     * of its issuer. A delta CRL (deltaCRLIndicator) lists only the changes
     * since a base CRL, and a CRL with an issuingDistributionPoint may cover
     * only part of the issuer's certificates; a certificate either does not
     * list is not shown to be unrevoked. RFC 5280, sections 5.2 and 5.3: a
     * CRL with a critical CRL or CRL entry extension the application cannot
     * process must not be used to determine the status of any certificate.
     * Such a CRL is treated like one that does not verify, and is not cached.
     */
    private assertCompleteCrl(crl: x509.X509Crl, url: string): void {
        for (const extension of crl.extensions) {
            if (
                extension.type === DELTA_CRL_INDICATOR ||
                extension.type === ISSUING_DISTRIBUTION_POINT
            ) {
                throw new Error(
                    `CRL at ${url} is a ${extension.type === DELTA_CRL_INDICATOR ? "delta CRL" : "CRL with an issuing distribution point"}, which is not supported`,
                );
            }
            if (
                extension.critical &&
                !PROCESSED_CRL_EXTENSIONS.has(extension.type)
            ) {
                throw new Error(
                    `CRL at ${url} has the critical extension ${extension.type}, which cannot be processed`,
                );
            }
        }
        // The ASN.1 entries, not crl.entries, which builds and keeps an
        // object per revoked certificate on the cached CRL.
        const { revokedCertificates = [] } = AsnConvert.parse(
            crl.rawData,
            CertificateList,
        ).tbsCertList;
        for (const entry of revokedCertificates) {
            const unprocessed = entry.crlEntryExtensions?.find(
                (extension) =>
                    extension.critical &&
                    !PROCESSED_CRL_ENTRY_EXTENSIONS.has(extension.extnID),
            );
            if (unprocessed) {
                throw new Error(
                    `CRL at ${url} has an entry with the critical extension ${unprocessed.extnID}, which cannot be processed`,
                );
            }
        }
    }

    /**
     * Fetch and parse a CRL from a URL.
     */
    private async fetchCrl(
        url: string,
    ): Promise<{ crl: x509.X509Crl; bytes: number }> {
        this.logger.debug(`Fetching CRL from ${url}`);

        try {
            const response = await this.outboundUrlPolicy.getFollowingRedirects(
                url,
                {
                    timeoutMs: this.fetchTimeoutMs,
                    // The socket timeout restarts with every byte; this
                    // bounds the whole download, redirects included.
                    signal: AbortSignal.timeout(this.fetchTimeoutMs),
                    maxBytes: CRL_MAX_BYTES,
                    maxRedirects: CRL_MAX_REDIRECTS,
                    headers: {
                        accept: "application/pkix-crl, application/x-pkcs7-crl",
                    },
                    // CRL distribution points are plain HTTP by convention
                    // (RFC 5280, section 4.2.1.13), so HTTP is allowed
                    // regardless of OUTBOUND_URL_ALLOW_HTTP. Private addresses
                    // stay blocked unless OUTBOUND_URL_ALLOW_PRIVATE_NETWORK.
                    allowHttp: true,
                },
            );
            if (response.status < 200 || response.status >= 300) {
                throw new Error(
                    `Request failed with status code ${response.status}`,
                );
            }

            const bytes = new Uint8Array(response.bytes);
            return { crl: new x509.X509Crl(bytes), bytes: bytes.byteLength };
        } catch (error: any) {
            throw new Error(
                `Failed to fetch CRL from ${url}: ${error?.message || error}`,
            );
        }
    }

    /**
     * Check if a cached CRL is still valid.
     */
    private isCacheValid(cached: CachedCrl): boolean {
        const now = Date.now();
        if (now - cached.fetchedAt >= this.limits.maxCrlAgeMs) return false;

        // If CRL has nextUpdate, use that as the expiry
        if (cached.nextUpdate) {
            return now < cached.nextUpdate.getTime();
        }

        // Otherwise use default TTL
        return now - cached.fetchedAt < this.defaultCacheTtlMs;
    }

    /**
     * Clear the CRL cache.
     */
    clearCache(): void {
        this.crlCache.clear();
        this.crlCacheBytes = 0;
        this.certValidationCache.clear();
        this.logger.debug("CRL cache cleared");
    }

    /**
     * Get cache statistics.
     */
    getCacheStats(): {
        size: number;
        bytes: number;
        results: number;
        urls: string[];
    } {
        return {
            size: this.crlCache.size,
            bytes: this.crlCacheBytes,
            results: this.certValidationCache.size,
            urls: Array.from(this.crlCache.keys()),
        };
    }
}
