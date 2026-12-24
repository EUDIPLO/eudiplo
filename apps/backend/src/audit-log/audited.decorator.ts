import { SetMetadata } from "@nestjs/common";
import type { AuditActionType } from "./audit-action-types.js";

export const AUDITED_KEY = "audited";

/**
 * What an `@Audited` handler returns when the request changed nothing, such
 * as deleting an object the tenant does not have: no entry is recorded, and
 * the caller gets an empty answer as for `undefined`.
 */
// Symbol.for: one value even when the module is loaded twice.
export const NOT_CHANGED: unique symbol = Symbol.for(
    "eudiplo.audit.not-changed",
);

/** What the handler received and answered, to name the object of an entry. */
interface AuditedCall {
    params: Record<string, string | undefined>;
    query: Record<string, unknown>;
    body: unknown;
    result: unknown;
}

/** Reads the object ID from a field of the handler's answer, such as `id`. */
export const resultField =
    (field: string) =>
    ({ result }: AuditedCall): string | undefined => {
        const value = (result as Record<string, unknown> | undefined)?.[field];
        return typeof value === "string" ? value : undefined;
    };

export interface AuditedOptions {
    /**
     * `read`: a read of a session, its evidence, the event register or the
     * audit log, recorded with `AUDIT_LOG_READS` whatever its outcome.
     * `change` (default): recorded when the handler succeeds.
     */
    kind?: "read" | "change";
    /**
     * The ID of the object; by default the `id` path parameter. For a read,
     * the session it was about, recorded as `after.sessionId`.
     */
    objectId?: (call: AuditedCall) => string | undefined;
    /** More of the object's identity, recorded in `after` next to `id`. */
    details?: (call: AuditedCall) => Record<string, unknown>;
    /**
     * Record the top-level field names of the body as changed fields. Only
     * the names: values such as private keys or secrets are never recorded.
     */
    bodyFields?: boolean;
    /** Fixed changed fields, for a handler that always changes the same ones. */
    fields?: string[];
}

export interface AuditedSpec extends AuditedOptions {
    actionType: AuditActionType;
}

/**
 * Records the handler's call in the caller's tenant audit log, with the actor
 * of the access token (see `AuditInterceptor`).
 */
export const Audited = (
    actionType: AuditActionType,
    options: AuditedOptions = {},
) => SetMetadata(AUDITED_KEY, { actionType, ...options } as AuditedSpec);
