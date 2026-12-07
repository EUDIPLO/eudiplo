import type { RegisterEvent } from "@eudiplo/config-format/event-register.js";
import {
    type BeforeApplicationShutdown,
    Inject,
    Injectable,
    Logger,
} from "@nestjs/common";
import { digestOf } from "../../event-register/domain/digest.js";
import {
    EVENT_READER,
    type EventReader,
} from "../../event-register/ports/event-reader.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
} from "../../event-register/ports/event-recorder.js";
import {
    CHANGE_SEARCH_MARGIN_MS,
    type PublishedChanges,
    PublishedChangesCollector,
    STATUS_LIST_PUBLICATION_TRIGGERS,
    type StatusListPublication,
    type StatusListPublicationTrigger,
} from "./domain/status-list-publication-record.js";

/** Status change events read per query while collecting a publication's changes. */
const CHANGE_BATCH_SIZE = 500;

/** One recorded publication of a status list, newest first in a history. */
export interface StatusListPublicationEntry {
    eventId: string;
    sequence: number;
    /** When the tokens were stored and served from then on. */
    timestamp: string;
    trigger: StatusListPublicationTrigger;
    listVersion: number;
    previousListVersion: number | null;
    iat: number;
    exp: number;
    ttl: number;
    jwtDigest: string;
    cwtDigest: string;
    changes: PublishedChanges;
}

/**
 * The publication record of status lists (LCY-3): a `status_list.published`
 * event for every token pair a list stores, with the tokens' digests and the
 * status change events they include, and the history read from those events.
 */
@Injectable()
export class StatusListPublicationHistoryService
    implements BeforeApplicationShutdown
{
    private readonly logger = new Logger(
        StatusListPublicationHistoryService.name,
    );
    /**
     * Records of this process, per list, run one after another, so each
     * reads the one before it as the previous publication.
     */
    private readonly tails = new Map<string, Promise<unknown>>();

    constructor(
        @Inject(EVENT_READER) private readonly register: EventReader,
        @Inject(EVENT_RECORDER) private readonly events: EventRecorder,
    ) {}

    /** Records still running, such as one a relying party's fetch started, finish first. */
    async beforeApplicationShutdown(): Promise<void> {
        await Promise.all(this.tails.values());
    }

    /**
     * Record a publication. The tokens are stored and served already, so a
     * failure is logged, not thrown.
     */
    record(publication: StatusListPublication): Promise<void> {
        const key = `${publication.tenantId}:${publication.statusListId}`;
        const next = (this.tails.get(key) ?? Promise.resolve())
            .catch(() => undefined)
            .then(() => this.recordNow(publication));
        this.tails.set(key, next);
        void next.finally(() => {
            if (this.tails.get(key) === next) this.tails.delete(key);
        });
        return next;
    }

    private async recordNow(publication: StatusListPublication): Promise<void> {
        try {
            // A new list has neither an earlier publication nor changes.
            const [previous] =
                publication.trigger === "created"
                    ? []
                    : await this.register.listByDetail(
                          publication.tenantId,
                          {
                              type: "status_list.published",
                              key: "statusListId",
                              value: publication.statusListId,
                              order: "DESC",
                              fromTimestamp: searchFrom(
                                  publication.previousIssuedAt,
                              ),
                          },
                          1,
                      );
            const previousListVersion = numberOrNull(
                previous?.details?.listVersion,
            );
            const changes =
                publication.trigger === "created"
                    ? new PublishedChangesCollector(null, 0).result()
                    : await this.includedChanges(
                          publication,
                          previous,
                          previousListVersion,
                      );
            await this.events.recordQuietly({
                tenantId: publication.tenantId,
                type: "status_list.published",
                details: {
                    statusListId: publication.statusListId,
                    uri: publication.uri,
                    trigger: publication.trigger,
                    listVersion: publication.listVersion,
                    previousListVersion,
                    iat: publication.iat,
                    exp: publication.exp,
                    ttl: publication.ttl,
                    jwtDigest: digestOf(publication.jwt),
                    cwtDigest: digestOf(publication.cwt),
                    changes,
                },
            });
        } catch (error) {
            this.logger.error(
                `[${publication.tenantId}] Could not record the publication of status list ${publication.statusListId}: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    /**
     * The `credential.status_changed` events of the list whose values the
     * new tokens include and the previous ones did not.
     */
    private async includedChanges(
        publication: StatusListPublication,
        previous: RegisterEvent | undefined,
        previousListVersion: number | null,
    ): Promise<PublishedChanges> {
        const collector = new PublishedChangesCollector(
            previousListVersion,
            publication.listVersion,
        );
        const fromTimestamp = searchFrom(
            previous
                ? Date.parse(previous.timestamp) / 1000
                : publication.previousIssuedAt,
        );
        let afterSequence: number | undefined;
        for (;;) {
            const batch = await this.register.listByDetail(
                publication.tenantId,
                {
                    type: "credential.status_changed",
                    key: "statusListId",
                    value: publication.statusListId,
                    afterSequence,
                    fromTimestamp,
                },
                CHANGE_BATCH_SIZE,
            );
            collector.add(batch);
            if (batch.length < CHANGE_BATCH_SIZE) return collector.result();
            afterSequence = batch.at(-1)!.sequence;
        }
    }

    /**
     * The recorded publications of a list, newest first, at most `limit`.
     * Page with `beforeSequence` set to the last sequence of the previous page.
     */
    async history(
        tenantId: string,
        listId: string,
        query: { limit: number; beforeSequence?: number },
    ): Promise<StatusListPublicationEntry[]> {
        // Events without the members of a publication are left out; the page
        // is filled from older events, so a short page means there are no more.
        const entries: StatusListPublicationEntry[] = [];
        let beforeSequence = query.beforeSequence;
        for (;;) {
            const wanted = query.limit - entries.length;
            const events = await this.register.listByDetail(
                tenantId,
                {
                    type: "status_list.published",
                    key: "statusListId",
                    value: listId,
                    order: "DESC",
                    beforeSequence,
                },
                wanted,
            );
            for (const event of events) {
                const entry = toEntry(event);
                if (entry) entries.push(entry);
            }
            if (entries.length >= query.limit || events.length < wanted)
                return entries;
            beforeSequence = events.at(-1)!.sequence;
        }
    }
}

/**
 * The entry of a publication event, or `undefined` for an event without the
 * members every publication records: an audit history shows no made-up
 * values in their place.
 */
function toEntry(event: RegisterEvent): StatusListPublicationEntry | undefined {
    const details = event.details ?? {};
    const changes = (details.changes ?? {}) as Record<string, unknown>;
    const trigger = details.trigger as StatusListPublicationTrigger;
    const numbers = [
        details.listVersion,
        details.iat,
        details.exp,
        details.ttl,
        changes.count,
    ];
    if (
        !STATUS_LIST_PUBLICATION_TRIGGERS.includes(trigger) ||
        numbers.some((value) => typeof value !== "number") ||
        typeof details.jwtDigest !== "string" ||
        typeof details.cwtDigest !== "string"
    )
        return undefined;
    return {
        eventId: event.eventId,
        sequence: event.sequence,
        timestamp: event.timestamp,
        trigger,
        listVersion: details.listVersion as number,
        previousListVersion: numberOrNull(details.previousListVersion),
        iat: details.iat as number,
        exp: details.exp as number,
        ttl: details.ttl as number,
        jwtDigest: details.jwtDigest,
        cwtDigest: details.cwtDigest,
        changes: {
            count: changes.count as number,
            firstSequence: numberOrNull(changes.firstSequence),
            lastSequence: numberOrNull(changes.lastSequence),
            ...(Array.isArray(changes.eventIds) && {
                eventIds: changes.eventIds.map(String),
            }),
        },
    };
}

/**
 * Where to start searching the register for events recorded after a time
 * (in seconds), with {@link CHANGE_SEARCH_MARGIN_MS} for slow signing calls.
 */
function searchFrom(seconds: number | undefined): string | undefined {
    return seconds === undefined
        ? undefined
        : new Date(seconds * 1000 - CHANGE_SEARCH_MARGIN_MS).toISOString();
}

function numberOrNull(value: unknown): number | null {
    return typeof value === "number" ? value : null;
}
