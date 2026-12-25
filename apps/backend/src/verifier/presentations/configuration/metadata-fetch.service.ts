import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";

/**
 * The one answer to every failed download. Which step failed, the status, the
 * final URL and the network error would tell the caller about hosts that only
 * the backend reaches, so they are logged instead.
 */
const METADATA_NOT_LOADED =
    "The metadata could not be loaded. Check that the URL uses HTTPS, is allowed by the outbound URL policy, answers with JSON or a JWT, and does not redirect to another origin. The server log has the reason.";

const WELL_KNOWN_PATH = "/.well-known/openid-credential-issuer";

/**
 * Fetches externally hosted issuer/schema metadata under the shared outbound
 * URL policy (`OUTBOUND_URL_*` settings). Every redirect hop is checked and
 * must stay on the requested origin, and the connected address is validated
 * at connect time.
 */
@Injectable()
export class MetadataFetchService {
    private readonly logger = new Logger(MetadataFetchService.name);
    private readonly timeoutMs = 5000;
    private readonly maxRedirects = 3;
    /** Total time of one download, also when the host sends slowly. */
    private readonly maxDurationMs = 15_000;
    private readonly maxResponseBytes = 5 * 1024 * 1024;

    constructor(private readonly outboundUrlPolicy: OutboundUrlPolicyService) {}

    /** Downloads metadata: parsed JSON, or a bare JWT as `{ signedJwt }`. */
    async fetch(metadataUrl: string): Promise<string | object> {
        const text = await this.fetchText(metadataUrl);
        try {
            return JSON.parse(text);
        } catch {
            if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(text)) {
                return { signedJwt: text };
            }
            throw this.notLoaded(
                metadataUrl,
                "the response is not valid JSON or JWT",
            );
        }
    }

    /** Downloads a document as sent, for callers that check its digest. */
    async fetchText(
        metadataUrl: string,
        maxBytes = this.maxResponseBytes,
    ): Promise<string> {
        this.assertNoUserinfo(metadataUrl);

        const response = await this.outboundUrlPolicy
            .getFollowingRedirects(metadataUrl, {
                timeoutMs: this.timeoutMs,
                signal: AbortSignal.timeout(this.maxDurationMs),
                maxBytes,
                maxRedirects: this.maxRedirects,
                sameOriginRedirects: true,
                headers: { accept: "application/json" },
            })
            .catch((error: unknown) => {
                throw this.notLoaded(
                    metadataUrl,
                    error instanceof Error ? error.message : "unknown error",
                );
            });

        if (response.status < 200 || response.status >= 300) {
            throw this.notLoaded(metadataUrl, `HTTP ${response.status}`);
        }

        return response.body;
    }

    /** Logs `reason` and returns the exception that does not name it. */
    private notLoaded(metadataUrl: string, reason: string) {
        // The query may hold a token of the caller.
        const { origin, pathname } = new URL(metadataUrl);
        this.logger.warn(
            `Failed to load metadata from ${origin}${pathname}: ${reason}`,
        );
        return new BadRequestException(METADATA_NOT_LOADED);
    }

    buildCredentialIssuerMetadataUrl(inputUrl: string): string {
        const { origin, path } = this.parseIssuerUrl(inputUrl);
        return `${origin}${WELL_KNOWN_PATH}${path}`;
    }

    /**
     * Whether `credentialIssuer`, as published in the metadata, is the issuer
     * `inputUrl` asks for. Both are compared as parsed URLs without a trailing
     * slash, since {@link buildCredentialIssuerMetadataUrl} drops it as well.
     */
    isRequestedIssuer(inputUrl: string, credentialIssuer: string): boolean {
        const requested = this.parseIssuerUrl(inputUrl);
        let published: URL;
        try {
            published = new URL(credentialIssuer);
        } catch {
            return false;
        }
        return (
            !published.username &&
            !published.password &&
            !published.search &&
            !published.hash &&
            published.origin === requested.origin &&
            published.pathname.replace(/\/$/, "") === requested.path
        );
    }

    /**
     * Origin and path of the issuer identifier that an issuer URL or the URL
     * of its metadata stands for; the path has no trailing slash.
     */
    private parseIssuerUrl(inputUrl: string): { origin: string; path: string } {
        let parsedUrl: URL;
        try {
            parsedUrl = new URL(inputUrl.trim());
        } catch {
            throw new BadRequestException("issuerUrl must be a valid URL");
        }

        if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
            throw new BadRequestException(
                "issuerUrl must use http or https protocol",
            );
        }
        if (parsedUrl.search || parsedUrl.hash) {
            throw new BadRequestException(
                "issuerUrl must not include query parameters or fragments",
            );
        }

        const path = parsedUrl.pathname.replace(/\/$/, "");
        const isMetadataUrl =
            path === WELL_KNOWN_PATH || path.startsWith(`${WELL_KNOWN_PATH}/`);
        return {
            origin: parsedUrl.origin,
            path: isMetadataUrl ? path.slice(WELL_KNOWN_PATH.length) : path,
        };
    }

    private assertNoUserinfo(inputUrl: string): void {
        let parsedUrl: URL;
        try {
            parsedUrl = new URL(inputUrl);
        } catch {
            throw new BadRequestException("The URL is not valid");
        }
        if (parsedUrl.username || parsedUrl.password) {
            throw new BadRequestException(
                "The URL must not include userinfo credentials",
            );
        }
    }
}
