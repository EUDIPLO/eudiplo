import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
    type RegisterEvent,
    verifyEventExport,
} from "@eudiplo/config-format/event-register.js";
import { readStringFlag } from "../../options.js";
import { requestInstance } from "../../services/instance-request.js";
import { resolveInstance } from "../../services/instance-selection.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../types.js";

/** Exported entries per request and field, the backend's limit. */
const EXPORTED_PER_REQUEST = 20_000;

interface ExportedStatusChange {
    statusListId: string;
    index: number;
    status: number;
    sequence: number;
    timestamp: string;
    reason?: string;
}

interface ExportedIssuedEntry {
    uri: string;
    index: number;
    timestamp: string;
}

interface ReconcileResponse {
    dryRun: boolean;
    registerBehind: { reason: string; message: string }[];
    lists: {
        statusListId: string;
        reapplied: { index: number; status: number; source: string }[];
        kept: { index: number; listStatus: number; registerStatus: number }[];
        reserved: number;
        outOfRange: number[];
        published: boolean;
    }[];
    missingLists: string[];
    reapplied: number;
}

/**
 * `eudiplo status-lists reconcile`: compare the tenant's status lists with
 * the event register and re-apply revocations and suspensions they lack.
 * With `--register-export`, the export taken before a restore is checked
 * offline and its head sent along, so a register restored as well is
 * reported; `--apply-export` also sends the export's status changes.
 */
export async function runStatusListsReconcile(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const [, instance] = resolveInstance(config, parsed);
    const token =
        readStringFlag(parsed.flags, "token") ?? context.env.EUDIPLO_TOKEN;
    if (!token)
        throw new Error(
            "An access token is required via --token or EUDIPLO_TOKEN.",
        );
    const applyExport = parsed.flags["apply-export"] === true;
    const exportFile = readStringFlag(parsed.flags, "register-export");
    if (applyExport && !exportFile)
        throw new Error("--apply-export requires --register-export.");

    const input = exportFile
        ? await readExportInput(exportFile, applyExport, context)
        : { head: {}, changes: [], issued: [] };
    const base = { dryRun: parsed.flags["dry-run"] === true, ...input.head };
    const url = new URL(
        "api/status-lists/reconcile",
        `${instance.url.replace(/\/$/, "")}/`,
    );
    let behind = false;
    for (const body of requestBodies(base, input.changes, input.issued)) {
        const report = await postReconcile(url, token, body, context);
        behind ||= report.registerBehind.length > 0;
        print(report, context);
    }
    // The export's changes were the remedy; without them, the register stays short.
    return behind && !applyExport ? 1 : 0;
}

/**
 * Check an export offline and take its head and, with `--apply-export`,
 * its tenant, status changes and issued entries.
 */
async function readExportInput(
    exportFile: string,
    applyExport: boolean,
    context: CommandContext,
): Promise<{
    head: Record<string, unknown>;
    changes: ExportedStatusChange[];
    issued: ExportedIssuedEntry[];
}> {
    const text = await readFile(resolvePath(exportFile, context), "utf8");
    const lines = text.split("\n");
    const result = await verifyEventExport(lines);
    if (!result.valid || !result.manifest)
        throw new Error(
            `${exportFile} is not a valid event register export; check it with eudiplo events verify.`,
        );
    const { manifest } = result;
    const head: Record<string, unknown> = {};
    if (manifest.lastSequence !== null && manifest.headHash !== null)
        head.expectedHead = {
            sequence: manifest.lastSequence,
            hash: manifest.headHash,
        };
    if (!applyExport) return { head, changes: [], issued: [] };
    head.exportTenantId = manifest.tenantId;
    return { head, ...readExport(lines) };
}

/** One request per part of the export, or one without export entries. */
function requestBodies(
    base: Record<string, unknown>,
    changes: readonly ExportedStatusChange[],
    issued: readonly ExportedIssuedEntry[],
): Record<string, unknown>[] {
    const bodies: Record<string, unknown>[] = [
        ...chunk(changes, EXPORTED_PER_REQUEST).map((part) => ({
            ...base,
            exportedChanges: part,
        })),
        ...chunk(issued, EXPORTED_PER_REQUEST).map((part) => ({
            ...base,
            exportedIssued: part,
        })),
    ];
    return bodies.length > 0 ? bodies : [base];
}

async function postReconcile(
    url: URL,
    token: string,
    body: Record<string, unknown>,
    context: CommandContext,
): Promise<ReconcileResponse> {
    const response = await requestInstance(context, url, {
        method: "POST",
        headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
        },
        body: JSON.stringify(body),
    });
    if (!response.ok)
        throw new Error(
            `EUDIPLO API returned ${response.status}: ${await response.text()}`,
        );
    return (await response.json()) as ReconcileResponse;
}

/**
 * The latest `credential.status_changed` event per entry of the export, and
 * the status list entries of its `credential.prepared` events.
 */
function readExport(lines: readonly string[]): {
    changes: ExportedStatusChange[];
    issued: ExportedIssuedEntry[];
} {
    const latest = new Map<string, ExportedStatusChange>();
    const issued = new Map<string, ExportedIssuedEntry>();
    for (const line of lines.slice(1)) {
        if (!line.trim()) continue;
        const event = JSON.parse(line) as RegisterEvent;
        if (event.outcome !== "success") continue;
        const entry = issuedEntryOf(event);
        if (entry) issued.set(`${entry.uri}\u0000${entry.index}`, entry);
        const change = statusChangeOf(event);
        // The export is in sequence order: a later event replaces an earlier one.
        if (change)
            latest.set(`${change.statusListId}\u0000${change.index}`, change);
    }
    return { changes: [...latest.values()], issued: [...issued.values()] };
}

/** The status list entry of a `credential.prepared` event. */
function issuedEntryOf(event: RegisterEvent): ExportedIssuedEntry | undefined {
    if (event.type !== "credential.prepared") return undefined;
    const entry = event.details?.statusList as
        | { uri?: unknown; index?: unknown }
        | undefined;
    if (typeof entry?.uri !== "string" || typeof entry.index !== "number")
        return undefined;
    return { uri: entry.uri, index: entry.index, timestamp: event.timestamp };
}

/** The change of a `credential.status_changed` event. */
function statusChangeOf(
    event: RegisterEvent,
): ExportedStatusChange | undefined {
    if (event.type !== "credential.status_changed") return undefined;
    const { statusListId, index, status, reason } = event.details ?? {};
    if (
        typeof statusListId !== "string" ||
        typeof index !== "number" ||
        typeof status !== "number"
    )
        return undefined;
    return {
        statusListId,
        index,
        status,
        sequence: event.sequence,
        timestamp: event.timestamp,
        ...(typeof reason === "string" && { reason }),
    };
}

function print(report: ReconcileResponse, context: CommandContext): void {
    for (const finding of report.registerBehind)
        context.stderr.write(
            `Register behind (${finding.reason}): ${finding.message}\n`,
        );
    for (const list of report.lists) {
        for (const line of listLines(list, report.dryRun))
            context.stdout.write(`${list.statusListId}: ${line}\n`);
    }
    if (report.missingLists.length > 0)
        context.stdout.write(
            `The register names status lists that are not stored: ${report.missingLists.join(", ")}\n`,
        );
    const verb = report.dryRun ? "Would re-apply" : "Re-applied";
    context.stdout.write(
        `${verb} ${report.reapplied} status change(s) in total\n`,
    );
}

/** What reconciling did, or would do, to one list, one line per kind. */
function listLines(
    list: ReconcileResponse["lists"][number],
    dryRun: boolean,
): string[] {
    const lines: string[] = [];
    if (list.reapplied.length > 0) {
        const verb = dryRun ? "Would re-apply" : "Re-applied";
        const entries = list.reapplied.map(reappliedLabel).join(", ");
        const published = list.published ? ", published" : "";
        lines.push(
            `${verb} ${list.reapplied.length} status change(s) at index ${entries}${published}`,
        );
    }
    if (list.reserved > 0) {
        const verb = dryRun ? "Would reserve" : "Reserved";
        lines.push(`${verb} ${list.reserved} index(es) of issued credentials`);
    }
    if (list.kept.length > 0) {
        const entries = list.kept
            .map(
                (e) =>
                    `${e.index} list=${e.listStatus} register=${e.registerStatus}`,
            )
            .join(", ");
        lines.push(`Not re-applied (not toward a final state): ${entries}`);
    }
    if (list.outOfRange.length > 0)
        lines.push(
            `The register names indexes the list does not have: ${list.outOfRange.join(", ")}`,
        );
    return lines;
}

function reappliedLabel(entry: {
    index: number;
    status: number;
    source: string;
}): string {
    const source = entry.source === "export" ? " (export)" : "";
    return `${entry.index}=${entry.status}${source}`;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
    const parts: T[][] = [];
    for (let start = 0; start < items.length; start += size)
        parts.push(items.slice(start, start + size));
    return parts;
}

function resolvePath(value: string, context: CommandContext): string {
    return isAbsolute(value) ? value : join(context.cwd, value);
}
