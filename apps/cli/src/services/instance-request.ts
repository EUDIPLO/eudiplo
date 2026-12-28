import type { CommandContext } from "../types.js";
import { describeRequestError } from "./url.js";

/**
 * Sends a request to an instance. A failed request keeps its message, but
 * without the user info of the instance URL, which Node's fetch repeats.
 *
 * Takes a parsed URL, not a string: fetch names the URL as it was passed, and
 * only the parsed form is sure to match what is masked.
 */
export async function requestInstance(
    context: CommandContext,
    url: URL,
    init: RequestInit,
): Promise<Response> {
    try {
        return await context.fetch(url, init);
    } catch (error) {
        // No `cause`: the original error still holds the credentials.
        throw new Error(describeRequestError(error, url));
    }
}
