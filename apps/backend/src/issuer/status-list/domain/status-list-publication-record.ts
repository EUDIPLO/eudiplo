/**
 * What led to a new status list token:
 * - `created`: the list was created;
 * - `status_changed`: a status changed and the tenant publishes on every
 *   update (`immediateUpdate`);
 * - `refreshed`: a relying party fetched the list while its tokens were
 *   missing or expired;
 * - `key_chain_changed`: the list's signing key chain was changed;
 * - `imported`: the list was imported from the configuration folder.
 */
export const STATUS_LIST_PUBLICATION_TRIGGERS = [
    "created",
    "status_changed",
    "refreshed",
    "key_chain_changed",
    "imported",
] as const;

export type StatusListPublicationTrigger =
    (typeof STATUS_LIST_PUBLICATION_TRIGGERS)[number];

/**
 * Status change events listed by ID in a publication record. A publication
 * that includes more lists none, only their number and sequence range: the
 * `credential.status_changed` events of the list in that range.
 */
export const MAX_LISTED_CHANGE_EVENTS = 100;

/**
 * How far before the previous publication the register is searched for the
 * changes a publication includes. A change is recorded right after it is
 * stored, so the change event of a value the previous token did not include
 * is never older than the previous token's signing; the margin covers slow
 * signing calls.
 */
export const CHANGE_SEARCH_MARGIN_MS = 5 * 60 * 1000;

/** The `credential.status_changed` events a publication includes. */
export interface PublishedChanges {
    count: number;
    firstSequence: number | null;
    lastSequence: number | null;
    /** Only when `count` is at most {@link MAX_LISTED_CHANGE_EVENTS}. */
    eventIds?: string[];
}

/** One status change event as the register returns it. */
export interface StatusChangeEventRef {
    eventId: string;
    sequence: number;
    details: Record<string, unknown> | null;
}

/**
 * Whether a status change event's value is in a token signed from list
 * version `listVersion` and not in the one signed from `previousListVersion`.
 * Every write to a list increments its version, and each change event
 * records the version its write produced, so the token includes exactly the
 * changes with a version in `(previousListVersion, listVersion]`. Events
 * recorded before 11.0 carry no version and are never attributed.
 */
export function isIncludedChange(
    event: Pick<StatusChangeEventRef, "details">,
    previousListVersion: number | null,
    listVersion: number,
): boolean {
    const version = event.details?.listVersion;
    return (
        typeof version === "number" &&
        version > (previousListVersion ?? 0) &&
        version <= listVersion
    );
}

/** Collects included changes, in sequence order, batch by batch. */
export class PublishedChangesCollector {
    private count = 0;
    private firstSequence: number | null = null;
    private lastSequence: number | null = null;
    private readonly eventIds: string[] = [];

    constructor(
        private readonly previousListVersion: number | null,
        private readonly listVersion: number,
    ) {}

    add(events: readonly StatusChangeEventRef[]): void {
        for (const event of events) {
            if (
                !isIncludedChange(
                    event,
                    this.previousListVersion,
                    this.listVersion,
                )
            )
                continue;
            this.count++;
            this.firstSequence ??= event.sequence;
            this.lastSequence = event.sequence;
            if (this.eventIds.length < MAX_LISTED_CHANGE_EVENTS)
                this.eventIds.push(event.eventId);
        }
    }

    result(): PublishedChanges {
        return {
            count: this.count,
            firstSequence: this.firstSequence,
            lastSequence: this.lastSequence,
            ...(this.count <= MAX_LISTED_CHANGE_EVENTS && {
                eventIds: this.eventIds,
            }),
        };
    }
}

/** A new token pair of a list, as stored and served. */
export interface StatusListPublication {
    tenantId: string;
    statusListId: string;
    uri: string;
    trigger: StatusListPublicationTrigger;
    /** The list version the tokens were signed from. */
    listVersion: number;
    /** `iat`, `exp` and `ttl` of both tokens, in seconds. */
    iat: number;
    exp: number;
    ttl: number;
    /** The compact JWT, as served with `application/statuslist+jwt`. */
    jwt: string;
    /** The CWT bytes, as served with `application/statuslist+cwt`. */
    cwt: Uint8Array;
    /**
     * `iat` of the tokens these replace, if the list had any: the previous
     * publication was recorded after it, so the register is searched from
     * there instead of from its first event.
     */
    previousIssuedAt?: number;
}

/** `iat` of a stored status list JWT, or `undefined` when it has none. */
export function issuedAtOf(jwt: string | null | undefined): number | undefined {
    const payload = jwt?.split(".")[1];
    if (!payload) return undefined;
    try {
        const iat = JSON.parse(
            Buffer.from(payload, "base64url").toString(),
        )?.iat;
        return typeof iat === "number" ? iat : undefined;
    } catch {
        return undefined;
    }
}
