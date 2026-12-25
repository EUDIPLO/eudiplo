// Signed checkpoints of the event register: the register's head, signed by
// the backend and stored outside the database, and the check of an export
// against them. Shared by the backend and the CLI. Only Web Crypto is used,
// so the module also runs in a browser.
import {
    type EventExportCheck,
    type EventExportManifest,
    verifyEventExport,
} from "./event-register.js";

/** The `format` of a checkpoint's payload. */
export const EVENT_CHECKPOINT_FORMAT = "eudiplo-event-checkpoint/1";

/** The `typ` of a checkpoint's JOSE header. */
export const EVENT_CHECKPOINT_TYPE = "eudiplo-event-checkpoint+jwt";

/** The payload of a checkpoint: the head of one tenant's register at `iat`. */
export interface EventCheckpoint {
    format: typeof EVENT_CHECKPOINT_FORMAT;
    tenantId: string;
    /** Sequence of the register's last event when the checkpoint was signed. */
    sequence: number;
    /** `hash` of that event. */
    headHash: string;
    /** When the checkpoint was signed, in seconds since the epoch. */
    iat: number;
}

/** The public key in a checkpoint's header. */
export interface EventCheckpointJwk {
    kty: "OKP";
    crv: "Ed25519";
    x: string;
}

/**
 * How far the clocks of the instances that sign checkpoints and record or
 * export events may differ. Only a checkpoint at least this far inside the
 * time range of an export says what the export has to contain.
 */
const CLOCK_TOLERANCE_MS = 60_000;

/** The RFC 7638 thumbprint (SHA-256, base64url) of an Ed25519 public key. */
export async function eventCheckpointThumbprint(
    jwk: Pick<EventCheckpointJwk, "x">,
): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(
            JSON.stringify({ crv: "Ed25519", kty: "OKP", x: jwk.x }),
        ),
    );
    return btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
}

/**
 * The object name of a checkpoint below its tenant's folder. The hash is part
 * of it, so the checkpoint of a rewritten register never takes the place of
 * the one signed before.
 */
export function eventCheckpointFileName(
    checkpoint: Pick<EventCheckpoint, "sequence" | "headHash">,
): string {
    return `${String(checkpoint.sequence).padStart(16, "0")}-${checkpoint.headHash}.jwt`;
}

/** Whether a file name has the form of {@link eventCheckpointFileName}. */
export function isEventCheckpointFileName(name: string): boolean {
    return /^\d{16}-[0-9a-f]{64}\.jwt$/.test(name);
}

/**
 * Verify one checkpoint (a compact JWS) and return its payload; throws when
 * it is malformed, signed by a key that is not in `trustedThumbprints`, or
 * its signature is wrong. The key in the header proves nothing by itself,
 * which is why the thumbprints are required.
 */
export async function verifyEventCheckpoint(
    jws: string,
    trustedThumbprints: readonly string[],
): Promise<EventCheckpoint> {
    const parts = jws.trim().split(".");
    if (parts.length !== 3) throw new Error("not a compact JWS");
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = decodeJson(encodedHeader, "header");
    if (header.typ !== EVENT_CHECKPOINT_TYPE || header.alg !== "Ed25519")
        throw new Error("not an event register checkpoint");
    if ("crit" in header) throw new Error("unsupported critical header");
    const jwk = header.jwk as Partial<EventCheckpointJwk> | undefined;
    if (
        jwk?.kty !== "OKP" ||
        jwk.crv !== "Ed25519" ||
        typeof jwk.x !== "string"
    )
        throw new Error("the header holds no Ed25519 key");
    const thumbprint = await eventCheckpointThumbprint({ x: jwk.x });
    if (!trustedThumbprints.includes(thumbprint))
        throw new Error(`signed with the untrusted key ${thumbprint}`);

    const publicKey = decodeBase64Url(jwk.x, "key");
    if (publicKey.length !== 32) throw new Error("the key is malformed");
    const { subtle } = globalThis.crypto;
    const key = await subtle.importKey(
        "raw",
        publicKey,
        { name: "Ed25519" },
        false,
        ["verify"],
    );
    const signed = new TextEncoder().encode(
        `${encodedHeader}.${encodedPayload}`,
    );
    const signature = decodeBase64Url(encodedSignature, "signature");
    if (!(await subtle.verify({ name: "Ed25519" }, key, signature, signed)))
        throw new Error("the signature is wrong");

    const payload = decodeJson(encodedPayload, "payload");
    if (payload.format !== EVENT_CHECKPOINT_FORMAT)
        throw new Error("unknown checkpoint format");
    const { tenantId, sequence, headHash, iat } = payload;
    if (
        typeof tenantId !== "string" ||
        !Number.isSafeInteger(sequence) ||
        (sequence as number) < 1 ||
        typeof headHash !== "string" ||
        !/^[0-9a-f]{64}$/.test(headHash) ||
        !Number.isSafeInteger(iat)
    )
        throw new Error("the payload is malformed");
    return {
        format: EVENT_CHECKPOINT_FORMAT,
        tenantId,
        sequence: sequence as number,
        headHash,
        iat: iat as number,
    };
}

/** Why an export and the checkpoints do not belong together. */
export interface EventCheckpointProblem {
    /** The event that is missing or differs; `null` for `not_covered`. */
    sequence: number | null;
    problem:
        | "tenant_mismatch"
        | "conflicting_checkpoints"
        | "hash_mismatch"
        | "missing_event"
        | "not_covered";
    message: string;
}

export interface EventCheckpointCheck {
    valid: boolean;
    /** Checkpoints that attest an event of the export. */
    matched: number;
    /** The newest checkpoint that matched. */
    lastMatched: EventCheckpoint | null;
    /** Checkpoints of events that the export does not hold, by position. */
    beforeExport: number;
    afterExport: number;
    problems: EventCheckpointProblem[];
}

/**
 * Verify a JSON Lines export and compare it with verified checkpoints of its
 * tenant. Unlike the export alone, this shows a register that was rewritten
 * or cut together with all its hashes. An export no checkpoint falls into is
 * invalid, since nothing vouches for it. `checkpoints` is `null` when the
 * export itself does not verify.
 */
export async function verifyEventExportWithCheckpoints(
    lines: Iterable<string> | AsyncIterable<string>,
    checkpoints: readonly EventCheckpoint[],
    options: { expectedPrevHash?: string } = {},
): Promise<{
    valid: boolean;
    export: EventExportCheck & { manifest: EventExportManifest | null };
    checkpoints: EventCheckpointCheck | null;
}> {
    const attested = new Set(checkpoints.map(({ sequence }) => sequence));
    const hashes = new Map<number, string>();
    const result = await verifyEventExport(lines, {
        ...options,
        onEvent: ({ sequence, hash }) => {
            if (attested.has(sequence)) hashes.set(sequence, hash);
        },
    });
    if (!result.valid || !result.manifest)
        return { valid: false, export: result, checkpoints: null };
    const check = compare(result.manifest, hashes, checkpoints);
    return { valid: check.valid, export: result, checkpoints: check };
}

function compare(
    manifest: EventExportManifest,
    hashes: Map<number, string>,
    checkpoints: readonly EventCheckpoint[],
): EventCheckpointCheck {
    const { firstSequence, lastSequence, firstPrevHash } = manifest;
    if (firstSequence !== null && firstPrevHash !== null)
        hashes.set(firstSequence - 1, firstPrevHash);
    const generatedAt = Date.parse(manifest.generatedAt);
    const end = manifest.to
        ? Math.min(generatedAt, Date.parse(manifest.to))
        : generatedAt;
    const from = manifest.from ? Date.parse(manifest.from) : Number.NaN;
    // Without a lower bound; an unreadable one is not taken as an excuse.
    const fromStart = Number.isNaN(from);

    const problems: EventCheckpointProblem[] = [];
    // The register is never pruned, and the hashes cover the sequence.
    if (fromStart && firstSequence !== null && firstSequence > 1)
        problems.push({
            sequence: 1,
            problem: "missing_event",
            message: `The export has no start time, but begins with event ${firstSequence}`,
        });
    const seen = new Map<number, string>();
    let matched = 0;
    let lastMatched: EventCheckpoint | null = null;
    let beforeExport = 0;
    let afterExport = 0;
    for (const checkpoint of checkpoints) {
        const { sequence, headHash } = checkpoint;
        const fail = (
            problem: EventCheckpointProblem["problem"],
            message: string,
            at = sequence,
        ) => problems.push({ sequence: at, problem, message });

        if (checkpoint.tenantId !== manifest.tenantId) {
            fail(
                "tenant_mismatch",
                `A checkpoint belongs to tenant ${checkpoint.tenantId}, the export to ${manifest.tenantId}`,
            );
            continue;
        }
        const other = seen.get(sequence);
        if (other === undefined) seen.set(sequence, headHash);
        else if (other !== headHash)
            fail(
                "conflicting_checkpoints",
                "Two checkpoints attest different hashes for this event",
            );

        const isBefore = firstSequence !== null && sequence < firstSequence;
        const isAfter = lastSequence === null || sequence > lastSequence;
        const signedAt = checkpoint.iat * 1000;
        // The event after a checkpoint was recorded after it was signed, so
        // it belongs to a range that began before that.
        if (
            isBefore &&
            sequence < firstSequence - 1 &&
            signedAt >= from + CLOCK_TOLERANCE_MS
        ) {
            fail(
                "missing_event",
                "The export lacks this event, which was recorded after its start: a checkpoint signed after the start ends right before it",
                sequence + 1,
            );
            continue;
        }
        // An export reaches every event stored before `end`. An unreadable
        // `end` (NaN) counts as after the checkpoint.
        if (
            isAfter &&
            (lastSequence !== null || fromStart) &&
            !(signedAt + CLOCK_TOLERANCE_MS > end)
        ) {
            fail(
                "missing_event",
                "The export lacks an event that a checkpoint signed before its end attests",
            );
            continue;
        }
        const hash = hashes.get(sequence);
        if (hash !== undefined && hash !== headHash) {
            fail(
                "hash_mismatch",
                "The event is not the one a checkpoint attests: the register was rewritten",
            );
        } else if (isBefore) {
            // Also when it is `firstPrevHash`: that says nothing about the
            // events that follow it.
            beforeExport++;
        } else if (isAfter) {
            afterExport++;
        } else {
            matched++;
            if (!lastMatched || sequence > lastMatched.sequence)
                lastMatched = checkpoint;
        }
    }
    if (matched === 0 && problems.length === 0)
        problems.push({
            sequence: null,
            problem: "not_covered",
            message: "No checkpoint attests an event of the export",
        });
    return {
        valid: problems.length === 0,
        matched,
        lastMatched,
        beforeExport,
        afterExport,
        problems,
    };
}

function decodeBase64Url(value: string, what: string): Uint8Array<ArrayBuffer> {
    if (!/^[A-Za-z0-9_-]*$/.test(value))
        throw new Error(`the ${what} is not base64url`);
    try {
        const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
        return Uint8Array.from(binary, (char) => char.charCodeAt(0));
    } catch {
        throw new Error(`the ${what} is not base64url`);
    }
}

function decodeJson(value: string, what: string): Record<string, unknown> {
    const text = new TextDecoder().decode(decodeBase64Url(value, what));
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error(`the ${what} is not JSON`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        throw new Error(`the ${what} is not a JSON object`);
    return parsed as Record<string, unknown>;
}
