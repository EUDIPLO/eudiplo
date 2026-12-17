import type { RegisterEvent } from "@eudiplo/config-format/event-register.js";
import {
    Inject,
    Injectable,
    Logger,
    type OnApplicationBootstrap,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import {
    type AuditLogActor,
    AuditLogService,
} from "../../audit-log/audit-log.service.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../event-register/ports/event-recorder.js";
import { freeStatusIndexes } from "./domain/free-status-indexes.js";
import {
    type KeptDifference,
    planChangesList,
    planListReconcile,
    type ReconcileSource,
    type RegisterEntryStatus,
} from "./domain/status-reconcile.js";
import {
    EVENT_REGISTER_READER,
    type EventRegisterReader,
} from "./ports/event-register-reader.js";
import { StatusListService } from "./status-list.service.js";
import {
    STATUS_LIST_SETTINGS,
    type StatusListSettings,
} from "./status-list-settings.js";

/** Events read per query. */
const BATCH_SIZE = 500;
/** Re-applied entries per `status_list.reconciled` event and audit entry. */
const RECORD_CHUNK = 1000;
/**
 * Events up to this long before a list's creation time still belong to it:
 * stored times may be cut to the second.
 */
const CREATED_AT_TOLERANCE_MS = 1000;
/** The event types reconciling reads. */
const STATUS_CHANGED = "credential.status_changed";
const PREPARED = "credential.prepared";
const RECONCILED = "status_list.reconciled";
const PUBLISHED = "status_list.published";
/** The tenant and list ID in a status list URI. */
const STATUS_LIST_URI =
    /\/issuers\/([^/]+)\/status-management\/status-list\/([^/?#]+)$/;

/** A sign that the register lacks status changes the lists had. */
export interface RegisterBehindFinding {
    reason:
        | "expected_head_missing"
        | "expected_head_mismatch"
        | "status_changes_not_in_register"
        | "published_token_not_in_register";
    message: string;
}

/** What reconciling did, or would do, to one status list. */
export interface ListReconcileReport {
    statusListId: string;
    uri: string;
    reapplied: {
        index: number;
        previousStatus: number;
        status: number;
        /** Sequence of the register event the status comes from. */
        sequence: number;
        source: ReconcileSource;
    }[];
    kept: KeptDifference[];
    /** Indexes taken off the list's free ones. */
    reserved: number;
    /** Indexes the register names that the list does not have. */
    outOfRange: number[];
    published: boolean;
}

/** The result of reconciling a tenant's status lists with its register. */
export interface ReconcileReport {
    tenantId: string;
    dryRun: boolean;
    registerBehind: RegisterBehindFinding[];
    lists: ListReconcileReport[];
    /** Lists the register names that are not stored. */
    missingLists: string[];
    reapplied: number;
}

export interface ReconcileOptions {
    dryRun?: boolean;
    /**
     * The head of an export of the register taken before the restore. The
     * register must still hold that event, else it was restored as well.
     */
    expectedHead?: { sequence: number; hash: string };
    /**
     * Status changes from an export taken before the restore, for a register
     * that was restored as well. Merged with the stored register's events by
     * time; the later event of an entry wins.
     */
    exportedChanges?: readonly ExportedStatusChange[];
    /**
     * Status list entries of credentials issued according to that export
     * (`credential.prepared`), reserved like the register's own.
     */
    exportedIssued?: readonly ExportedIssuedEntry[];
    actor: AuditLogActor;
    requestId?: string;
}

/** The status list entry of a `credential.prepared` event of an export. */
interface ExportedIssuedEntry {
    uri: string;
    index: number;
    /** ISO 8601, as in the event. */
    timestamp: string;
}

/** A `credential.status_changed` event from an export of the register. */
interface ExportedStatusChange {
    statusListId: string;
    index: number;
    status: number;
    sequence: number;
    /** ISO 8601, as in the event. */
    timestamp: string;
    reason?: string;
}

type ViewEntry = RegisterEntryStatus & { reason?: string; timestamp: string };

/** The register's view of a tenant's status lists. */
interface RegisterView {
    latest: Map<string, Map<number, ViewEntry>>;
    /** Per list, the issued indexes with the time they were recorded. */
    issued: Map<string, Map<number, string>>;
    lastStatusChangeAt?: string;
    /** Time of the register's first event; nothing was recorded before. */
    firstEventAt?: string;
    /** Per list, the `iat` of the newest recorded token publication. */
    publishedIat: Map<string, number>;
}

const SYSTEM: AuditLogActor = { type: "system" };

/**
 * Reconciles the status lists with the event register (ADM-4). A database
 * restore brings the status lists back to the time of the backup, so a
 * credential revoked after it would be valid again. The register is not
 * part of that restore when it is backed up separately: its latest
 * `credential.status_changed` event per entry is re-applied when it moves
 * the entry toward a final state, and the indexes of credentials issued
 * after the backup (`credential.prepared`) are taken off the free indexes so
 * they are not handed out twice.
 */
@Injectable()
export class StatusListReconcileService implements OnApplicationBootstrap {
    private readonly logger = new Logger(StatusListReconcileService.name);

    constructor(
        private readonly statusLists: StatusListService,
        @Inject(EVENT_REGISTER_READER)
        private readonly register: EventRegisterReader,
        @Inject(EVENT_RECORDER)
        private readonly events: EventRecorder,
        private readonly auditLog: AuditLogService,
        @InjectRepository(TenantEntity)
        private readonly tenants: Repository<TenantEntity>,
        @Inject(STATUS_LIST_SETTINGS)
        private readonly settings: StatusListSettings,
    ) {}

    /**
     * Reconcile every tenant before the instance serves requests, unless
     * `STATUS_LIST_RECONCILE_ON_STARTUP` is false. A failure is logged and
     * does not stop the start: the lists stay as restored, and
     * `eudiplo status-lists reconcile` repeats the step.
     */
    async onApplicationBootstrap(): Promise<void> {
        if (!this.settings.reconcileOnStartup) return;
        let tenants: { id: string }[];
        try {
            tenants = await this.tenants.find({ select: { id: true } });
        } catch (error) {
            this.logger.error(
                `Could not reconcile the status lists with the event register: ${error instanceof Error ? error.message : String(error)}`,
            );
            return;
        }
        for (const { id } of tenants) {
            try {
                const report = await this.reconcile(id, { actor: SYSTEM });
                this.logReport(report);
            } catch (error) {
                this.logger.error(
                    `[${id}] Could not reconcile the status lists with the event register: ${error instanceof Error ? error.message : String(error)}`,
                );
            }
        }
    }

    /** Reconcile one tenant's status lists with its event register. */
    async reconcile(
        tenantId: string,
        options: ReconcileOptions,
    ): Promise<ReconcileReport> {
        const view = await this.readRegister(tenantId);
        const registerBehind = await this.checkRegister(
            tenantId,
            view,
            options.expectedHead,
        );
        const reasons = new Set(this.settings.statusChangeReasons);
        for (const change of options.exportedChanges ?? [])
            mergeExported(view, change, reasons);
        for (const issued of options.exportedIssued ?? [])
            addIssued(
                view,
                tenantId,
                issued.uri,
                issued.index,
                new Date(issued.timestamp).toISOString(),
            );
        const lists = await this.statusLists.getLists(tenantId);
        const unrecorded = tokensNotInRegister(lists, view);
        if (unrecorded.length > 0)
            registerBehind.push({
                reason: "published_token_not_in_register",
                message: `Status list ${unrecorded.join(", ")} serves a token issued after the newest publication the event register records for it. The register ends before the latest published token, for example because it was restored from an older backup.`,
            });
        const stored = new Set(lists.map((list) => list.id));
        const missingLists = [
            ...new Set([...view.latest.keys(), ...view.issued.keys()]),
        ]
            .filter((id) => !stored.has(id))
            .sort((a, b) => a.localeCompare(b));

        const reports: ListReconcileReport[] = [];
        for (const list of lists) {
            // Events of an earlier list with the same ID, deleted and
            // created again, do not apply to this one.
            const since = new Date(
                new Date(list.createdAt).getTime() - CREATED_AT_TOLERANCE_MS,
            ).toISOString();
            const latest = new Map(
                [...(view.latest.get(list.id) ?? new Map())].filter(
                    ([, entry]) => entry.timestamp >= since,
                ),
            ) as Map<number, ViewEntry>;
            const issued = new Set(
                [...(view.issued.get(list.id) ?? new Map())]
                    .filter(([, at]) => at >= since)
                    .map(([index]) => index),
            );
            const plan = planListReconcile(
                { ...list, free: freeStatusIndexes(list) },
                latest,
                issued,
            );
            const uri = this.statusLists.buildStatusListUri(tenantId, list.id);
            if (
                !planChangesList(plan) &&
                plan.kept.length === 0 &&
                plan.outOfRange.length === 0
            )
                continue;
            let report: ListReconcileReport = {
                statusListId: list.id,
                uri,
                reapplied: plan.reapply.map(toReapplied),
                kept: plan.kept,
                reserved: plan.reserve.length,
                outOfRange: plan.outOfRange,
                published: false,
            };
            if (!options.dryRun && planChangesList(plan)) {
                const applied = await this.statusLists.reconcileListEntries(
                    tenantId,
                    list.id,
                    {
                        reapply: plan.reapply.map((entry) => ({
                            ...entry,
                            reason: latest.get(entry.index)?.reason,
                        })),
                        reserve: plan.reserve,
                    },
                    options.actor,
                );
                report = {
                    ...report,
                    reapplied: applied.applied.map(toReapplied),
                    reserved: applied.reserved.length,
                    published: applied.published,
                };
                if (report.reapplied.length > 0 || report.reserved > 0)
                    await this.recordReconciled(tenantId, report, options);
            }
            reports.push(report);
        }
        return {
            tenantId,
            dryRun: options.dryRun === true,
            registerBehind,
            lists: reports,
            missingLists,
            reapplied: reports.reduce(
                (sum, list) => sum + list.reapplied.length,
                0,
            ),
        };
    }

    /**
     * The latest status change per entry and the indexes of issued
     * credentials, per list, from the whole register (it is never pruned).
     */
    private async readRegister(tenantId: string): Promise<RegisterView> {
        const [first] = await this.register.list(tenantId, {}, 1);
        const view: RegisterView = {
            latest: new Map(),
            issued: new Map(),
            firstEventAt: first?.timestamp,
            publishedIat: new Map(),
        };
        let after: number | undefined;
        for (;;) {
            const batch = await this.register.list(
                tenantId,
                {
                    type: [STATUS_CHANGED, PREPARED, RECONCILED, PUBLISHED],
                    afterSequence: after,
                },
                BATCH_SIZE,
            );
            for (const event of batch) this.add(view, tenantId, event);
            if (batch.length < BATCH_SIZE) return view;
            after = batch.at(-1)!.sequence;
        }
    }

    private add(view: RegisterView, tenantId: string, event: RegisterEvent) {
        if (event.outcome !== "success" || !event.details) return;
        if (event.type === PUBLISHED) {
            const { statusListId, iat } = event.details;
            if (typeof statusListId === "string" && typeof iat === "number")
                view.publishedIat.set(
                    statusListId,
                    Math.max(view.publishedIat.get(statusListId) ?? 0, iat),
                );
            return;
        }
        if (event.type === RECONCILED) {
            // Reconciling sets status entries too; their time is not a sign
            // of a register that lacks changes.
            view.lastStatusChangeAt = event.timestamp;
            return;
        }
        if (event.type === STATUS_CHANGED) {
            const { statusListId, index, status } = event.details;
            if (
                typeof statusListId !== "string" ||
                !isIndex(index) ||
                !isIndex(status)
            )
                return;
            const entries = view.latest.get(statusListId) ?? new Map();
            const reason = event.details.reason;
            // Read in sequence order: a later event replaces an earlier one.
            entries.set(index, {
                status,
                sequence: event.sequence,
                timestamp: event.timestamp,
                ...(typeof reason === "string" && { reason }),
            });
            view.latest.set(statusListId, entries);
            view.lastStatusChangeAt = event.timestamp;
            return;
        }
        const statusList = event.details.statusList as
            | { uri?: unknown; index?: unknown }
            | undefined;
        if (typeof statusList?.uri !== "string" || !isIndex(statusList.index))
            return;
        addIssued(
            view,
            tenantId,
            statusList.uri,
            statusList.index,
            event.timestamp,
        );
    }

    /**
     * Signs that the register was restored together with the database, or
     * otherwise lacks status changes: the export head the operator kept is
     * gone or different, or a stored status changed after the register's
     * last status change.
     */
    private async checkRegister(
        tenantId: string,
        view: RegisterView,
        expectedHead: ReconcileOptions["expectedHead"],
    ): Promise<RegisterBehindFinding[]> {
        const findings: RegisterBehindFinding[] = [];
        if (expectedHead) {
            const hash = await this.register.hashAt(
                tenantId,
                expectedHead.sequence,
            );
            if (hash === undefined) {
                findings.push({
                    reason: "expected_head_missing",
                    message: `The event register has no event ${expectedHead.sequence}, the head of the export taken before the restore. It was restored from the same backup: the status changes after the backup are only in that export.`,
                });
            } else if (hash !== expectedHead.hash) {
                findings.push({
                    reason: "expected_head_mismatch",
                    message: `Event ${expectedHead.sequence} of the event register has another hash than the head of the export taken before the restore. The register was restored and has been written since: the status changes after the backup are only in that export.`,
                });
            }
        }
        const changedAt = await this.statusLists.latestStatusChangeAt(tenantId);
        // Changes before the register's first event, such as those of an
        // installation upgraded to a release with the register, are not in
        // it by design.
        if (
            changedAt &&
            view.firstEventAt &&
            changedAt.toISOString() >= view.firstEventAt &&
            (!view.lastStatusChangeAt ||
                changedAt.toISOString() > view.lastStatusChangeAt)
        ) {
            findings.push({
                reason: "status_changes_not_in_register",
                message: `A status was changed at ${changedAt.toISOString()}, after the last status change in the event register (${view.lastStatusChangeAt ?? "none"}). The register is older than the status lists, for example restored from an older backup.`,
            });
        }
        return findings;
    }

    /**
     * One register event and one audit entry per list that changed, per
     * {@link RECORD_CHUNK} re-applied entries, so no row grows without bound.
     */
    private async recordReconciled(
        tenantId: string,
        report: ListReconcileReport,
        options: ReconcileOptions,
    ): Promise<void> {
        const chunks: ListReconcileReport["reapplied"][] = [];
        for (
            let start = 0;
            start < report.reapplied.length;
            start += RECORD_CHUNK
        )
            chunks.push(report.reapplied.slice(start, start + RECORD_CHUNK));
        if (chunks.length === 0) chunks.push([]);
        for (const [n, reapplied] of chunks.entries()) {
            const details = {
                statusListId: report.statusListId,
                uri: report.uri,
                reapplied,
                // Counted once, with the first part.
                reserved: n === 0 ? report.reserved : 0,
                published: report.published,
            };
            await this.events.recordQuietly({
                tenantId,
                type: "status_list.reconciled",
                details,
            });
            await this.auditLog.recordSafely({
                tenantId,
                actionType: "status_list_reconciled",
                actor: options.actor,
                changedFields: ["elements"],
                after: details,
                requestMeta: { requestId: options.requestId },
            });
        }
    }

    private logReport(report: ReconcileReport): void {
        for (const finding of report.registerBehind) {
            this.logger.error(`[${report.tenantId}] ${finding.message}`);
        }
        for (const list of report.lists) {
            if (list.reapplied.length > 0)
                this.logger.warn(
                    `[${report.tenantId}] Re-applied ${list.reapplied.length} status change(s) from the event register to status list ${list.statusListId} (indexes ${list.reapplied.map((e) => e.index).join(", ")}); published: ${list.published}`,
                );
            if (list.reserved > 0)
                this.logger.warn(
                    `[${report.tenantId}] Took ${list.reserved} index(es) of issued credentials off the free entries of status list ${list.statusListId}`,
                );
            if (list.kept.length > 0)
                this.logger.warn(
                    `[${report.tenantId}] Status list ${list.statusListId} differs from the event register at indexes ${list.kept.map((e) => e.index).join(", ")}; not re-applied because the change would not move toward a final state`,
                );
        }
        if (report.missingLists.length > 0)
            this.logger.warn(
                `[${report.tenantId}] The event register names status lists that are not stored: ${report.missingLists.join(", ")}`,
            );
    }
}

/**
 * An issued index from a status list URI, matched by the list ID in it, so
 * a changed PUBLIC_URL still matches. URIs of other tenants are skipped.
 */
function addIssued(
    view: RegisterView,
    tenantId: string,
    uri: string,
    index: number,
    timestamp: string,
): void {
    const match = STATUS_LIST_URI.exec(uri);
    if (!match) return;
    let tenant: string;
    let listId: string;
    try {
        tenant = decodeURIComponent(match[1]);
        listId = decodeURIComponent(match[2]);
    } catch {
        return;
    }
    if (tenant !== tenantId) return;
    const indexes = view.issued.get(listId) ?? new Map<number, string>();
    // The latest record counts: it is the credential that holds the index.
    const known = indexes.get(index);
    if (known === undefined || timestamp > known) indexes.set(index, timestamp);
    view.issued.set(listId, indexes);
}

/**
 * Lists whose stored token was issued after the newest publication the
 * register records for them (`status_list.published`, recorded for every
 * token pair a list stores). Lists without a recorded publication, such as
 * those of an installation upgraded from a release without the record, are
 * not checked.
 */
function tokensNotInRegister(
    lists: readonly { id: string; jwt?: string | null }[],
    view: RegisterView,
): string[] {
    return lists
        .filter((list) => {
            const recorded = view.publishedIat.get(list.id);
            if (recorded === undefined || !list.jwt) return false;
            const iat = tokenIat(list.jwt);
            return iat !== undefined && iat > recorded;
        })
        .map((list) => list.id);
}

/** The `iat` of a stored status list JWT, if it can be read. */
function tokenIat(jwt: string): number | undefined {
    try {
        const payload = JSON.parse(
            Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"),
        ) as { iat?: unknown };
        return typeof payload.iat === "number" ? payload.iat : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The later of the register's and the export's event of an entry wins. A
 * reason the instance does not accept (`STATUS_CHANGE_REASONS`) is dropped.
 */
function mergeExported(
    view: RegisterView,
    change: ExportedStatusChange,
    reasons: ReadonlySet<string>,
) {
    const entries = view.latest.get(change.statusListId) ?? new Map();
    const stored = entries.get(change.index);
    // Stored timestamps come from toISOString, so they compare as text.
    const timestamp = new Date(change.timestamp).toISOString();
    if (stored && stored.timestamp >= timestamp) return;
    entries.set(change.index, {
        status: change.status,
        sequence: change.sequence,
        timestamp,
        source: "export",
        ...(change.reason &&
            reasons.has(change.reason) && { reason: change.reason }),
    });
    view.latest.set(change.statusListId, entries);
}

function toReapplied(entry: {
    index: number;
    listStatus: number;
    status: number;
    sequence: number;
    source: ReconcileSource;
}): ListReconcileReport["reapplied"][number] {
    return {
        index: entry.index,
        previousStatus: entry.listStatus,
        status: entry.status,
        sequence: entry.sequence,
        source: entry.source,
    };
}

function isIndex(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
