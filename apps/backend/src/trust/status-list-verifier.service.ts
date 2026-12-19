import { inflateSync } from "node:zlib";
import { Injectable, Logger } from "@nestjs/common";
import { IdentifierListCwt, MdocMediaTypes } from "@owf/mdoc";
import {
    StatusListCwt,
    StatusListCwtClaimKey,
    StatusListReference,
    StatusType,
} from "@owf/token-status-list";
import { base64url, decodeJwt, decodeProtectedHeader } from "jose";
import { BoundedTtlCache } from "../shared/utils/bounded-ttl-cache.js";
import { toBuffer } from "../shared/utils/buffer.util.js";
import {
    assertUniqueCoseTokenMapKeys,
    MalformedCborError,
} from "../shared/utils/cbor-map-keys.js";
import {
    type AttestationKind,
    attestationIdentifierListReferences,
    attestationStatusReferences,
} from "./domain/attestation-status-claims.js";
import {
    type IdentifierListReference,
    isAbsoluteUri,
    MalformedStatusReferenceError,
} from "./domain/status-list-reference.js";
import { RevocationListUnavailableError } from "./revocation-policy.util.js";
import { TrustFetchService } from "./trust-fetch.service.js";

/** Upper bound for a status list token. */
const STATUS_LIST_MAX_BYTES = 10 * 1024 * 1024;

const STATUS_LIST_TIMEOUT_MS = 10_000;

const STATUS_LIST_CWT = "application/statuslist+cwt";

/** Cache time of a status list token without a ttl. */
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Longest cache time of a status list token, whatever its ttl says. The ttl
 * and exp are read before the token's signature is verified, so the server
 * at a URI from a presented credential chooses them. One hour is the default
 * STATUS_TTL of EUDIPLO's own status lists.
 */
const MAX_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * The URIs of these caches come from presented credentials, so each cache is
 * bounded. When one is full, the least recently used status list is evicted.
 */
const CACHE_MAX_ENTRIES = 1000;

/**
 * URIs kept in {@link StatusListVerifierService.tenantsByUri} before those no
 * longer cached are dropped: the four caches together hold at most this many.
 */
const TENANT_USES_MAX_ENTRIES = 4 * CACHE_MAX_ENTRIES;

/**
 * Memory one identifier of a parsed identifier list takes in its lookup set,
 * besides its hex characters: a generous estimate of V8's string and set
 * entry overhead.
 */
const IDENTIFIER_OVERHEAD_BYTES = 160;

/**
 * Most identifiers an identifier list may hold. The list is decoded before
 * its signature is checked, and a list of one-byte identifiers within the
 * 10 MiB size limit would hold millions. A provider revokes wallet units
 * one by one, so a million revoked units at the same time is ample.
 */
const IDENTIFIER_LIST_MAX_ENTRIES = 1_000_000;

/** Byte budget of each raw token cache, counted by {@link tokenBytes}. */
const TOKEN_CACHE_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Upper bound for the decompressed `lst` of a status list JWT, 128 million
 * statuses at one bit each. DEFLATE compresses a list of equal statuses about
 * a thousandfold, so the compressed size does not bound this.
 */
const STATUS_LIST_MAX_INFLATED_BYTES = 16 * 1024 * 1024;

/**
 * Upper bound for the decompressed `lst` of a status list CWT, 8,388,608
 * statuses at one bit each. @owf/mdoc reads the status of a CWT itself, with
 * @owf/token-status-list. Since 0.8 that reads the status in the decompressed
 * bytes instead of turning every status into a number, and @owf/mdoc allows
 * 16 MiB by default; EUDIPLO keeps the lower limit it already published.
 * A list EUDIPLO issues with the largest STATUS_CAPACITY (1,000,000) fits,
 * even at eight bits per status.
 */
const STATUS_LIST_CWT_MAX_INFLATED_BYTES = 1024 * 1024;

const STATUS_LIST_JWT_TYPES = new Set([
    "statuslist+jwt",
    "application/statuslist+jwt",
]);

/** Byte budget of the parsed status lists. */
const PARSED_CACHE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Memory a status list token takes, or more. A string is counted at two
 * bytes per character, the most V8 stores one with.
 */
function tokenBytes(token: string | Uint8Array): number {
    return typeof token === "string" ? token.length * 2 : token.byteLength;
}

/**
 * A status list token that must not be used: its claims do not meet
 * draft-ietf-oauth-status-list Section 8.3 for the referenced token, or its
 * list cannot be read.
 */
export class InvalidStatusListTokenError extends Error {}

/** The index a referenced token names is outside its status list. */
export class StatusListIndexOutOfRange extends InvalidStatusListTokenError {}

/**
 * Refuses a status list or identifier list token in CWT form in which a map
 * repeats a key. The decoder keeps the last entry of such a map, and RFC 9052
 * section 3 requires a COSE message whose header map repeats a label to be
 * rejected as malformed.
 *
 * @param token The decoded token's bytes as received
 * @param where Name of the token for the error message
 * @throws InvalidStatusListTokenError if a map repeats a key
 */
function assertUniqueCwtMapKeys(token: Uint8Array, where: string): void {
    try {
        assertUniqueCoseTokenMapKeys(token, where);
    } catch (error) {
        if (error instanceof MalformedCborError) {
            throw new InvalidStatusListTokenError(error.message, {
                cause: error,
            });
        }
        throw error;
    }
}

/**
 * Whether a `ttl` claim is a positive number, as draft-ietf-oauth-status-list
 * Section 5.1 requires.
 */
function isPositiveTtl(ttl: unknown): ttl is number {
    return typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0;
}

/**
 * Refuses a `ttl` claim that is present but not a positive number, as
 * draft-ietf-oauth-status-list Section 5.1 and 5.2 require. Identifier lists
 * carry the same claim (key 65534), and ISO/IEC 18013-5 section 12.3.6.1
 * makes the Token Status List checks binding on them; @owf/mdoc does not
 * check it there.
 * @param token Names the token in the message, e.g. "Status list token"
 * @throws InvalidStatusListTokenError if the ttl is not a positive number
 */
function assertPositiveTtl(
    ttl: unknown,
    token: string,
): asserts ttl is number | undefined {
    if (ttl !== undefined && !isPositiveTtl(ttl)) {
        throw new InvalidStatusListTokenError(
            `${token} has a ttl that is not a positive number`,
        );
    }
}

/** {@link assertPositiveTtl} for the `ttl` of an identifier list. */
function assertIdentifierListTtl(cwt: IdentifierListCwt): void {
    assertPositiveTtl(
        cwt.payload.getClaim(StatusListCwtClaimKey.TimeToLive),
        "Identifier list token",
    );
}

/**
 * The decompressed `lst` of a status list token. Decompression stops once the
 * output exceeds `maxBytes`, so a list that decompresses to more never takes
 * more memory than that.
 *
 * @throws InvalidStatusListTokenError if `lst` cannot be decompressed or
 * decompresses to more than `maxBytes`
 */
function inflateStatusList(lst: Uint8Array, maxBytes: number): Uint8Array {
    try {
        return inflateSync(lst, { maxOutputLength: maxBytes });
    } catch (error: any) {
        throw new InvalidStatusListTokenError(
            `Status list cannot be decompressed (at most ${maxBytes} bytes): ${error?.message ?? error}`,
        );
    }
}

/**
 * The status at `index` of a decompressed status list: `bits` bits per
 * status, the first status in the least significant bits of the first byte
 * (draft-ietf-oauth-status-list Section 4.1).
 */
function readStatus(bytes: Uint8Array, bits: number, index: number): number {
    const bitOffset = index * bits;
    if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        bitOffset >= bytes.byteLength * 8
    ) {
        throw new StatusListIndexOutOfRange(
            `Status list index ${index} is outside the list`,
        );
    }
    return (
        (bytes[Math.floor(bitOffset / 8)] >> (bitOffset % 8)) &
        ((1 << bits) - 1)
    );
}

/**
 * An identifier list token (ISO/IEC 18013-5 second edition section 12.3.6.4,
 * ETSI TS 119 472-1 EAA-6.2.10.1-09) as fetched for a URI, with its
 * identifiers as hex strings for lookup. Its signature is not verified yet.
 */
export interface FetchedIdentifierList {
    /** The token as fetched. */
    token: Uint8Array;
    /** The decoded token. */
    cwt: IdentifierListCwt;
    /** The listed (revoked) identifiers, hex-encoded. */
    identifiers: ReadonlySet<string>;
}

/**
 * Result of a status check.
 */
export interface StatusCheckResult {
    /** The raw status value */
    status: number;
    /** Whether the status indicates validity (status === 0) */
    isValid: boolean;
    /** Human-readable status description */
    description: string;
}

/**
 * Service for verifying status list entries.
 * Fetches and caches status list JWTs, and checks the status of entries.
 *
 * @see https://datatracker.ietf.org/doc/html/draft-ietf-oauth-status-list
 */
@Injectable()
export class StatusListVerifierService {
    private readonly logger = new Logger(StatusListVerifierService.name);

    /**
     * Cache of raw status list JWTs keyed by URI, for the SD-JWT VC verifier
     * and wallet and key attestations, see {@link getStatusListJwt}.
     */
    private readonly cachedJwts = new BoundedTtlCache<string>({
        maxEntries: CACHE_MAX_ENTRIES,
        maxBytes: TOKEN_CACHE_MAX_BYTES,
    });

    /**
     * Cache of raw status list CWTs keyed by URI.
     * Used by the mDOC verifier, see {@link mdocFetch}.
     */
    private readonly cachedCwts = new BoundedTtlCache<Uint8Array>({
        maxEntries: CACHE_MAX_ENTRIES,
        maxBytes: TOKEN_CACHE_MAX_BYTES,
    });

    /**
     * Decompressed lists of status list JWTs keyed by URI, see
     * {@link inflatedList}.
     */
    private readonly inflatedLists = new BoundedTtlCache<{
        jwt: string;
        bytes: Uint8Array;
    }>({
        maxEntries: CACHE_MAX_ENTRIES,
        maxBytes: PARSED_CACHE_MAX_BYTES,
    });

    /**
     * Identifier lists keyed by URI, for wallet and key attestations, see
     * {@link getIdentifierList}. The mDOC verifier fetches its identifier
     * lists through {@link mdocFetch} instead.
     */
    private readonly identifierLists =
        new BoundedTtlCache<FetchedIdentifierList>({
            maxEntries: CACHE_MAX_ENTRIES,
            maxBytes: PARSED_CACHE_MAX_BYTES,
        });

    /** Identifier list fetches in progress, keyed by URI, shared by callers. */
    private readonly identifierListFetches = new Map<
        string,
        Promise<FetchedIdentifierList>
    >();

    /**
     * The tenants that used each status list URI since its entries were last
     * cleared. The caches are shared, so a tenant sees and clears only the
     * lists it used itself ({@link getCacheStats}, {@link clearTenantCache}).
     */
    private readonly tenantsByUri = new Map<string, Set<string>>();

    constructor(private readonly trustFetch: TrustFetchService) {}

    /**
     * Get the `status_list` references (uri and idx) of a wallet or key
     * attestation: of its TS3 1.5 claim (`client_status.status` or
     * `key_storage_status.status`) and of its top-level `status` claim, see
     * {@link attestationStatusReferences}.
     *
     * @param jwt The attestation JWT
     * @param kind Whether it is a wallet or a key attestation
     * @param options.skipMalformed Leave out malformed claims
     * @returns The references, the TS3 one first; empty if the attestation
     * has no `status_list` reference
     * @throws Error if the JWT cannot be decoded, and
     * MalformedStatusReferenceError if a status claim or `status_list`
     * reference is malformed and `skipMalformed` is not set
     */
    getAttestationStatusEntries(
        jwt: string,
        kind: AttestationKind,
        options: { skipMalformed?: boolean } = {},
    ): StatusListReference[] {
        return attestationStatusReferences(decodeJwt(jwt), kind, options);
    }

    /**
     * Get the `identifier_list` references (uri and id) of a wallet or key
     * attestation, from the same claims as {@link getAttestationStatusEntries},
     * see {@link attestationIdentifierListReferences}.
     *
     * @param options.skipMalformed Leave out malformed claims
     * @returns The references, the TS3 one first; empty if the attestation
     * has no `identifier_list` reference
     * @throws Error if the JWT cannot be decoded, and
     * MalformedStatusReferenceError if a status claim or `identifier_list`
     * reference is malformed and `skipMalformed` is not set
     */
    getAttestationIdentifierListEntries(
        jwt: string,
        kind: AttestationKind,
        options: { skipMalformed?: boolean } = {},
    ): IdentifierListReference[] {
        return attestationIdentifierListReferences(
            decodeJwt(jwt),
            kind,
            options,
        );
    }

    /**
     * Read the status of a referenced token from an identifier list the
     * caller already holds and whose signature it verified. Unlike
     * `IdentifierListCwt.verify` of @owf/mdoc, the signature is not checked
     * here: the caller matches the signer to the wallet provider's trust
     * list entry, which the library cannot do. The status is: revoked when
     * its identifier is listed (EAA-6.2.10.1-10.1), valid otherwise. An
     * identifier list has no suspended state (EAA-6.2.10.1-03.2).
     *
     * The claims are checked as for a status list token
     * (draft-ietf-oauth-status-list Section 8.3, made binding on identifier
     * lists by ISO/IEC 18013-5 section 12.3.6.1): `sub` is the URI the
     * referenced token names, `iat` and `exp` (EAA-6.2.10.1-08) are present,
     * the token is within its validity period, and `ttl`, if present, is a
     * positive number (Section 5.1).
     *
     * @param list The identifier list
     * @param entry The `identifier_list` claim of the referenced token
     * @param clockToleranceSeconds Clock skew allowed for `exp`, `nbf` and
     * `iat`
     * @throws InvalidStatusListTokenError if the token must not be used
     */
    getStatusFromIdentifierList(
        list: FetchedIdentifierList,
        entry: IdentifierListReference,
        clockToleranceSeconds = 0,
    ): StatusCheckResult {
        try {
            list.cwt.verifyClaims({
                uri: entry.uri,
                skewSeconds: clockToleranceSeconds,
            });
        } catch (error: any) {
            throw new InvalidStatusListTokenError(
                `Identifier list token rejected: ${error?.message ?? error}`,
            );
        }
        assertIdentifierListTtl(list.cwt);
        const status = list.identifiers.has(
            Buffer.from(entry.id).toString("hex"),
        )
            ? StatusType.Invalid
            : StatusType.Valid;
        return {
            status,
            isValid: status === StatusType.Valid,
            description: this.getStatusDescription(status),
        };
    }

    /**
     * Read the status of a referenced token from a status list JWT the
     * caller already holds and whose signature it verified. Nothing is
     * fetched, so the status comes from that same token.
     *
     * The token is checked as in draft-ietf-oauth-status-list Section 8.3
     * step 4: `typ` is `statuslist+jwt`, `sub` is the URI the referenced
     * token names, `iat` is present, `exp`, if present, has not passed, and
     * `ttl`, if present, is a positive number (Section 5.1). Without the
     * `sub` check, the host of the URI could serve another list signed by
     * the same key, in which the index is valid.
     *
     * @param statusListJwt The status list JWT
     * @param entry The `status_list` claim of the referenced token
     * @param clockToleranceSeconds Clock skew allowed for `exp`
     * @returns The status check result
     * @throws InvalidStatusListTokenError if the token must not be used
     */
    getStatusFromStatusListJwt(
        statusListJwt: string,
        entry: StatusListReference,
        clockToleranceSeconds = 0,
    ): StatusCheckResult {
        let header: ReturnType<typeof decodeProtectedHeader>;
        let payload: ReturnType<typeof decodeJwt>;
        try {
            header = decodeProtectedHeader(statusListJwt);
            payload = decodeJwt(statusListJwt);
        } catch (error: any) {
            throw new InvalidStatusListTokenError(
                `Status list token cannot be decoded: ${error?.message ?? error}`,
            );
        }

        const typ = typeof header.typ === "string" ? header.typ : undefined;
        if (!typ || !STATUS_LIST_JWT_TYPES.has(typ.toLowerCase())) {
            throw new InvalidStatusListTokenError(
                `Status list token has typ ${typ ?? "(none)"}, expected statuslist+jwt`,
            );
        }
        if (payload.sub !== entry.uri) {
            throw new InvalidStatusListTokenError(
                `Status list token sub ${payload.sub ?? "(none)"} does not match the status list URI ${entry.uri}`,
            );
        }
        if (typeof payload.iat !== "number") {
            throw new InvalidStatusListTokenError(
                "Status list token has no iat",
            );
        }
        const now = Math.floor(Date.now() / 1000);
        if (
            payload.exp !== undefined &&
            (typeof payload.exp !== "number" ||
                payload.exp + clockToleranceSeconds <= now)
        ) {
            throw new InvalidStatusListTokenError(
                "Status list token has expired",
            );
        }
        const ttl = payload.ttl;
        assertPositiveTtl(ttl, "Status list token");

        const claim = payload.status_list as
            | { bits?: unknown; lst?: unknown }
            | undefined;
        const bits = claim?.bits;
        if (bits !== 1 && bits !== 2 && bits !== 4 && bits !== 8) {
            throw new InvalidStatusListTokenError(
                "Status list token has no valid status_list.bits",
            );
        }
        if (typeof claim?.lst !== "string") {
            throw new InvalidStatusListTokenError(
                "Status list token has no status_list.lst",
            );
        }

        const bytes = this.inflatedList(
            statusListJwt,
            entry.uri,
            claim.lst,
            ttl,
            payload.exp,
        );
        const status = readStatus(bytes, bits, entry.idx);

        return {
            status,
            isValid: status === StatusType.Valid,
            description: this.getStatusDescription(status),
        };
    }

    /**
     * The decompressed `lst` of a status list JWT, from cache while the same
     * token is served for the URI. Token requests of one wallet then do not
     * decompress the list every time.
     */
    private inflatedList(
        jwt: string,
        uri: string,
        lst: string,
        ttl?: number,
        exp?: number,
    ): Uint8Array {
        const cached = this.inflatedLists.get(uri);
        if (cached?.jwt === jwt) {
            return cached.bytes;
        }

        const bytes = inflateStatusList(
            base64url.decode(lst),
            STATUS_LIST_MAX_INFLATED_BYTES,
        );

        // The token is counted too: it stays in memory through this entry
        // after getStatusListJwt's cache evicts it.
        this.inflatedLists.set(
            uri,
            { jwt, bytes },
            tokenBytes(jwt) + bytes.byteLength,
            this.cacheExpiresAt(ttl, exp),
        );
        return bytes;
    }

    /**
     * Fetch a status list JWT from a URI.
     *
     * @param uri The URI to fetch
     * @param timeoutMs Timeout in milliseconds
     * @returns The raw JWT string
     */
    private async fetchStatusListToken(
        uri: string,
        timeoutMs = STATUS_LIST_TIMEOUT_MS,
        type: "jwt" | "cwt" = "jwt",
    ): Promise<string | Uint8Array> {
        try {
            const response = await this.trustFetch.get(uri, {
                timeoutMs,
                maxBytes: STATUS_LIST_MAX_BYTES,
                accept:
                    type === "cwt"
                        ? STATUS_LIST_CWT
                        : "application/statuslist+jwt",
            });

            const contentType = (response.contentType ?? "").toLowerCase();

            if (contentType.includes(STATUS_LIST_CWT)) {
                return new Uint8Array(response.bytes);
            }

            return response.body.trim();
        } catch (error: any) {
            // Marks the list as unavailable for the best-effort revocation
            // policy.
            throw new RevocationListUnavailableError(
                `Failed to fetch status list from ${uri}: ${error?.message || error}`,
            );
        }
    }

    /**
     * When a status list token fetched now leaves the cache: after its ttl
     * (in seconds, capped at {@link MAX_CACHE_TTL_MS}) or the default cache
     * time, and at its exp (epoch seconds) at the latest. A ttl that is not
     * a positive number counts as none, so it cannot end the cache time
     * before the token was fetched.
     */
    private cacheExpiresAt(ttl: unknown, exp?: number): number {
        const ttlMs = isPositiveTtl(ttl)
            ? Math.min(ttl * 1000, MAX_CACHE_TTL_MS)
            : DEFAULT_CACHE_TTL_MS;
        const expiresAt = Date.now() + ttlMs;
        return exp ? Math.min(expiresAt, exp * 1000) : expiresAt;
    }

    /**
     * Get a human-readable description for a status value.
     */
    private getStatusDescription(status: StatusType): string {
        switch (status) {
            case StatusType.Valid:
                return "Valid";
            case StatusType.Invalid:
                return "Invalid/Revoked";
            case StatusType.Suspended:
                return "Suspended";
            default:
                return `Unknown status (${status})`;
        }
    }

    /**
     * Clear the cache for a specific URI or all URIs.
     *
     * @param uri Optional URI to clear. If not provided, clears all.
     */
    clearCache(uri?: string): void {
        if (uri) {
            this.cachedJwts.delete(uri);
            this.cachedCwts.delete(uri);
            this.inflatedLists.delete(uri);
            this.identifierLists.delete(uri);
            this.tenantsByUri.delete(uri);
        } else {
            this.cachedJwts.clear();
            this.cachedCwts.clear();
            this.inflatedLists.clear();
            this.identifierLists.clear();
            this.tenantsByUri.clear();
        }
    }

    /**
     * Clear the status lists the tenant used. Another tenant that uses one
     * of them too fetches it again on its next check.
     */
    clearTenantCache(tenantId: string): void {
        for (const [uri, tenants] of this.tenantsByUri) {
            if (tenants.has(tenantId)) {
                this.clearCache(uri);
            }
        }
    }

    /**
     * Get cache statistics for monitoring. Expired entries are not counted.
     *
     * @param tenantId Count only the status lists this tenant used; without
     * it, all of them
     */
    getCacheStats(tenantId?: string): {
        size: number;
        jwtCacheSize: number;
        uris: string[];
    } {
        const uris = this.cachedUris();
        const visible = (uri: string) =>
            tenantId === undefined ||
            this.tenantsByUri.get(uri)?.has(tenantId) === true;
        const count = (keys: IterableIterator<string>) =>
            Array.from(keys).filter(visible).length;
        return {
            size: count(this.inflatedLists.keys()),
            jwtCacheSize: count(this.cachedJwts.keys()),
            uris: Array.from(uris).filter(visible),
        };
    }

    /** The URIs of all unexpired entries. */
    private cachedUris(): Set<string> {
        this.cachedJwts.deleteExpired();
        this.cachedCwts.deleteExpired();
        this.inflatedLists.deleteExpired();
        this.identifierLists.deleteExpired();
        return new Set([
            ...this.cachedJwts.keys(),
            ...this.cachedCwts.keys(),
            ...this.inflatedLists.keys(),
            ...this.identifierLists.keys(),
        ]);
    }

    /**
     * Remember that the tenant used the status list at `uri`, after it was
     * served from or put in the cache. URIs no longer cached are dropped once
     * {@link TENANT_USES_MAX_ENTRIES} are kept, so the map does not grow with
     * every URI a presented credential names.
     */
    private recordUse(uri: string, tenantId: string | undefined): void {
        if (tenantId === undefined) {
            return;
        }
        let tenants = this.tenantsByUri.get(uri);
        if (!tenants) {
            if (this.tenantsByUri.size >= TENANT_USES_MAX_ENTRIES) {
                const cached = this.cachedUris();
                for (const known of this.tenantsByUri.keys()) {
                    if (!cached.has(known)) {
                        this.tenantsByUri.delete(known);
                    }
                }
            }
            tenants = new Set();
            this.tenantsByUri.set(uri, tenants);
        }
        tenants.add(tenantId);
    }

    /**
     * Get a status list JWT from cache or fetch it.
     * The JWT is cached based on its TTL/exp claims.
     *
     * @param uri The URI of the status list JWT
     * @param tenantId The tenant whose check needs the list. Without one,
     * the list is only listed and cleared for the whole instance.
     * @returns The raw JWT string
     */
    async getStatusListJwt(
        uri: string,
        tenantId: string | undefined,
    ): Promise<string> {
        // Check if we have a valid cached entry
        const cached = this.cachedJwts.get(uri);
        if (cached) {
            this.logger.debug(`Using cached status list JWT for ${uri}`);
            this.recordUse(uri, tenantId);
            return cached;
        }

        // Fetch and cache
        this.logger.debug(`Fetching status list JWT from ${uri}`);
        const token = await this.fetchStatusListToken(uri);
        if (typeof token !== "string") {
            throw new TypeError(
                `Status list at ${uri} returned CWT while JWT was requested`,
            );
        }
        // A copy: the token is trimmed from the response body, and V8 can keep
        // the whole body in memory for a trimmed string.
        const jwt = Buffer.from(token).toString();

        // Extract TTL and exp from the JWT payload
        const payload = decodeJwt(jwt);
        // Read before the signature is verified: cacheExpiresAt ignores a ttl
        // that is not a positive number; getStatusFromStatusListJwt refuses it.
        const exp = typeof payload.exp === "number" ? payload.exp : undefined;

        this.cachedJwts.set(
            uri,
            jwt,
            tokenBytes(jwt),
            this.cacheExpiresAt(payload.ttl, exp),
        );
        // Once cached, so pruning the uses cannot drop the URI.
        this.recordUse(uri, tenantId);

        return jwt;
    }

    /**
     * Get a status list CWT from cache or fetch it.
     * The CWT is cached based on its ttl/exp claims.
     *
     * @param uri The URI of the status list CWT
     * @param tenantId The tenant whose check needs the list, see
     * {@link getStatusListJwt}
     * @returns The raw CWT bytes
     * @throws InvalidStatusListTokenError if a map in the token repeats a key,
     * or its list cannot be decompressed or decompresses to more than
     * {@link STATUS_LIST_CWT_MAX_INFLATED_BYTES}
     */
    async getStatusListCwt(
        uri: string,
        tenantId: string | undefined,
    ): Promise<Uint8Array> {
        const cached = this.cachedCwts.get(uri);
        if (cached) {
            this.logger.debug(`Using cached status list CWT for ${uri}`);
            this.recordUse(uri, tenantId);
            return cached;
        }

        this.logger.debug(`Fetching status list CWT from ${uri}`);
        const token = await this.fetchStatusListToken(
            uri,
            STATUS_LIST_TIMEOUT_MS,
            "cwt",
        );
        if (typeof token === "string") {
            throw new TypeError(
                `Status list at ${uri} was not served as ${STATUS_LIST_CWT}`,
            );
        }

        const { payload } = StatusListCwt.fromToken(token);
        assertUniqueCwtMapKeys(token, `Status list token at ${uri}`);
        // @owf/mdoc decompresses the list without a limit once it has
        // verified the token, so an oversized list is refused before it gets
        // there. The token is not verified yet, but decompressing it here
        // takes at most the limit.
        inflateStatusList(
            payload.getClaim(StatusListCwtClaimKey.StatusList)
                .compressedStatusList,
            STATUS_LIST_CWT_MAX_INFLATED_BYTES,
        );
        this.cachedCwts.set(
            uri,
            token,
            tokenBytes(token),
            this.cacheExpiresAt(
                payload.timeToLive,
                payload.expirationTime
                    ? Math.floor(payload.expirationTime.getTime() / 1000)
                    : undefined,
            ),
        );
        this.recordUse(uri, tenantId);

        return token;
    }

    /**
     * Get an identifier list token (`application/identifierlist+cwt`,
     * ETSI TS 119 472-1 EAA-6.2.10.1-10.3) from cache or fetch it, for a
     * wallet or key attestation. It is fetched with the outbound URL policy,
     * size limit and timeout of status lists, and cached by its ttl and exp
     * like them. The caller verifies its signature.
     *
     * @param uri The `identifier_list.uri` of the attestation
     * @param tenantId The tenant whose check needs the list, see
     * {@link getStatusListJwt}
     * @throws RevocationListUnavailableError if the list cannot be fetched
     * @throws InvalidStatusListTokenError if the response is not an
     * identifier list token, a map in it repeats a key, or it holds more than
     * {@link IDENTIFIER_LIST_MAX_ENTRIES} identifiers
     */
    async getIdentifierList(
        uri: string,
        tenantId: string | undefined,
    ): Promise<FetchedIdentifierList> {
        const cached = this.identifierLists.get(uri);
        if (cached) {
            this.logger.debug(`Using cached identifier list for ${uri}`);
            this.recordUse(uri, tenantId);
            return cached;
        }

        // Concurrent token requests for one list fetch and decode it once.
        let fetching = this.identifierListFetches.get(uri);
        if (!fetching) {
            fetching = this.fetchIdentifierList(uri).finally(() =>
                this.identifierListFetches.delete(uri),
            );
            this.identifierListFetches.set(uri, fetching);
        }
        const list = await fetching;
        this.recordUse(uri, tenantId);
        return list;
    }

    /** Fetch, decode and cache an identifier list, see {@link getIdentifierList}. */
    private async fetchIdentifierList(
        uri: string,
    ): Promise<FetchedIdentifierList> {
        this.logger.debug(`Fetching identifier list from ${uri}`);
        const response = await this.trustFetch
            .get(uri, {
                timeoutMs: STATUS_LIST_TIMEOUT_MS,
                maxBytes: STATUS_LIST_MAX_BYTES,
                accept: MdocMediaTypes.IdentifierListCwt,
            })
            .catch((error: any) => {
                throw new RevocationListUnavailableError(
                    `Failed to fetch identifier list from ${uri}: ${error?.message || error}`,
                );
            });
        // As @owf/mdoc does for mDOCs: a response without a content type is
        // read, one with another content type is not.
        const contentType = response.contentType?.toLowerCase();
        if (
            contentType &&
            !contentType.includes(MdocMediaTypes.IdentifierListCwt)
        ) {
            throw new InvalidStatusListTokenError(
                `Identifier list at ${uri} was not served as ${MdocMediaTypes.IdentifierListCwt}`,
            );
        }
        const token = new Uint8Array(response.bytes);

        let cwt: IdentifierListCwt;
        try {
            cwt = IdentifierListCwt.fromToken(token);
        } catch (error: any) {
            throw new InvalidStatusListTokenError(
                `Identifier list token cannot be decoded: ${error?.message ?? error}`,
            );
        }
        assertUniqueCwtMapKeys(token, `Identifier list token at ${uri}`);
        const listed = cwt.payload.identifierList.identifiers;
        if (listed.size > IDENTIFIER_LIST_MAX_ENTRIES) {
            throw new InvalidStatusListTokenError(
                `Identifier list at ${uri} holds ${listed.size} identifiers, more than ${IDENTIFIER_LIST_MAX_ENTRIES}`,
            );
        }
        const identifiers = new Set<string>();
        let bytes = tokenBytes(token);
        for (const id of listed.keys()) {
            const key = Buffer.from(id).toString("hex");
            identifiers.add(key);
            bytes += key.length * 2 + IDENTIFIER_OVERHEAD_BYTES;
        }
        const list: FetchedIdentifierList = { token, cwt, identifiers };

        const ttl = cwt.payload.getClaim(StatusListCwtClaimKey.TimeToLive);
        const exp = cwt.payload.expirationTime;
        this.identifierLists.set(
            uri,
            list,
            bytes,
            this.cacheExpiresAt(
                ttl,
                exp ? Math.floor(exp.getTime() / 1000) : undefined,
            ),
        );
        return list;
    }

    /**
     * `fetch` for the mDOC verifier's `MdocContext`. @owf/mdoc downloads the
     * status list or ISO/IEC 18013-5 identifier list named in a presented
     * mDOC's MSO through it, so these requests get the outbound URL policy,
     * size limit and timeout of SD-JWT status lists, and status lists come
     * from the cache.
     *
     * A list that cannot be fetched, including a non-2xx response, is thrown
     * as {@link RevocationListUnavailableError} rather than returned, so the
     * best-effort revocation mode can tell it from an invalid or revoking list.
     *
     * @owf/mdoc decodes a status list `idx` as a non-negative integer and a
     * `uri` as a string, but passes any string here: a `uri` that is not an
     * absolute URI is thrown as {@link MalformedStatusReferenceError} and
     * not fetched, so best-effort mode does not take it for an unavailable
     * list. A status list CWT whose list decompresses to more than
     * {@link STATUS_LIST_CWT_MAX_INFLATED_BYTES}, and a status list or
     * identifier list token in which a map repeats a key (RFC 9052 section
     * 3), is thrown as {@link InvalidStatusListTokenError}, which rejects the
     * credential in every mode, and so is an identifier list whose `ttl` is
     * not a positive number.
     *
     * @param tenantId The tenant whose presentation is verified, see
     * {@link getStatusListJwt}
     */
    readonly mdocFetch = async (
        input: Parameters<typeof fetch>[0],
        init: Parameters<typeof fetch>[1],
        tenantId: string | undefined,
    ): Promise<Response> => {
        const uri = input instanceof Request ? input.url : input.toString();
        if (!isAbsoluteUri(uri)) {
            throw new MalformedStatusReferenceError(
                "The MSO references a status list or identifier list whose uri is not an absolute URI",
            );
        }
        const accept = new Headers(init?.headers).get("accept") ?? "";

        if (accept.includes(STATUS_LIST_CWT)) {
            const cwt = await this.getStatusListCwt(uri, tenantId);
            return new Response(toBuffer(cwt), {
                headers: { "content-type": STATUS_LIST_CWT },
            });
        }

        // Identifier lists are not cached.
        const response = await this.trustFetch
            .get(uri, {
                timeoutMs: STATUS_LIST_TIMEOUT_MS,
                maxBytes: STATUS_LIST_MAX_BYTES,
                accept: accept || undefined,
            })
            .catch((error: any) => {
                throw new RevocationListUnavailableError(
                    `Failed to fetch identifier list from ${uri}: ${error?.message || error}`,
                );
            });
        assertUniqueCwtMapKeys(
            new Uint8Array(response.bytes),
            `Identifier list token at ${uri}`,
        );
        // @owf/mdoc checks the identifier list but not its ttl. A COSE
        // message it cannot decode as an identifier list is left to it to
        // refuse. This runs before the library checks the content type and
        // signature; it can only refuse, so an unsigned list with a bad ttl is
        // refused for its ttl.
        let identifierList: IdentifierListCwt | undefined;
        try {
            identifierList = IdentifierListCwt.fromToken(
                new Uint8Array(response.bytes),
            );
        } catch {
            // Refused by @owf/mdoc below.
        }
        if (identifierList) {
            assertIdentifierListTtl(identifierList);
        }
        return new Response(toBuffer(response.bytes), {
            headers: response.contentType
                ? { "content-type": response.contentType }
                : undefined,
        });
    };
}
