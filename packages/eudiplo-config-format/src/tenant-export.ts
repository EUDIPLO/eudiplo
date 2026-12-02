// The full tenant export: a ZIP archive with one file per part and a
// manifest that lists each part with its record count and SHA-256 digest.
// Shared by the backend, which writes it, and the CLI, which verifies a file
// without EUDIPLO. Node only.
import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { crc32 } from "node:zlib";
import {
    type EventExportCheck,
    type EventExportManifest,
    verifyEventExport,
} from "./event-register.js";
import {
    type ZipEntry,
    ZipFileReader,
    ZipFormatError,
    ZipStreamWriter,
} from "./zip64.js";

/** The `format` of the manifest. */
export const TENANT_EXPORT_FORMAT = "eudiplo-tenant-export/1";

/** The name of the manifest in the archive. */
export const TENANT_EXPORT_MANIFEST_FILE = "manifest.json";

/**
 * `full`: every part, for `tenant:admin`. `audit`: the parts `audit:read`
 * may read through the API, for an auditor without `tenant:admin`.
 */
export const TENANT_EXPORT_VARIANTS = ["full", "audit"] as const;
export type TenantExportVariant = (typeof TENANT_EXPORT_VARIANTS)[number];

/** The parts of an export, in archive order, with the variants that hold them. */
export const TENANT_EXPORT_PARTS = [
    { name: "configuration", file: "configuration.json", variants: ["full"] },
    { name: "sessions", file: "sessions.jsonl", variants: ["full"] },
    { name: "session-logs", file: "session-logs.jsonl", variants: ["full"] },
    { name: "evidence", file: "evidence.jsonl", variants: ["full"] },
    {
        name: "deferred-transactions",
        file: "deferred-transactions.jsonl",
        variants: ["full"],
    },
    { name: "webhook-events", file: "webhook-events.jsonl", variants: ["full"] },
    {
        name: "legal-holds",
        file: "legal-holds.jsonl",
        variants: ["full", "audit"],
    },
    { name: "status-lists", file: "status-lists.jsonl", variants: ["full"] },
    {
        name: "status-entries",
        file: "status-entries.jsonl",
        variants: ["full"],
    },
    {
        name: "bulk-revocations",
        file: "bulk-revocations.jsonl",
        variants: ["full"],
    },
    { name: "wallet-units", file: "wallet-units.jsonl", variants: ["full"] },
    { name: "certificates", file: "certificates.jsonl", variants: ["full"] },
    {
        name: "credential-config-versions",
        file: "credential-config-versions.jsonl",
        variants: ["full"],
    },
    {
        name: "trust-list-versions",
        file: "trust-list-versions.jsonl",
        variants: ["full"],
    },
    { name: "events", file: "events.jsonl", variants: ["full", "audit"] },
    { name: "audit-log", file: "audit-log.jsonl", variants: ["full", "audit"] },
] as const satisfies readonly {
    name: string;
    file: string;
    variants: readonly TenantExportVariant[];
}[];

export type TenantExportPartName = (typeof TENANT_EXPORT_PARTS)[number]["name"];

/** The part names of a variant, in archive order. */
export function tenantExportPartsOf(
    variant: TenantExportVariant,
): (typeof TENANT_EXPORT_PARTS)[number][] {
    return TENANT_EXPORT_PARTS.filter((part) =>
        (part.variants as readonly string[]).includes(variant),
    );
}

/** One part as listed in the manifest. */
export interface TenantExportPart {
    name: string;
    /** Path of the file in the archive. */
    file: string;
    /**
     * Records in the file: lines of a JSON Lines file, without the manifest
     * line of `events.jsonl`; the documents of `configuration.json`.
     */
    count: number;
    /** Size of the uncompressed file. */
    bytes: number;
    /** Lowercase hex SHA-256 of the uncompressed file. */
    sha256: string;
}

/** `manifest.json`, the last file of the archive. */
export interface TenantExportManifest {
    format: typeof TENANT_EXPORT_FORMAT;
    tenantId: string;
    variant: TenantExportVariant;
    /** Version of the EUDIPLO instance that wrote the export. */
    instanceVersion: string;
    /** When the export started and when its last part was read. */
    generatedAt: string;
    completedAt: string;
    hashAlgorithm: "sha-256";
    /** Last sequence and chain head of the exported event register. */
    eventRegister: { lastSequence: number | null; headHash: string | null };
    parts: TenantExportPart[];
}

/** What the writer needs for a part: its name, file and content. */
export interface TenantExportPartSource {
    name: string;
    file: string;
    /** UTF-8 text, written as it comes. JSON Lines parts end each line in `\n`. */
    content: AsyncIterable<string>;
    /** The record count, asked after the content; by default the lines. */
    count?: () => number;
}

/** The manifest members that are not computed from the parts. */
export type TenantExportHeader = Omit<
    TenantExportManifest,
    "format" | "hashAlgorithm" | "parts" | "completedAt"
>;

/**
 * Writes the archive as chunks: each part as it is read, then the manifest.
 * Nothing but the chunk at hand is kept in memory. `header` is asked once
 * every part is written.
 */
export async function* writeTenantExport(
    parts: Iterable<TenantExportPartSource>,
    header: () => TenantExportHeader,
    now: () => Date = () => new Date(),
): AsyncGenerator<Uint8Array> {
    const zip = new ZipStreamWriter(now());
    const listed: TenantExportPart[] = [];
    for (const part of parts) {
        const hash = createHash("sha256");
        let bytes = 0;
        let lines = 0;
        const { header: entryHeader, writer } = zip.entry(part.file);
        yield entryHeader;
        for await (const text of part.content) {
            if (!text) continue;
            const data = Buffer.from(text, "utf8");
            hash.update(data);
            bytes += data.length;
            lines += countNewlines(data);
            yield* writer.write(data);
        }
        yield* writer.end();
        listed.push({
            name: part.name,
            file: part.file,
            count: part.count?.() ?? lines,
            bytes,
            sha256: hash.digest("hex"),
        });
    }
    const manifest: TenantExportManifest = {
        format: TENANT_EXPORT_FORMAT,
        ...header(),
        completedAt: now().toISOString(),
        hashAlgorithm: "sha-256",
        parts: listed,
    };
    const { header: manifestHeader, writer } = zip.entry(
        TENANT_EXPORT_MANIFEST_FILE,
    );
    yield manifestHeader;
    yield* writer.write(
        Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
    );
    yield* writer.end();
    yield zip.finish();
}

function countNewlines(data: Uint8Array): number {
    let count = 0;
    for (const byte of data) if (byte === 0x0a) count++;
    return count;
}

/** The result of checking one part against the manifest. */
export interface TenantExportPartCheck {
    name: string;
    file: string;
    valid: boolean;
    /** What disagrees, such as `sha256` or `count`; empty when valid. */
    problems: string[];
}

export interface TenantExportCheck {
    valid: boolean;
    manifest: TenantExportManifest | null;
    /** Lowercase hex SHA-256 of `manifest.json`, to compare with a copy kept apart. */
    manifestSha256: string | null;
    parts: TenantExportPartCheck[];
    /** Problems of the archive as a whole, such as a file no part lists. */
    problems: string[];
    /** The hash chain check of `events.jsonl`, when the export has it. */
    events: (EventExportCheck & { manifest: EventExportManifest | null }) | null;
}

/** Largest `configuration.json` and `manifest.json` the verifier reads. */
const MAX_JSON_FILE_BYTES = 256 * 1024 * 1024;

/** Longest line of `events.jsonl` the verifier reads. */
const MAX_EVENT_LINE_CHARACTERS = 16 * 1024 * 1024;

/**
 * Check an export file offline: every part the manifest lists must be in
 * the archive with the listed size, SHA-256 digest and record count, no
 * other file may be in it, and the event register part must form a hash
 * chain that matches its own manifest. With `expectedManifestSha256`, the
 * manifest must also be the one whose digest was kept apart.
 */
export async function verifyTenantExportFile(
    path: string,
    options: { expectedManifestSha256?: string } = {},
): Promise<TenantExportCheck> {
    const result: TenantExportCheck = {
        valid: false,
        manifest: null,
        manifestSha256: null,
        parts: [],
        problems: [],
        events: null,
    };
    let reader: ZipFileReader;
    try {
        reader = await ZipFileReader.open(path);
    } catch (error) {
        if (!(error instanceof ZipFormatError)) throw error;
        result.problems.push(`not a readable ZIP archive: ${error.message}`);
        return result;
    }
    try {
        await check(reader, result, options);
    } catch (error) {
        if (!(error instanceof ZipFormatError)) throw error;
        result.problems.push(`archive: ${error.message}`);
    } finally {
        await reader.close();
    }
    result.valid =
        result.problems.length === 0 &&
        result.parts.every((part) => part.valid);
    return result;
}

async function check(
    reader: ZipFileReader,
    result: TenantExportCheck,
    options: { expectedManifestSha256?: string },
): Promise<void> {
    const byName = new Map<string, ZipEntry>();
    for (const entry of reader.entries) {
        if (byName.has(entry.name))
            result.problems.push(`${entry.name}: listed twice in the archive`);
        byName.set(entry.name, entry);
    }
    const manifestEntry = byName.get(TENANT_EXPORT_MANIFEST_FILE);
    if (!manifestEntry) {
        result.problems.push(`${TENANT_EXPORT_MANIFEST_FILE} is missing`);
        return;
    }
    const manifestFile = await readEntry(reader, manifestEntry, {
        keepText: true,
    });
    result.manifestSha256 = manifestFile.sha256;
    if (manifestFile.problems.length) {
        result.problems.push(
            ...manifestFile.problems.map(
                (problem) => `${TENANT_EXPORT_MANIFEST_FILE}: ${problem}`,
            ),
        );
        return;
    }
    if (
        options.expectedManifestSha256 &&
        options.expectedManifestSha256.toLowerCase() !== manifestFile.sha256
    ) {
        result.problems.push(
            `${TENANT_EXPORT_MANIFEST_FILE}: digest differs from the expected one`,
        );
    }
    const manifest = parseManifest(manifestFile.text ?? "");
    if (!manifest) {
        result.problems.push(
            `${TENANT_EXPORT_MANIFEST_FILE} is not a ${TENANT_EXPORT_FORMAT} manifest`,
        );
        return;
    }
    result.manifest = manifest;

    const listed = new Set<string>([TENANT_EXPORT_MANIFEST_FILE]);
    for (const part of manifest.parts) {
        listed.add(part.file);
        const partCheck: TenantExportPartCheck = {
            name: part.name,
            file: part.file,
            valid: false,
            problems: [],
        };
        result.parts.push(partCheck);
        const entry = byName.get(part.file);
        if (!entry) {
            partCheck.problems.push("missing");
            continue;
        }
        const isEvents = part.name === "events";
        const isConfiguration = part.name === "configuration";
        const read = await readEntry(reader, entry, {
            keepText: isConfiguration,
            events: isEvents,
        });
        partCheck.problems.push(...read.problems);
        if (read.bytes !== part.bytes) partCheck.problems.push("bytes");
        if (read.sha256 !== part.sha256) partCheck.problems.push("sha256");
        let count = read.lines;
        if (isEvents) {
            result.events = read.events ?? null;
            count = Math.max(read.lines - 1, 0);
            if (!read.events?.valid)
                partCheck.problems.push("event register chain");
            else if (
                read.events.manifest?.tenantId !== manifest.tenantId ||
                read.events.manifest?.headHash !==
                    manifest.eventRegister.headHash ||
                read.events.manifest?.lastSequence !==
                    manifest.eventRegister.lastSequence
            )
                partCheck.problems.push("eventRegister");
        }
        if (isConfiguration) count = documentCount(read.text) ?? -1;
        if (count !== part.count) partCheck.problems.push("count");
        partCheck.valid = partCheck.problems.length === 0;
    }
    for (const name of byName.keys()) {
        if (!listed.has(name))
            result.problems.push(`${name}: not listed in the manifest`);
    }
    // A manifest rewritten to drop a part together with its file still
    // names a variant, which says which parts it must have.
    const names = new Set(manifest.parts.map((part) => part.name));
    const variantParts = (TENANT_EXPORT_VARIANTS as readonly string[]).includes(
        manifest.variant,
    )
        ? tenantExportPartsOf(manifest.variant)
        : [];
    if (variantParts.length === 0)
        result.problems.push(`unknown variant ${String(manifest.variant)}`);
    for (const part of variantParts) {
        if (!names.has(part.name))
            result.problems.push(
                `part ${part.name} of the ${manifest.variant} variant is not listed in the manifest`,
            );
    }
}

function parseManifest(text: string): TenantExportManifest | null {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    const manifest = value as Partial<TenantExportManifest>;
    if (
        manifest?.format !== TENANT_EXPORT_FORMAT ||
        typeof manifest.tenantId !== "string" ||
        !Array.isArray(manifest.parts) ||
        typeof manifest.eventRegister !== "object" ||
        manifest.eventRegister === null
    )
        return null;
    const wellFormed = manifest.parts.every(
        (part) =>
            typeof part?.name === "string" &&
            typeof part.file === "string" &&
            typeof part.count === "number" &&
            typeof part.bytes === "number" &&
            typeof part.sha256 === "string",
    );
    return wellFormed ? (manifest as TenantExportManifest) : null;
}

function documentCount(text: string | undefined): number | undefined {
    try {
        const bundle = JSON.parse(text ?? "") as { documents?: unknown };
        return Array.isArray(bundle?.documents)
            ? bundle.documents.length
            : undefined;
    } catch {
        return undefined;
    }
}

interface ReadEntry {
    sha256: string;
    bytes: number;
    lines: number;
    text?: string;
    events?: EventExportCheck & { manifest: EventExportManifest | null };
    problems: string[];
}

/**
 * Streams one entry: digest, size, line count and CRC, and with `events`
 * the hash chain check of its lines.
 */
async function readEntry(
    reader: ZipFileReader,
    entry: ZipEntry,
    options: { keepText?: boolean; events?: boolean },
): Promise<ReadEntry> {
    const read: ReadEntry = {
        sha256: "",
        bytes: 0,
        lines: 0,
        problems: [],
    };
    const hash = createHash("sha256");
    const textChunks: Buffer[] = [];
    let crc = 0;
    let stream: Readable;
    try {
        stream = await reader.content(entry);
    } catch (error) {
        if (!(error instanceof ZipFormatError)) throw error;
        read.problems.push(error.message);
        read.sha256 = hash.digest("hex");
        return read;
    }
    const decoder = new TextDecoder("utf-8");
    let partial = "";
    async function* chunks(): AsyncGenerator<string> {
        for await (const chunk of stream as AsyncIterable<Buffer>) {
            hash.update(chunk);
            crc = crc32(chunk, crc);
            read.bytes += chunk.length;
            for (const byte of chunk) if (byte === 0x0a) read.lines++;
            if (options.keepText) {
                if (read.bytes > MAX_JSON_FILE_BYTES)
                    throw new ZipFormatError(
                        `${entry.name} is larger than ${MAX_JSON_FILE_BYTES} bytes`,
                    );
                textChunks.push(chunk);
            }
            if (options.events) {
                const decoded = decoder.decode(chunk, { stream: true });
                const end = decoded.lastIndexOf("\n");
                if (end >= 0) {
                    const complete = partial + decoded.slice(0, end);
                    partial = decoded.slice(end + 1);
                    yield* complete.split("\n");
                } else {
                    partial += decoded;
                }
                if (partial.length > MAX_EVENT_LINE_CHARACTERS)
                    throw new ZipFormatError(
                        `${entry.name} has a line longer than ${MAX_EVENT_LINE_CHARACTERS} characters`,
                    );
            }
        }
        if (options.events) {
            const rest = partial + decoder.decode();
            if (rest) yield rest;
        }
    }
    const iterator = chunks();
    try {
        if (options.events) {
            // The chain check may stop at the first problem; the digest still
            // needs the whole file, so its early return must not close the
            // iterator.
            read.events = await verifyEventExport({
                [Symbol.asyncIterator]: () => ({
                    next: () => iterator.next(),
                }),
            });
        }
        while (!(await iterator.next()).done) {
            // drain
        }
    } catch (error) {
        if (error instanceof ZipFormatError) read.problems.push(error.message);
        else
            read.problems.push(
                `cannot be decompressed: ${error instanceof Error ? error.message : String(error)}`,
            );
    }
    read.sha256 = hash.digest("hex");
    if (read.problems.length === 0) {
        if (read.bytes !== entry.size) read.problems.push("size in archive");
        if (crc >>> 0 !== entry.crc) read.problems.push("crc32");
    }
    if (options.keepText)
        read.text = Buffer.concat(textChunks).toString("utf8");
    return read;
}
