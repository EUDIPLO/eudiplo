import { printable } from "../shared.js";

/**
 * What `eudiplo session` prints. Sessions carry claims, presented
 * credentials, bearer values (offer links, response codes, nonces) and
 * caller references that can name the subject, so the default output keeps
 * an allow-list of operational fields and names the rest as redacted.
 * `--raw` prints the API response as it is.
 */

export type Json = Record<string, unknown>;

/** Terminal statuses: the session no longer changes. */
export const TERMINAL_STATUSES = new Set([
    "completed",
    "failed",
    "expired",
    "cancelled",
]);

/** Fields of a session that are operational, not subject data or secrets. */
const SESSION_FIELDS = [
    "id",
    "status",
    "createdAt",
    "updatedAt",
    "expiresAt",
    "consumed",
    "consumedAt",
    "useDcApi",
    "dcApiProtocol",
    "requestId",
    "credentialConfigurationIds",
    "requestedConfigurationIds",
    "credentialConfigVersions",
    "completedPresentationConfigIds",
    "credentialLifetimes",
    "clientId",
    "createdBy",
    "authorizationServerId",
    "externalIssuer",
    "webhookEndpointId",
    "notifications",
    "txCodeFailedAttempts",
    "failureCode",
    "errorReason",
    "cancelReason",
    "outcome",
    "lastIssuanceError",
    "deletionProtection",
] as const;

/** Fields of a list entry; `reference` is the caller's and can name the subject. */
const SUMMARY_FIELDS = [
    "id",
    "status",
    "createdAt",
    "updatedAt",
    "expiresAt",
    "requestId",
    "failureCode",
    "deletionProtection",
] as const;

/** Log entry fields; `detail` is free-form and can hold anything. */
const LOG_FIELDS = [
    "id",
    "sessionId",
    "timestamp",
    "level",
    "stage",
    "message",
] as const;

export function sessionType(session: Json): "issuance" | "presentation" {
    return session.requestId == null ? "issuance" : "presentation";
}

/** The session with only operational fields, and the names of the others. */
export function redactSession(session: Json): Json {
    return pick(session, SESSION_FIELDS, true);
}

export function redactSummary(summary: Json): Json {
    return pick(summary, SUMMARY_FIELDS, false);
}

export function redactLogEntry(entry: Json): Json {
    return pick(entry, LOG_FIELDS, false);
}

function pick(
    source: Json,
    fields: readonly string[],
    listRest: boolean,
): Json {
    const view: Json = {};
    for (const field of fields) {
        if (source[field] !== undefined && source[field] !== null)
            view[field] = source[field];
    }
    if (!listRest) return view;
    const redacted = Object.keys(source)
        .filter(
            (key) =>
                !fields.includes(key) &&
                source[key] !== undefined &&
                source[key] !== null,
        )
        .sort((a, b) => a.localeCompare(b));
    if (redacted.length > 0) view.redacted = redacted;
    return view;
}

/** Fixed-width columns, the last one unpadded. */
export function table(header: string[], rows: string[][]): string {
    const widths = header.map((title, column) =>
        Math.max(title.length, ...rows.map((row) => row[column].length)),
    );
    return [header, ...rows]
        .map((row) =>
            row
                .map((cell, column) =>
                    column === row.length - 1
                        ? cell
                        : cell.padEnd(widths[column]),
                )
                .join("  ")
                .trimEnd(),
        )
        .join("\n");
}

export function text(value: unknown): string {
    if (value === undefined || value === null || value === "") return "-";
    if (Array.isArray(value))
        return value.length > 0 ? value.map(text).join(", ") : "-";
    return printable(value);
}

/**
 * JSON with C1 control characters escaped too; `JSON.stringify` escapes only
 * C0, and U+009B alone starts a terminal escape sequence.
 */
export function safeJson(value: unknown, indent?: number): string {
    return JSON.stringify(value, null, indent).replace(
        /[\u007f-\u009f]/g,
        (c) =>
            String.raw`\u` +
            (c.codePointAt(0) ?? 0).toString(16).padStart(4, "0"),
    );
}

/** Text lines of `session show`. */
export function sessionLines(session: Json): string[] {
    const lines: [string, unknown][] = [
        ["ID", session.id],
        ["Type", sessionType(session)],
        ["Status", session.status],
        ["Created", session.createdAt],
        ["Updated", session.updatedAt],
        ["Expires", session.expiresAt],
    ];
    if (session.consumedAt) lines.push(["Consumed", session.consumedAt]);
    lines.push(...typeLines(session));
    if (session.useDcApi) lines.push(["DC API", session.dcApiProtocol ?? true]);
    if (session.clientId) lines.push(["Client", session.clientId]);
    if (session.createdBy) lines.push(["Created by", session.createdBy]);
    if (session.failureCode) lines.push(["Failure code", session.failureCode]);
    if (session.errorReason) lines.push(["Error", session.errorReason]);
    if (session.cancelReason)
        lines.push(["Cancel reason", session.cancelReason]);
    const outcome = session.outcome as Json | null | undefined;
    if (outcome?.result) lines.push(["Outcome", outcomeText(outcome)]);
    const refused = session.lastIssuanceError as Json | null | undefined;
    if (refused) lines.push(["Refused request", refusedRequestText(refused)]);
    if (Array.isArray(session.deletionProtection))
        lines.push(["Deletion protection", session.deletionProtection]);
    const width = Math.max(...lines.map(([label]) => label.length)) + 1;
    const label = (name: string) => `${name}:`.padEnd(width);
    const out = lines.map(([name, value]) => `${label(name)} ${text(value)}`);
    if (Array.isArray(session.redacted))
        out.push(
            `${label("Redacted")} ${text(session.redacted)} (show with --raw)`,
        );
    return out;
}

/** The lines only an issuance or only a presentation session has. */
function typeLines(session: Json): [string, unknown][] {
    if (sessionType(session) === "presentation") {
        const lines: [string, unknown][] = [
            ["Presentation config", session.requestId],
        ];
        if (session.completedPresentationConfigIds)
            lines.push([
                "Completed configs",
                session.completedPresentationConfigIds,
            ]);
        return lines;
    }
    const lines: [string, unknown][] = [
        ["Credential configs", session.credentialConfigurationIds],
    ];
    // A wallet that starts without an offer names what it wants itself.
    if (session.requestedConfigurationIds)
        lines.push(["Requested configs", session.requestedConfigurationIds]);
    const notifications = session.notifications;
    if (Array.isArray(notifications) && notifications.length > 0)
        lines.push([
            "Wallet notifications",
            notifications.map(
                (n: Json) =>
                    `${text(n.credentialConfigurationId)}=${text(n.event)}`,
            ),
        ]);
    return lines;
}

/** The last refused credential request of an issuance session. */
function refusedRequestText(refused: Json): string {
    return `${text(refused.credentialConfigurationId)}: ${text(refused.message)} (${text(refused.error)}, ${text(refused.occurredAt)})`;
}

function outcomeText(outcome: Json): string {
    const parts = [text(outcome.result)];
    if (outcome.error) parts.push(text(outcome.error));
    if (Array.isArray(outcome.credentials)) {
        const verified = outcome.credentials.filter(
            (c: Json) => c.verified === true,
        ).length;
        parts.push(
            `${verified} of ${outcome.credentials.length} credential(s) verified`,
        );
    }
    return parts.join(", ");
}
