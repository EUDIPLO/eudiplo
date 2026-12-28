import {
    BadGatewayException,
    ConflictException,
    type Logger,
} from "@nestjs/common";
import { ConflictError } from "../shared/domain/conflict-error.js";

/** The user and client attribute, and token claim, that names the tenant. */
export const TENANT_ATTRIBUTE = "tenant_id";

/**
 * The user attribute that marks an account EUDIPLO created, with the value
 * `true`. Only such an account is deleted, or gets a new password: `tenant_id`
 * alone says that a person may use the tenant, not that nothing else uses the
 * account.
 */
export const CREATED_BY_EUDIPLO_ATTRIBUTE = "eudiplo_created";

const PAGE_SIZE = 100;
const REMOVE_BATCH = 10;
const MAX_PASSES = 3;

/**
 * Every item of a Keycloak list: pages until an empty one, as Keycloak may
 * return a page with fewer items than asked for before the last.
 */
export async function allKeycloakPages<T>(
    page: (query: { first: number; max: number }) => Promise<T[]>,
): Promise<T[]> {
    const items: T[] = [];
    for (let first = 0; ; first += PAGE_SIZE) {
        const next = await page({ first, max: PAGE_SIZE });
        if (next.length === 0) return items;
        items.push(...next);
    }
}

/**
 * Removes what `list` finds until it finds nothing, so that an account
 * created or shifted to another page meanwhile is found too. An account
 * someone else removed first counts as removed. Returns how many were
 * removed; fails when some are still there after a few passes.
 * @param onProgress Called after each batch; stops the removal by throwing
 */
export async function removeAllListed<T>(
    list: () => Promise<T[]>,
    remove: (item: T) => Promise<unknown>,
    onProgress?: () => Promise<void>,
): Promise<number> {
    let removed = 0;
    for (let pass = 0; pass < MAX_PASSES; pass++) {
        const found = await list();
        if (found.length === 0) return removed;
        for (let start = 0; start < found.length; start += REMOVE_BATCH) {
            const batch = found.slice(start, start + REMOVE_BATCH);
            // Lets the whole batch end before it fails: the caller must not go
            // on while accounts are still being removed.
            const results = await Promise.allSettled(
                batch.map((item) => ignoreNotFound(remove(item))),
            );
            const failure = results.find(
                (result) => result.status === "rejected",
            );
            if (failure) throw failure.reason;
            removed += batch.length;
            await onProgress?.();
        }
    }
    if ((await list()).length === 0) return removed;
    throw new Error("Keycloak still lists accounts of the tenant");
}

/** Accepts that someone else removed the account of a request first. */
export async function ignoreNotFound(request: Promise<unknown>): Promise<void> {
    try {
        await request;
    } catch (error) {
        const status = (error as { response?: { status?: number } } | null)
            ?.response?.status;
        if (status !== 404) throw error;
    }
}

/**
 * Runs requests to Keycloak that a change of a tenant depends on. A failure
 * is logged with its cause and answered with 502 and `message`, which must
 * say what did not happen. A `ConflictError` is not Keycloak's failure and
 * passes; a `ConflictException` says what someone must change in Keycloak, so
 * its text is added to the answer.
 */
export async function orBadGateway<T>(
    logger: Logger,
    message: string,
    run: () => Promise<T>,
): Promise<T> {
    try {
        return await run();
    } catch (error) {
        if (error instanceof ConflictError) throw error;
        logger.error(message, error instanceof Error ? error.stack : error);
        const answer =
            error instanceof ConflictException
                ? `${message} ${error.message}`
                : message;
        throw new BadGatewayException(answer, { cause: error });
    }
}
