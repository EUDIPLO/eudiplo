import { setTimeout as sleep } from "node:timers/promises";
import { readStringFlag } from "../../options.js";
import { ApiError, createManagementApi, type ManagementApi } from "./api.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../types.js";
import { confirm } from "../shared.js";
import {
    type Json,
    redactLogEntry,
    redactSession,
    redactSummary,
    safeJson,
    sessionLines,
    sessionType,
    TERMINAL_STATUSES,
    table,
    text,
} from "./view.js";

const SESSION_STATUSES = [
    "active",
    "fetched",
    "completed",
    "expired",
    "failed",
    "cancelled",
];
/** The backend's largest page. */
const MAX_PAGE_SIZE = 100;
const DEFAULT_POLL_SECONDS = 3;
/** A status event is a few hundred bytes; more without an end is not one. */
const MAX_EVENT_LENGTH = 64 * 1024;
/** Exit code of a watch stopped with Ctrl+C, as for SIGINT. */
const INTERRUPTED = 130;
const CREDENTIAL_STATUS_NAMES: Record<number, string> = {
    0: "valid",
    1: "revoked",
    2: "suspended",
};

interface Output {
    json: boolean;
    raw: boolean;
}

function outputOf(parsed: ParsedArgs): Output {
    const raw = parsed.flags.raw === true;
    return { raw, json: raw || parsed.flags.json === true };
}

function writeJson(value: unknown, context: CommandContext): void {
    context.stdout.write(`${safeJson(value, 2)}\n`);
}

function sessionId(parsed: ParsedArgs): string {
    const id = parsed.positionals[0]?.trim();
    if (!id) throw new Error("A session ID is required.");
    return id;
}

function sessionUrl(api: ManagementApi, id: string, suffix = ""): URL {
    return api.url(`api/session/${encodeURIComponent(id)}${suffix}`);
}

async function getJson<T>(
    api: ManagementApi,
    url: URL,
    init?: RequestInit,
): Promise<T> {
    return (await (await api.request(url, init)).json()) as T;
}

/** GET /session/{id}, with a 404 that names the session. */
async function getSession(
    api: ManagementApi,
    id: string,
    signal?: AbortSignal,
): Promise<Json> {
    try {
        return await getJson<Json>(api, sessionUrl(api, id), { signal });
    } catch (error) {
        throw notFound(error, id);
    }
}

function notFound(error: unknown, id: string): unknown {
    if (error instanceof ApiError && error.status === 404)
        return new ApiError(
            `Session ${id} was not found in the token's tenant, or the token's roles do not cover it: its type, its configuration, or, with only sessions:read, a session a wallet can still use.`,
            404,
        );
    return error;
}

/**
 * `eudiplo session list`: one page of the tenant's sessions, newest change
 * first, or every page with `--all`.
 */
export async function runSessionList(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const api = createManagementApi(config, parsed, context);
    const output = outputOf(parsed);
    const all = parsed.flags.all === true;
    if (
        all &&
        (parsed.flags.page !== undefined ||
            parsed.flags["page-size"] !== undefined)
    )
        throw new Error(
            "--all fetches every page; leave out --page and --page-size.",
        );
    const pageSize = all
        ? MAX_PAGE_SIZE
        : positiveInteger(parsed, "page-size", MAX_PAGE_SIZE);
    const page = all ? 1 : positiveInteger(parsed, "page");
    const { items, result } = await fetchPages(api, listQuery(parsed), {
        all,
        page,
        pageSize,
    });
    if (output.json) {
        const shown = output.raw ? items : items.map(redactSummary);
        writeJson(
            all
                ? { items: shown, total: result.total }
                : { ...result, items: shown },
            context,
        );
        return 0;
    }
    printList(items, result, all, context);
    return 0;
}

/** The asked page, or every page with `all`. */
async function fetchPages(
    api: ManagementApi,
    query: [string, string][],
    paging: { all: boolean; page?: number; pageSize?: number },
): Promise<{ items: Json[]; result: SessionPage }> {
    const { all, pageSize } = paging;
    let page = paging.page;
    const items: Json[] = [];
    let result: SessionPage;
    do {
        const url = api.url("api/session");
        for (const [name, value] of query) url.searchParams.append(name, value);
        url.searchParams.set("page", String(page ?? 1));
        if (pageSize) url.searchParams.set("pageSize", String(pageSize));
        const requested = page ?? 1;
        result = await getJson<SessionPage>(api, url);
        items.push(...result.items);
        // A server that does not answer the page asked for would loop forever.
        if (all && result.page !== requested)
            throw new Error(
                `The instance answered page ${text(result.page)} for page ${requested}; stopped listing.`,
            );
        page = result.page + 1;
    } while (all && result.page < result.totalPages);
    return { items, result };
}

function printList(
    items: Json[],
    result: SessionPage,
    all: boolean,
    context: CommandContext,
): void {
    if (items.length === 0) {
        context.stdout.write("No sessions match.\n");
        return;
    }
    context.stdout.write(
        `${table(
            ["ID", "TYPE", "STATUS", "CREATED", "UPDATED", "FAILURE"],
            items.map((item) => [
                text(item.id),
                sessionType(item),
                text(item.status),
                text(item.createdAt),
                text(item.updatedAt),
                text(item.failureCode),
            ]),
        )}\n`,
    );
    if (all) {
        context.stdout.write(`${result.total} session(s)\n`);
    } else {
        const next =
            result.page < result.totalPages
                ? `; next: --page ${result.page + 1}`
                : "";
        context.stdout.write(
            `Page ${result.page} of ${Math.max(result.totalPages, 1)}, ${result.total} session(s)${next}\n`,
        );
    }
}

interface SessionPage {
    items: Json[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
}

/** Query parameters of the list filters, validated before the request. */
function listQuery(parsed: ParsedArgs): [string, string][] {
    const query: [string, string][] = [];
    const type = readStringFlag(parsed.flags, "type");
    if (type) {
        if (type !== "issuance" && type !== "presentation")
            throw new Error("--type must be issuance or presentation.");
        query.push(["type", type]);
    }
    const statuses = readStringFlag(parsed.flags, "status");
    for (const status of statuses?.split(",") ?? []) {
        const value = status.trim();
        if (!SESSION_STATUSES.includes(value))
            throw new Error(
                `--status must be one or more of ${SESSION_STATUSES.join(", ")}, separated by commas.`,
            );
        query.push(["status", value]);
    }
    for (const [flag, name] of [
        ["search", "q"],
        ["credential-config", "credentialConfigurationId"],
        ["presentation-config", "requestId"],
        ["failure-code", "failureCode"],
        ["created-from", "createdFrom"],
        ["created-to", "createdTo"],
    ] as const) {
        const value = readStringFlag(parsed.flags, flag);
        if (value) query.push([name, value]);
    }
    return query;
}

function positiveInteger(
    parsed: ParsedArgs,
    flag: string,
    max = Number.MAX_SAFE_INTEGER,
): number | undefined {
    const value = readStringFlag(parsed.flags, flag);
    if (value === undefined) return undefined;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > max)
        throw new Error(
            max < Number.MAX_SAFE_INTEGER
                ? `--${flag} must be a whole number from 1 to ${max}.`
                : `--${flag} must be a whole number from 1.`,
        );
    return number;
}

/** `eudiplo session show <id>`. */
export async function runSessionShow(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const api = createManagementApi(config, parsed, context);
    const output = outputOf(parsed);
    const session = await getSession(api, sessionId(parsed));
    if (output.raw) writeJson(session, context);
    else if (output.json) writeJson(redactSession(session), context);
    else
        context.stdout.write(
            `${sessionLines(redactSession(session)).join("\n")}\n`,
        );
    return 0;
}

/** `eudiplo session logs <id>`: the session's log entries, oldest first. */
export async function runSessionLogs(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const api = createManagementApi(config, parsed, context);
    const output = outputOf(parsed);
    const id = sessionId(parsed);
    let entries: Json[];
    try {
        entries = await getJson<Json[]>(api, sessionUrl(api, id, "/logs"));
    } catch (error) {
        throw notFound(error, id);
    }
    if (output.json) {
        writeJson(output.raw ? entries : entries.map(redactLogEntry), context);
        return 0;
    }
    if (entries.length === 0) {
        context.stdout.write(`Session ${id} has no log entries.\n`);
        return 0;
    }
    context.stdout.write(
        `${table(
            ["TIME", "LEVEL", "STAGE", "MESSAGE"],
            entries.map((entry) => [
                text(entry.timestamp),
                text(entry.level),
                text(entry.stage),
                text(entry.message),
            ]),
        )}\n`,
    );
    const withDetail = entries.filter(
        (entry) => entry.detail && Object.keys(entry.detail as Json).length > 0,
    ).length;
    if (withDetail > 0)
        context.stdout.write(
            `${withDetail} entr${withDetail === 1 ? "y has" : "ies have"} detail, redacted; show it with --raw.\n`,
        );
    return 0;
}

interface StatusEvent {
    id: string;
    status: string;
    updatedAt?: string;
}

/**
 * `eudiplo session watch <id>`: print each status change until the session
 * reaches a final status. Reads the server-sent event stream, and polls
 * `GET /session/{id}` when the stream is not available or ends early.
 * Exit code 0 for completed, 1 for failed, expired or cancelled, 130 when
 * stopped.
 */
export async function runSessionWatch(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
    signal: AbortSignal = new AbortController().signal,
): Promise<number> {
    const api = createManagementApi(config, parsed, context);
    const output = outputOf(parsed);
    const id = sessionId(parsed);
    const interval = pollInterval(parsed);
    let last: string | undefined;
    const print = (event: StatusEvent) => {
        if (event.status === last) return;
        last = event.status;
        if (output.json)
            context.stdout.write(
                `${safeJson({ id: event.id, status: event.status, updatedAt: event.updatedAt })}\n`,
            );
        else
            context.stdout.write(
                `${text(event.updatedAt)}  ${text(event.status)}\n`,
            );
    };
    try {
        if (parsed.flags.poll !== true) {
            const reason = await streamEvents(api, id, print, signal);
            if (reason)
                context.stderr.write(
                    `${reason}; polling the session every ${interval / 1000}s instead.\n`,
                );
        }
        while (!last || !TERMINAL_STATUSES.has(last)) {
            const session = await getSession(api, id, signal);
            print({
                id,
                status: String(session.status),
                updatedAt: session.updatedAt as string | undefined,
            });
            if (TERMINAL_STATUSES.has(String(session.status))) break;
            await sleep(interval, undefined, { signal });
        }
    } catch (error) {
        if (signal.aborted) return INTERRUPTED;
        throw error;
    }
    return last === "completed" ? 0 : 1;
}

function pollInterval(parsed: ParsedArgs): number {
    const value = readStringFlag(parsed.flags, "interval");
    if (value === undefined) return DEFAULT_POLL_SECONDS * 1000;
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600)
        throw new Error("--interval must be a number of seconds up to 3600.");
    return seconds * 1000;
}

/**
 * Reads `GET /session/{id}/events` until it ends. Returns why polling has to
 * take over, or nothing once a final status arrived. A missing session and
 * a rejected token are errors, not a reason to poll.
 */
async function streamEvents(
    api: ManagementApi,
    id: string,
    print: (event: StatusEvent) => void,
    signal: AbortSignal,
): Promise<string | undefined> {
    let response: Response;
    try {
        response = await api.request(sessionUrl(api, id, "/events"), {
            headers: { accept: "text/event-stream" },
            signal,
        });
    } catch (error) {
        if (signal.aborted) throw error;
        // A backend without the stream answers 404 for the path: the GET
        // that polling starts with tells a missing session apart.
        if (
            error instanceof ApiError &&
            (error.status === 401 || error.status === 403)
        )
            throw error;
        return `The event stream is not available (${(error as Error).message})`;
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || !response.body) {
        await response.body?.cancel();
        return "The instance did not answer with an event stream";
    }
    try {
        return await readEvents(response.body, print);
    } catch (error) {
        if (signal.aborted) throw error;
        return `The event stream broke off (${(error as Error).message})`;
    }
}

/** Prints the stream's status events; says why polling has to take over. */
async function readEvents(
    body: ReadableStream<Uint8Array>,
    print: (event: StatusEvent) => void,
): Promise<string | undefined> {
    let terminal = false;
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of body) {
        buffer += decoder.decode(chunk, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? "";
        // Leaving the loop cancels the stream.
        if (buffer.length > MAX_EVENT_LENGTH)
            return "The event stream sent an event that is too long";
        for (const event of blocks.map(parseEvent)) {
            if (!event) continue;
            print(event);
            terminal ||= TERMINAL_STATUSES.has(event.status);
        }
    }
    return terminal
        ? undefined
        : "The event stream ended before a final status";
}

/** The status event of one server-sent event, if it carries one. */
function parseEvent(block: string): StatusEvent | undefined {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
    if (!data) return undefined;
    try {
        const event = JSON.parse(data) as Partial<StatusEvent>;
        return typeof event.status === "string"
            ? (event as StatusEvent)
            : undefined;
    } catch {
        // Not a status event of this backend (a comment, keep-alive or
        // foreign event): skip it, the stream goes on.
        return undefined;
    }
}

function declined(context: CommandContext): number {
    context.stdout.write("Nothing was changed.\n");
    return 0;
}

/**
 * `eudiplo session cancel <id>`: withdraw an offer or presentation request a
 * wallet has not used yet. The session is kept with status `cancelled`.
 */
export async function runSessionCancel(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const api = createManagementApi(config, parsed, context);
    const output = outputOf(parsed);
    const id = sessionId(parsed);
    const before = await getSession(api, id);
    if (TERMINAL_STATUSES.has(String(before.status)))
        throw new Error(
            `Session ${id} is already ${text(before.status)}; only an active or fetched session can be cancelled.`,
        );
    if (before.consumed === true)
        throw new Error(
            `A wallet already used session ${id}, so it can no longer be cancelled; to revoke credentials issued in it, use eudiplo session revoke.`,
        );
    if (
        !(await confirm(
            `Cancel ${sessionType(before)} session ${id} (status ${text(before.status)})? A wallet can no longer use it.`,
            "session cancel",
            parsed,
            context,
        ))
    )
        return declined(context);
    const reason = readStringFlag(parsed.flags, "reason");
    await api.request(sessionUrl(api, id, "/cancel"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(reason ? { reason } : {}),
    });
    const after = await getSession(api, id);
    if (output.json)
        writeJson(output.raw ? after : redactSession(after), context);
    else context.stdout.write(`Session ${id} is now ${text(after.status)}.\n`);
    return 0;
}

/**
 * `eudiplo session revoke <id>`: revoke the credentials issued in the
 * session through their status lists, then print their status.
 */
export async function runSessionRevoke(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const api = createManagementApi(config, parsed, context);
    const output = outputOf(parsed);
    const id = sessionId(parsed);
    const configId = readStringFlag(parsed.flags, "credential-config");
    const statusUrl = sessionUrl(api, id, "/credential-status");
    const readStatus = async () => {
        try {
            const entries = await getJson<Json[]>(api, statusUrl);
            return entries.filter(
                (entry) =>
                    !configId || entry.credentialConfigurationId === configId,
            );
        } catch (error) {
            throw notFound(error, id);
        }
    };

    const scope = configId ? ` of ${configId}` : "";
    const before = await readStatus();
    if (before.length === 0)
        throw new Error(
            `Session ${id} has no issued credential with a status entry${scope}; there is nothing to revoke.`,
        );
    const open = before.filter((entry) => entry.status !== 1).length;
    if (open === 0) {
        context.stderr.write(
            `All ${before.length} credential(s) are already revoked.\n`,
        );
    } else if (
        !(await confirm(
            `Revoke ${open} credential(s) issued in session ${id}${scope}? Revocation is final.`,
            "session revoke",
            parsed,
            context,
        ))
    ) {
        return declined(context);
    }
    if (open > 0) await sendRevoke(api, id, configId, parsed);

    const after = await readStatus();
    printStatus(id, after, output, context);
    return after.every((entry) => entry.status === 1) ? 0 : 1;
}

async function sendRevoke(
    api: ManagementApi,
    id: string,
    configId: string | undefined,
    parsed: ParsedArgs,
): Promise<void> {
    const body: Json = { sessionId: id, status: 1 };
    if (configId) body.credentialConfigurationId = configId;
    for (const name of ["reason", "comment"]) {
        const value = readStringFlag(parsed.flags, name);
        if (value) body[name] = value;
    }
    await api.request(api.url("api/session/revoke"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
}

function printStatus(
    id: string,
    after: Json[],
    output: Output,
    context: CommandContext,
): void {
    if (output.json) {
        writeJson(
            {
                sessionId: id,
                credentials: output.raw ? after : after.map(statusSummary),
            },
            context,
        );
    } else {
        context.stdout.write(
            `${table(
                [
                    "CREDENTIAL CONFIG",
                    "STATUS LIST",
                    "INDEX",
                    "STATUS",
                    "CHANGED",
                ],
                after.map((entry) => [
                    text(entry.credentialConfigurationId),
                    text(entry.statusListId),
                    text(entry.index),
                    statusName(entry.status),
                    text(entry.statusUpdatedAt),
                ]),
            )}\n`,
        );
    }
}

/** A credential status entry without the comment and requester. */
function statusSummary(entry: Json): Json {
    const { comment: _comment, changedBy: _changedBy, ...rest } = entry;
    return rest;
}

function statusName(status: unknown): string {
    return typeof status === "number"
        ? (CREDENTIAL_STATUS_NAMES[status] ?? String(status))
        : text(status);
}

/**
 * `eudiplo session delete <id>`: delete the session and its log entries.
 * Credentials issued in it keep their status; revoking is a separate step.
 */
export async function runSessionDelete(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const api = createManagementApi(config, parsed, context);
    const output = outputOf(parsed);
    const id = sessionId(parsed);
    // The DELETE answers 204 for a session it cannot see; read it first.
    const session = await getSession(api, id);
    const protection = session.deletionProtection;
    if (Array.isArray(protection) && protection.length > 0)
        throw new Error(
            `Session ${id} cannot be deleted: ${text(protection)}.`,
        );
    if (
        !(await confirm(
            `Delete ${sessionType(session)} session ${id} (status ${text(session.status)}) and its log entries? This cannot be undone. Credentials issued in it are not revoked.`,
            "session delete",
            parsed,
            context,
        ))
    )
        return declined(context);
    await api.request(sessionUrl(api, id), { method: "DELETE" });
    if (output.json) writeJson({ id, deleted: true }, context);
    else context.stdout.write(`Deleted session ${id}.\n`);
    return 0;
}
