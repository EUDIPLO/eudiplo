// The event register: an append-only, hash-chained list of events per
// tenant, and its JSON Lines export. Shared by the backend, which writes and
// verifies the register, and the CLI, which verifies an export file without
// EUDIPLO. Only Web Crypto is used, so the module also runs in a browser.

/** The `format` of an export manifest. */
export const EVENT_REGISTER_FORMAT = "eudiplo-event-register/1";

/** The hash algorithm of the chain, as named in the manifest. */
export const EVENT_HASH_ALGORITHM = "sha-256";

/** The canonicalization of the hashed event, as named in the manifest. */
export const EVENT_CANONICALIZATION = "RFC8785";

/** The `prevHash` of a tenant's first event (sequence 1). */
export const GENESIS_HASH = "0".repeat(64);

/** The outcome of the step an event records. */
export const EVENT_OUTCOMES = ["success", "failure"] as const;
export type EventOutcome = (typeof EVENT_OUTCOMES)[number];

/**
 * One event of the register, as stored and exported. Every field except
 * `hash` is covered by `hash`; absent values are `null`, never left out, so
 * the hashed object always has the same members.
 */
export interface RegisterEvent {
    /** Unique ID of the event (UUID). */
    eventId: string;
    /** The tenant whose register holds the event. */
    tenantId: string;
    /** Position in the tenant's register: 1, 2, 3, ... without gaps. */
    sequence: number;
    /** When the event was recorded, UTC, `YYYY-MM-DDTHH:mm:ss.sssZ`. */
    timestamp: string;
    /** The session the event belongs to, if any. Kept when the session is deleted. */
    sessionId: string | null;
    /** The caller's reference of the session (`reference` of the offer request), if any. */
    reference: string | null;
    /** The event type, such as `credential.signed`. */
    type: string;
    outcome: EventOutcome;
    /** Why the step failed; `null` on success. */
    reason: string | null;
    /** Structured details of the type: identifiers, outcomes and digests, never secrets or claim values. */
    details: Record<string, unknown> | null;
    /** `hash` of the tenant's previous event, `GENESIS_HASH` for sequence 1. */
    prevHash: string;
    /** Lowercase hex SHA-256 of the RFC 8785 canonical JSON of all other members. */
    hash: string;
}

/** The first line of an export. */
export interface EventExportManifest {
    format: typeof EVENT_REGISTER_FORMAT;
    tenantId: string;
    /** The requested time range, as given; `null` when open. */
    from: string | null;
    to: string | null;
    /** When the export was created. */
    generatedAt: string;
    hashAlgorithm: typeof EVENT_HASH_ALGORITHM;
    canonicalization: typeof EVENT_CANONICALIZATION;
    /** Number of event lines after the manifest. */
    count: number;
    /** Sequence of the first and last exported event; `null` when empty. */
    firstSequence: number | null;
    lastSequence: number | null;
    /** `prevHash` of the first exported event: the link to earlier events. */
    firstPrevHash: string | null;
    /** `hash` of the last exported event: the chain head of the range. */
    headHash: string | null;
}

/**
 * RFC 8785 (JSON Canonicalization Scheme) serialization for JSON values:
 * members sorted by their UTF-16 code units, no whitespace, strings and
 * numbers serialized as ECMAScript does. Non-finite numbers and values
 * JSON cannot hold are rejected.
 */
export function canonicalJson(value: unknown): string {
    if (value === null) return "null";
    switch (typeof value) {
        case "boolean":
            return value ? "true" : "false";
        case "string":
            return JSON.stringify(value);
        case "number":
            if (!Number.isFinite(value))
                throw new TypeError("Non-finite numbers are not JSON");
            return JSON.stringify(value);
        case "object": {
            if (Array.isArray(value))
                return `[${value.map(canonicalJson).join(",")}]`;
            const members = Object.entries(value as Record<string, unknown>)
                .filter(([, item]) => item !== undefined)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
            return `{${members.join(",")}}`;
        }
        default:
            throw new TypeError(`${typeof value} is not a JSON value`);
    }
}

/** Lowercase hex SHA-256 of a UTF-8 string. */
export async function sha256Hex(input: string): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(input),
    );
    return Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
    ).join("");
}

/** The `hash` of an event: SHA-256 over the canonical JSON of every member but `hash`. */
export function computeEventHash(
    event: Omit<RegisterEvent, "hash"> & { hash?: string },
): Promise<string> {
    return sha256Hex(
        canonicalJson({
            eventId: event.eventId,
            tenantId: event.tenantId,
            sequence: event.sequence,
            timestamp: event.timestamp,
            sessionId: event.sessionId,
            reference: event.reference,
            type: event.type,
            outcome: event.outcome,
            reason: event.reason,
            details: event.details,
            prevHash: event.prevHash,
        }),
    );
}

/** Why a chain did not verify, at the first event that failed. */
export interface EventChainProblem {
    /** Sequence of the event that failed, or the one expected there. */
    sequence: number;
    problem:
        | "hash_mismatch"
        | "prev_hash_mismatch"
        | "sequence_gap"
        | "tenant_mismatch"
        | "malformed";
    message: string;
}

export interface EventChainResult {
    valid: boolean;
    /** Number of events checked. */
    count: number;
    firstSequence: number | null;
    lastSequence: number | null;
    /** `prevHash` of the first checked event. */
    firstPrevHash: string | null;
    /** `hash` of the last checked event. */
    headHash: string | null;
    /** The first problem found; checking stops there. */
    error?: EventChainProblem;
}

/**
 * Checks events in sequence order, one at a time, so a register or an export
 * of any length can be streamed through it. Each event's hash must match its
 * content, its sequence must follow the previous one, and its `prevHash`
 * must be the previous event's hash. The first event links to `GENESIS_HASH`
 * when its sequence is 1; otherwise to `expectedPrevHash` when one is given
 * (such as the head of an earlier export), else it is taken as the anchor.
 */
export class EventChainVerifier {
    private count = 0;
    private firstSequence: number | null = null;
    private firstPrevHash: string | null = null;
    private last: { sequence: number; hash: string } | null = null;
    private error?: EventChainProblem;

    constructor(
        private readonly options: {
            tenantId?: string;
            expectedPrevHash?: string;
        } = {},
    ) {}

    /** Check the next event; returns false once the chain is broken. */
    async add(event: RegisterEvent): Promise<boolean> {
        if (this.error) return false;
        const expectedSequence = this.last ? this.last.sequence + 1 : null;
        const fail = (
            problem: EventChainProblem["problem"],
            message: string,
            sequence = event.sequence,
        ) => {
            this.error = { sequence, problem, message };
            return false;
        };

        if (
            !event ||
            typeof event.sequence !== "number" ||
            !Number.isSafeInteger(event.sequence) ||
            event.sequence < 1 ||
            typeof event.hash !== "string" ||
            typeof event.prevHash !== "string"
        ) {
            return fail(
                "malformed",
                "Event lacks a positive integer sequence, a hash or a prevHash",
                expectedSequence ?? 0,
            );
        }
        if (this.options.tenantId && event.tenantId !== this.options.tenantId) {
            return fail(
                "tenant_mismatch",
                `Event belongs to tenant ${event.tenantId}`,
            );
        }
        if (expectedSequence !== null && event.sequence !== expectedSequence) {
            return fail(
                "sequence_gap",
                `Expected sequence ${expectedSequence}, found ${event.sequence}`,
                expectedSequence,
            );
        }
        const expectedPrev =
            this.last?.hash ??
            (event.sequence === 1
                ? GENESIS_HASH
                : this.options.expectedPrevHash);
        if (expectedPrev !== undefined && event.prevHash !== expectedPrev) {
            return fail(
                "prev_hash_mismatch",
                "prevHash does not match the hash of the previous event",
            );
        }
        let actual: string;
        try {
            actual = await computeEventHash(event);
        } catch (error) {
            return fail("malformed", (error as Error).message);
        }
        if (actual !== event.hash) {
            return fail(
                "hash_mismatch",
                "The hash does not match the content of the event",
            );
        }
        if (this.firstSequence === null) {
            this.firstSequence = event.sequence;
            this.firstPrevHash = event.prevHash;
        }
        this.count++;
        this.last = { sequence: event.sequence, hash: event.hash };
        return true;
    }

    result(): EventChainResult {
        return {
            valid: !this.error,
            count: this.count,
            firstSequence: this.firstSequence,
            lastSequence: this.last?.sequence ?? null,
            firstPrevHash: this.firstPrevHash,
            headHash: this.last?.hash ?? null,
            ...(this.error ? { error: this.error } : {}),
        };
    }
}

export interface EventExportCheck {
    valid: boolean;
    chain: EventChainResult;
    /** Members of the manifest that disagree with the events. */
    manifestMismatches: string[];
}

/**
 * Verify a JSON Lines export: the first line is the manifest, every further
 * non-empty line an event. The chain must verify and the manifest's count,
 * sequences and hashes must match the events. `onEvent` receives each event
 * once it verified.
 */
export async function verifyEventExport(
    lines: Iterable<string> | AsyncIterable<string>,
    options: {
        expectedPrevHash?: string;
        onEvent?: (event: RegisterEvent) => void;
    } = {},
): Promise<EventExportCheck & { manifest: EventExportManifest | null }> {
    let manifest: EventExportManifest | null = null;
    let verifier: EventChainVerifier | null = null;
    let lineNumber = 0;
    for await (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        lineNumber++;
        let parsed: unknown;
        try {
            parsed = JSON.parse(line);
        } catch {
            const chain = (verifier ?? new EventChainVerifier()).result();
            return {
                valid: false,
                manifest,
                chain: {
                    ...chain,
                    valid: false,
                    error: {
                        sequence: (chain.lastSequence ?? 0) + 1,
                        problem: "malformed",
                        message: `Line ${lineNumber} is not JSON`,
                    },
                },
                manifestMismatches: [],
            };
        }
        if (!manifest) {
            const candidate = parsed as Partial<EventExportManifest>;
            if (candidate?.format !== EVENT_REGISTER_FORMAT) {
                return {
                    valid: false,
                    manifest: null,
                    chain: new EventChainVerifier().result(),
                    manifestMismatches: ["format"],
                };
            }
            manifest = candidate as EventExportManifest;
            verifier = new EventChainVerifier({
                tenantId: manifest.tenantId,
                expectedPrevHash:
                    options.expectedPrevHash ??
                    manifest.firstPrevHash ??
                    undefined,
            });
            continue;
        }
        if (!(await verifier!.add(parsed as RegisterEvent))) break;
        options.onEvent?.(parsed as RegisterEvent);
    }
    const chain = (verifier ?? new EventChainVerifier()).result();
    if (!manifest) {
        return {
            valid: false,
            manifest: null,
            chain,
            manifestMismatches: ["format"],
        };
    }
    const mismatches: string[] = [];
    if (chain.valid) {
        if (manifest.count !== chain.count) mismatches.push("count");
        if (manifest.firstSequence !== chain.firstSequence)
            mismatches.push("firstSequence");
        if (manifest.lastSequence !== chain.lastSequence)
            mismatches.push("lastSequence");
        if (manifest.firstPrevHash !== chain.firstPrevHash)
            mismatches.push("firstPrevHash");
        if (manifest.headHash !== chain.headHash) mismatches.push("headHash");
    }
    return {
        valid: chain.valid && mismatches.length === 0,
        manifest,
        chain,
        manifestMismatches: mismatches,
    };
}
