import { readStringFlag } from "../../options.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../types.js";
import { resolveInstance } from "../../services/instance-selection.js";
import { describeRequestError } from "../../services/url.js";
import { printable } from "../shared.js";

/**
 * An authenticated client for the management API of the selected instance.
 * The token decides the tenant and the roles; the CLI never chooses them.
 */
export interface ManagementApi {
    /** Base URL of the instance, ending in a slash. */
    readonly baseUrl: string;
    url(path: string): URL;
    /**
     * Sends a request with the bearer token. A response that is not OK is
     * turned into an `ApiError`; nothing of the response body is passed on
     * except the backend's `message` for 400 and 409.
     */
    request(url: URL, init?: RequestInit): Promise<Response>;
}

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
        this.name = "ApiError";
    }
}

export function createManagementApi(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): ManagementApi {
    const [, instance] = resolveInstance(config, parsed);
    const token =
        readStringFlag(parsed.flags, "token") ?? context.env.EUDIPLO_TOKEN;
    if (!token)
        throw new Error(
            "An access token is required via --token or EUDIPLO_TOKEN.",
        );
    const baseUrl = `${instance.url.replace(/\/$/, "")}/`;
    return {
        baseUrl,
        url: (path) => new URL(path, baseUrl),
        request: async (url, init = {}) => {
            const headers = new Headers(init.headers);
            headers.set("authorization", `Bearer ${token}`);
            let response: Response;
            try {
                response = await context.fetch(url, { ...init, headers });
            } catch (error) {
                if (init.signal?.aborted) throw error;
                throw new Error(
                    `${url.pathname} could not be reached: ${describeRequestError(error, url)}`,
                );
            }
            if (!response.ok) throw await apiError(url, response);
            return response;
        },
    };
}

async function apiError(url: URL, response: Response): Promise<ApiError> {
    const { status } = response;
    if (status === 401)
        return new ApiError(
            "The access token was rejected (HTTP 401): it is missing, expired or not valid for this instance.",
            status,
        );
    if (status === 403)
        return new ApiError(
            `The access token lacks a role for ${url.pathname} (HTTP 403).`,
            status,
        );
    const detail =
        status === 400 || status === 409
            ? await backendMessage(response)
            : undefined;
    const suffix = detail ? `: ${printable(detail)}` : "";
    return new ApiError(
        `${url.pathname} returned HTTP ${status}${suffix}`,
        status,
    );
}

/** The `message` of a NestJS error body, never the whole body. */
async function backendMessage(response: Response): Promise<string | undefined> {
    try {
        const body: unknown = await response.json();
        if (typeof body !== "object" || body === null) return undefined;
        const message = (body as { message?: unknown }).message;
        if (typeof message === "string") return message;
        if (Array.isArray(message))
            return message.filter((m) => typeof m === "string").join("; ");
    } catch {
        // Not JSON: say nothing about the body.
    }
    return undefined;
}
