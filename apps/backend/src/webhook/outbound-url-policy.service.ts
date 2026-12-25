import { type LookupAddress, lookup as lookupCallback } from "node:dns";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { BadRequestException, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { isListedHost, PrivateTargets } from "./domain/private-targets.js";

/** Response of {@link OutboundUrlPolicyService.get}; redirects are not followed. */
export interface OutboundResponse {
    status: number;
    location?: string;
    contentType?: string;
    /** UTF-8 decoding of {@link bytes}. */
    body: string;
    bytes: Buffer;
}

/** Final response of {@link OutboundUrlPolicyService.getFollowingRedirects}. */
export interface OutboundFinalResponse extends OutboundResponse {
    /** URL of the last hop, which produced this response. */
    url: string;
}

interface OutboundGetOptions {
    /** Idle time of the socket after which a request fails. */
    timeoutMs: number;
    /**
     * Aborts the request, whatever its progress, for example
     * `AbortSignal.timeout(ms)` to bound the total time of a download that
     * keeps the socket busy. Applies to every redirect hop.
     */
    signal?: AbortSignal;
    maxBytes: number;
    headers?: Record<string, string>;
    /** Allow `http:` targets even when `OUTBOUND_URL_ALLOW_HTTP` is off. */
    allowHttp?: boolean;
    /**
     * Origins that skip the policy, such as EUDIPLO's own `PUBLIC_URL`. Every
     * redirect hop is matched again, so a trusted origin cannot redirect to a
     * blocked target.
     */
    trustedOrigins?: string[];
    /** `false` skips TLS certificate verification; it is on by default. */
    rejectUnauthorized?: boolean;
}

/** Raised by {@link OutboundUrlPolicyService.safeLookup} for a blocked address. */
export class OutboundAddressBlockedError extends Error {}

@Injectable()
export class OutboundUrlPolicyService {
    constructor(private readonly configService: ConfigService) {}

    /**
     * `dns.lookup` replacement for outbound connections. It validates the
     * addresses that are actually connected to, so a hostname cannot pass
     * {@link assertSafeUrl} with a public address and then resolve to a private
     * one for the connection (DNS rebinding).
     */
    readonly safeLookup: LookupFunction = (hostname, options, callback) => {
        lookupCallback(
            hostname,
            { ...options, all: true },
            (error, addresses: LookupAddress[]) => {
                if (error) return callback(error, "", 0);
                if (
                    !this.allowPrivateNetwork() &&
                    (addresses.length === 0 ||
                        !this.allowsAddresses(hostname, addresses))
                ) {
                    return callback(
                        new OutboundAddressBlockedError(
                            "Outbound URL target resolves to a private or loopback IP",
                        ),
                        "",
                        0,
                    );
                }
                if (options.all) return callback(null, addresses);
                return callback(
                    null,
                    addresses[0].address,
                    addresses[0].family,
                );
            },
        );
    };

    /**
     * GET a URL that passed {@link assertSafeUrl}, validating the connected
     * address, bounding time and response size, and not following redirects.
     * URLs of {@link OutboundGetOptions.trustedOrigins} skip both checks.
     */
    async get(
        url: string,
        options: OutboundGetOptions,
    ): Promise<OutboundResponse> {
        const trusted = this.isTrustedOrigin(url, options.trustedOrigins);
        if (!trusted) {
            await this.assertSafeUrl(url, { allowHttp: options.allowHttp });
        }
        const target = new URL(url);
        const send = target.protocol === "https:" ? httpsRequest : httpRequest;
        return new Promise<OutboundResponse>((resolve, reject) => {
            // Settle once: an aborted oversized response must never resolve
            // with truncated data.
            let settled = false;
            const fail = (error: Error) => {
                if (settled) return;
                settled = true;
                request.destroy();
                reject(error);
            };
            const request = send(
                target,
                {
                    method: "GET",
                    headers: options.headers,
                    lookup: trusted ? undefined : this.safeLookup,
                    rejectUnauthorized: options.rejectUnauthorized ?? true,
                    // No connection pooling: every request opens a fresh
                    // connection, so the address check in safeLookup always
                    // runs instead of reusing a socket from another request.
                    agent: false,
                    timeout: options.timeoutMs,
                },
                (response) => {
                    const chunks: Buffer[] = [];
                    let size = 0;
                    response.on("data", (chunk: Buffer) => {
                        size += chunk.length;
                        if (size > options.maxBytes) {
                            fail(
                                new Error(
                                    `Outbound response exceeds ${options.maxBytes} bytes`,
                                ),
                            );
                            return;
                        }
                        chunks.push(chunk);
                    });
                    response.on("end", () => {
                        if (settled) return;
                        settled = true;
                        const bytes = Buffer.concat(chunks);
                        resolve({
                            status: response.statusCode ?? 0,
                            location: response.headers.location,
                            contentType: response.headers["content-type"],
                            body: bytes.toString("utf8"),
                            bytes,
                        });
                    });
                    response.on("error", fail);
                },
            );
            request.on("timeout", () =>
                fail(
                    new Error(
                        `Outbound request timed out after ${options.timeoutMs} ms`,
                    ),
                ),
            );
            request.on("error", fail);
            const { signal } = options;
            if (signal) {
                const abort = () =>
                    fail(new Error("Outbound request was aborted"));
                if (signal.aborted) abort();
                signal.addEventListener("abort", abort, { once: true });
                request.on("close", () =>
                    signal.removeEventListener("abort", abort),
                );
            }
            request.end();
        });
    }

    /**
     * {@link get} that follows up to `maxRedirects` redirects. Every hop goes
     * through {@link get}, so a public URL cannot redirect to a blocked target.
     *
     * @param options.sameOriginRedirects refuse a redirect to another origin
     * than that of `url`, before it is requested
     */
    async getFollowingRedirects(
        url: string,
        options: OutboundGetOptions & {
            maxRedirects: number;
            sameOriginRedirects?: boolean;
        },
    ): Promise<OutboundFinalResponse> {
        let currentUrl = url;
        for (let hop = 0; hop <= options.maxRedirects; hop++) {
            const response = await this.get(currentUrl, options);
            if (response.status < 300 || response.status >= 400) {
                return { ...response, url: currentUrl };
            }
            if (!response.location) {
                throw new BadRequestException(
                    "Outbound request was redirected without a location header",
                );
            }
            currentUrl = new URL(response.location, currentUrl).toString();
            if (options.sameOriginRedirects && !isOnOrigin(currentUrl, [url])) {
                throw new BadRequestException(
                    "Outbound request was redirected to another origin",
                );
            }
        }
        throw new BadRequestException(
            `Outbound request exceeded ${options.maxRedirects} redirects`,
        );
    }

    /**
     * @param overrides.allowHttp allow `http:` even when
     * `OUTBOUND_URL_ALLOW_HTTP` is off
     * @param overrides.resolveHost `false` skips the DNS lookup of a host
     * name, for URLs that are stored now and requested later: the scheme,
     * allowlist, reserved names and address literals are still checked, and
     * {@link safeLookup} checks the address when the URL is requested
     */
    async assertSafeUrl(
        url: string,
        overrides: { allowHttp?: boolean; resolveHost?: boolean } = {},
    ): Promise<void> {
        const refused = this.refusedUrl(url, overrides);
        if (refused !== undefined) throw new BadRequestException(refused);

        if (this.allowPrivateNetwork() || overrides.resolveHost === false) {
            return;
        }
        const hostname = new URL(url).hostname.toLowerCase();
        // An address literal was checked above and is not looked up.
        if (isIP(hostname.replace(/^\[(.*)\]$/, "$1")) > 0) {
            return;
        }

        let resolved;
        try {
            resolved = await lookup(hostname, { all: true, verbatim: true });
        } catch {
            throw new BadRequestException(
                "Outbound URL host cannot be resolved",
            );
        }

        if (resolved.length === 0) {
            throw new BadRequestException(
                "Outbound URL host cannot be resolved",
            );
        }

        if (!this.allowsAddresses(hostname, resolved)) {
            throw new BadRequestException(
                "Outbound URL target resolves to a private or loopback IP",
            );
        }
    }

    /**
     * Why the policy refuses `url` without looking up its host name, or
     * undefined: the scheme, the allowlist, reserved names and address
     * literals. For URLs that are stored now and requested later, where
     * {@link safeLookup} checks the address of a host name on every
     * connection. Node does not look up an address literal, so that check
     * never sees one.
     *
     * @param overrides.allowHttp allow `http:` even when
     * `OUTBOUND_URL_ALLOW_HTTP` is off
     */
    refusedUrl(
        url: string,
        overrides: { allowHttp?: boolean } = {},
    ): string | undefined {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return "Invalid outbound URL";
        }

        const protocol = parsed.protocol.toLowerCase();
        if (
            protocol !== "https:" &&
            !(protocol === "http:" && (overrides.allowHttp || this.allowHttp()))
        ) {
            return "Outbound URL must use HTTPS in this environment";
        }

        const hostname = parsed.hostname.toLowerCase();
        const allowlistedHosts = this.allowedHosts();
        if (
            allowlistedHosts.length > 0 &&
            !isListedHost(hostname, allowlistedHosts)
        ) {
            return "Outbound URL host is not in the allowlist";
        }

        if (this.allowPrivateNetwork()) {
            return undefined;
        }

        const privateTargets = this.privateTargets();
        if (
            this.isReservedHost(hostname) &&
            !privateTargets.allowsHost(hostname)
        ) {
            return "Outbound URL host is not allowed in this environment";
        }

        // URL hostnames carry IPv6 literals in brackets.
        const literal = hostname.replace(/^\[(.*)\]$/, "$1");
        if (
            isIP(literal) > 0 &&
            !privateTargets.allowsAddress(literal, literal)
        ) {
            return "Outbound URL target resolves to a private or loopback IP";
        }
        return undefined;
    }

    private isTrustedOrigin(url: string, trustedOrigins: string[] = []) {
        return isOnOrigin(url, trustedOrigins);
    }

    /** Whether `OUTBOUND_URL_ALLOW_HTTP` allows `http:` URLs. */
    allowHttp(): boolean {
        return this.readBoolean("OUTBOUND_URL_ALLOW_HTTP", false);
    }

    private allowPrivateNetwork(): boolean {
        return this.readBoolean("OUTBOUND_URL_ALLOW_PRIVATE_NETWORK", false);
    }

    /** Whether the policy allows a request to `hostname` on all addresses. */
    private allowsAddresses(
        hostname: string,
        addresses: LookupAddress[],
    ): boolean {
        const privateTargets = this.privateTargets();
        return addresses.every(({ address }) =>
            privateTargets.allowsAddress(hostname, address),
        );
    }

    /** The non-public hosts and ranges the operator allows. */
    private privateTargets(): PrivateTargets {
        return PrivateTargets.parse(
            this.configService.get<string>(
                "OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS",
                "",
            ),
        );
    }

    private readBoolean(key: string, fallback: boolean): boolean {
        const configured = this.configService.get<string | boolean>(
            key,
            fallback,
        );
        if (configured === undefined || configured === null) {
            return fallback;
        }
        if (typeof configured === "boolean") {
            return configured;
        }
        return configured.toLowerCase() === "true";
    }

    private allowedHosts(): string[] {
        const raw = this.configService.get<string>(
            "OUTBOUND_URL_ALLOWED_HOSTS",
            "",
        );
        if (!raw) return [];
        return raw
            .split(",")
            .map((value) => value.trim().toLowerCase())
            .filter((value) => value.length > 0);
    }

    private isReservedHost(hostname: string): boolean {
        return hostname === "localhost" || hostname.endsWith(".localhost");
    }
}

/**
 * Whether `url` has the origin of one of `origins`. Opaque origins ("null"),
 * e.g. of data: URLs, and URLs that do not parse never match.
 */
export function isOnOrigin(url: string, origins: readonly string[]): boolean {
    const origin = originOf(url);
    return (
        origin !== undefined &&
        origins.some((candidate) => originOf(candidate) === origin)
    );
}

function originOf(url: string): string | undefined {
    try {
        const { origin } = new URL(url);
        return origin === "null" ? undefined : origin;
    } catch {
        return undefined;
    }
}
