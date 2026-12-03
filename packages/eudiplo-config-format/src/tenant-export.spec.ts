import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
    computeEventHash,
    EVENT_REGISTER_FORMAT,
    type EventExportManifest,
    GENESIS_HASH,
    type RegisterEvent,
} from "./event-register.js";
import {
    TENANT_EXPORT_FORMAT,
    TENANT_EXPORT_MANIFEST_FILE,
    type TenantExportManifest,
    type TenantExportPartSource,
    tenantExportPartsOf,
    verifyTenantExportFile,
    writeTenantExport,
} from "./tenant-export.js";
import { ZipFileReader, ZipStreamWriter } from "./zip64.js";

let directory: string;

beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "tenant-export-"));
});

afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
});

async function events(count: number): Promise<RegisterEvent[]> {
    const list: RegisterEvent[] = [];
    let prevHash = GENESIS_HASH;
    for (let sequence = 1; sequence <= count; sequence++) {
        const event = {
            eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
            tenantId: "t1",
            sequence,
            timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString(),
            sessionId: null,
            reference: null,
            type: "offer.created",
            outcome: "success" as const,
            reason: null,
            details: null,
            prevHash,
        };
        const hash = await computeEventHash(event);
        list.push({ ...event, hash });
        prevHash = hash;
    }
    return list;
}

function eventLines(list: RegisterEvent[]): string[] {
    const manifest: EventExportManifest = {
        format: EVENT_REGISTER_FORMAT,
        tenantId: "t1",
        from: null,
        to: null,
        generatedAt: "2026-01-02T00:00:00.000Z",
        hashAlgorithm: "sha-256",
        canonicalization: "RFC8785",
        count: list.length,
        firstSequence: list[0]?.sequence ?? null,
        lastSequence: list.at(-1)?.sequence ?? null,
        firstPrevHash: list[0]?.prevHash ?? null,
        headHash: list.at(-1)?.hash ?? null,
    };
    return [manifest, ...list].map((line) => `${JSON.stringify(line)}\n`);
}

async function* from(lines: string[]): AsyncGenerator<string> {
    yield* lines;
}

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<Buffer> {
    const parts: Uint8Array[] = [];
    for await (const chunk of chunks) parts.push(chunk);
    return Buffer.concat(parts);
}

async function exportFile(
    name: string,
    eventCount = 3,
): Promise<{ path: string; archive: Buffer }> {
    const list = await events(eventCount);
    let eventsSeen = 0;
    const sessions = Array.from(
        { length: 1500 },
        (_, i) => `${JSON.stringify({ id: `s${i}`, claims: { n: i } })}\n`,
    );
    const parts: TenantExportPartSource[] = [
        {
            name: "configuration",
            file: "configuration.json",
            content: from([
                JSON.stringify({ documents: [{ a: 1 }, { b: 2 }] }),
            ]),
            count: () => 2,
        },
        { name: "sessions", file: "sessions.jsonl", content: from(sessions) },
        { name: "audit-log", file: "audit-log.jsonl", content: from([]) },
        {
            name: "events",
            file: "events.jsonl",
            content: (async function* () {
                for (const line of eventLines(list)) {
                    eventsSeen++;
                    yield line;
                }
            })(),
            count: () => eventsSeen - 1,
        },
    ];
    // The other parts of the full variant, empty.
    for (const part of tenantExportPartsOf("full"))
        if (!parts.some((source) => source.name === part.name))
            parts.push({ name: part.name, file: part.file, content: from([]) });
    const archive = await collect(
        writeTenantExport(parts, () => ({
            tenantId: "t1",
            variant: "full",
            instanceVersion: "11.0.0",
            generatedAt: "2026-01-02T00:00:00.000Z",
            eventRegister: {
                lastSequence: list.at(-1)?.sequence ?? null,
                headHash: list.at(-1)?.hash ?? null,
            },
        })),
    );
    const path = join(directory, name);
    await writeFile(path, archive);
    return { path, archive };
}

/** Writes an archive with the given files, as they are. */
async function zipOf(
    name: string,
    files: [string, string | Uint8Array][],
): Promise<string> {
    const zip = new ZipStreamWriter();
    const chunks: Uint8Array[] = [];
    for (const [file, content] of files) {
        const { header, writer } = zip.entry(file);
        chunks.push(
            header,
            ...writer.write(
                typeof content === "string" ? Buffer.from(content) : content,
            ),
            ...writer.end(),
        );
    }
    chunks.push(zip.finish());
    const path = join(directory, name);
    await writeFile(path, Buffer.concat(chunks));
    return path;
}

async function filesOf(path: string): Promise<Map<string, Buffer>> {
    const reader = await ZipFileReader.open(path);
    const files = new Map<string, Buffer>();
    try {
        for (const entry of reader.entries) {
            const chunks: Buffer[] = [];
            for await (const chunk of await reader.content(entry))
                chunks.push(chunk as Buffer);
            files.set(entry.name, Buffer.concat(chunks));
        }
    } finally {
        await reader.close();
    }
    return files;
}

describe("tenant export", () => {
    test("lists each part with count, size and digest, and verifies", async () => {
        const { path } = await exportFile("valid.zip");
        const result = await verifyTenantExportFile(path);

        expect(result.problems).toEqual([]);
        expect(result.valid).toBe(true);
        const manifest = result.manifest as TenantExportManifest;
        expect(manifest.format).toBe(TENANT_EXPORT_FORMAT);
        expect(manifest.instanceVersion).toBe("11.0.0");
        expect(manifest.parts).toHaveLength(16);
        expect(
            manifest.parts.slice(0, 4).map(({ name, count }) => [name, count]),
        ).toEqual([
            ["configuration", 2],
            ["sessions", 1500],
            ["audit-log", 0],
            ["events", 3],
        ]);
        expect(manifest.parts.every((part) => /^[0-9a-f]{64}$/.test(part.sha256))).toBe(true);
        expect(result.events?.valid).toBe(true);
        expect(result.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
    });

    test("is a standard ZIP archive other tools read", async () => {
        const { path, archive } = await exportFile("standard.zip");
        const files = unzipSync(new Uint8Array(archive));
        expect(Object.keys(files).slice(0, 4)).toEqual([
            "configuration.json",
            "sessions.jsonl",
            "audit-log.jsonl",
            "events.jsonl",
        ]);
        expect(Object.keys(files).at(-1)).toBe(TENANT_EXPORT_MANIFEST_FILE);
        const read = await filesOf(path);
        expect(read.get("sessions.jsonl")).toEqual(
            Buffer.from(files["sessions.jsonl"]),
        );
    });

    test("accepts the manifest digest kept apart and refuses another", async () => {
        const { path } = await exportFile("anchored.zip");
        const { manifestSha256 } = await verifyTenantExportFile(path);

        expect(
            (await verifyTenantExportFile(path, {
                expectedManifestSha256: manifestSha256!,
            })).valid,
        ).toBe(true);
        const other = await verifyTenantExportFile(path, {
            expectedManifestSha256: "0".repeat(64),
        });
        expect(other.valid).toBe(false);
        expect(other.problems).toEqual([
            "manifest.json: digest differs from the expected one",
        ]);
    });

    test("detects a changed part", async () => {
        const { path } = await exportFile("source.zip");
        const files = await filesOf(path);
        const sessions = files
            .get("sessions.jsonl")!
            .toString()
            .replace('"n":7}', '"n":8}');
        const tampered = await zipOf(
            "tampered.zip",
            [...files].map(([name, content]) => [
                name,
                name === "sessions.jsonl" ? sessions : content,
            ]),
        );

        const result = await verifyTenantExportFile(tampered);

        expect(result.valid).toBe(false);
        expect(result.parts.find((part) => part.name === "sessions")).toEqual({
            name: "sessions",
            file: "sessions.jsonl",
            valid: false,
            problems: ["sha256"],
        });
    });

    test("detects a removed record and a removed part", async () => {
        const { path } = await exportFile("source-2.zip");
        const files = await filesOf(path);
        const shorter = files
            .get("sessions.jsonl")!
            .toString()
            .split("\n")
            .slice(1)
            .join("\n");
        const tampered = await zipOf(
            "removed.zip",
            [...files]
                .filter(([name]) => name !== "configuration.json")
                .map(([name, content]) => [
                    name,
                    name === "sessions.jsonl" ? shorter : content,
                ]),
        );

        const result = await verifyTenantExportFile(tampered);

        expect(result.valid).toBe(false);
        expect(
            result.parts
                .filter(({ problems }) => problems.length > 0)
                .map(({ name, problems }) => [name, problems]),
        ).toEqual([
            ["configuration", ["missing"]],
            ["sessions", ["bytes", "sha256", "count"]],
        ]);
    });

    test("detects a file the manifest does not list", async () => {
        const { path } = await exportFile("source-3.zip");
        const files = await filesOf(path);
        const tampered = await zipOf("extra.zip", [
            ...files,
            ["notes.txt", "added later"],
        ]);

        const result = await verifyTenantExportFile(tampered);

        expect(result.valid).toBe(false);
        expect(result.problems).toEqual([
            "notes.txt: not listed in the manifest",
        ]);
    });

    test("detects a broken event register chain even when the digest is updated", async () => {
        const { path } = await exportFile("source-4.zip");
        const files = await filesOf(path);
        const lines = files.get("events.jsonl")!.toString().split("\n");
        const event = JSON.parse(lines[2]) as RegisterEvent;
        lines[2] = JSON.stringify({ ...event, type: "credential.signed" });
        const eventsFile = lines.join("\n");
        const manifest = JSON.parse(
            files.get(TENANT_EXPORT_MANIFEST_FILE)!.toString(),
        ) as TenantExportManifest;
        const { createHash } = await import("node:crypto");
        for (const part of manifest.parts) {
            if (part.name !== "events") continue;
            part.sha256 = createHash("sha256").update(eventsFile).digest("hex");
            part.bytes = Buffer.byteLength(eventsFile);
        }
        const tampered = await zipOf(
            "chain.zip",
            [...files].map(([name, content]) => [
                name,
                name === "events.jsonl"
                    ? eventsFile
                    : name === TENANT_EXPORT_MANIFEST_FILE
                      ? JSON.stringify(manifest)
                      : content,
            ]),
        );

        const result = await verifyTenantExportFile(tampered);

        expect(result.valid).toBe(false);
        expect(result.events?.chain.error?.problem).toBe("hash_mismatch");
        expect(
            result.parts.find((part) => part.name === "events")?.problems,
        ).toEqual(["event register chain"]);
    });

    test("reports corrupted bytes instead of throwing", async () => {
        const { path: source, archive } = await exportFile("source-5.zip");
        const reader = await ZipFileReader.open(source);
        const sessions = reader.entries.find(
            (entry) => entry.name === "sessions.jsonl",
        )!;
        await reader.close();
        const corrupted = Buffer.from(archive);
        // Inside the compressed data of sessions.jsonl.
        corrupted[sessions.localHeaderOffset + 30 + 14 + 20 + 200] ^= 0xff;
        const path = join(directory, "corrupted.zip");
        await writeFile(path, corrupted);

        const result = await verifyTenantExportFile(path);

        expect(result.valid).toBe(false);
        expect(
            result.parts.find((part) => part.name === "sessions")?.valid,
        ).toBe(false);
    });

    test("reports a file that is not a ZIP archive", async () => {
        const path = join(directory, "plain.txt");
        await writeFile(path, "not an archive");

        const result = await verifyTenantExportFile(path);

        expect(result).toMatchObject({
            valid: false,
            manifest: null,
            problems: [expect.stringMatching(/^not a readable ZIP archive/)],
        });
    });

    test("names the parts of each variant", () => {
        expect(tenantExportPartsOf("audit").map((part) => part.name)).toEqual([
            "legal-holds",
            "events",
            "audit-log",
        ]);
        expect(tenantExportPartsOf("full")).toHaveLength(16);
    });

    test("verifies an export with an empty event register", async () => {
        const { path } = await exportFile("bytes.zip", 0);
        const raw = await readFile(path);
        expect(raw.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
        expect((await verifyTenantExportFile(path)).valid).toBe(true);
    });

    test("detects an event register that is not the one the manifest names", async () => {
        const { path } = await exportFile("source-6.zip");
        const files = await filesOf(path);
        const manifest = JSON.parse(
            files.get(TENANT_EXPORT_MANIFEST_FILE)!.toString(),
        ) as TenantExportManifest;
        manifest.eventRegister.headHash = "f".repeat(64);
        const tampered = await zipOf(
            "register.zip",
            [...files].map(([name, content]) => [
                name,
                name === TENANT_EXPORT_MANIFEST_FILE
                    ? JSON.stringify(manifest)
                    : content,
            ]),
        );

        const result = await verifyTenantExportFile(tampered);

        expect(result.valid).toBe(false);
        expect(
            result.parts.find((part) => part.name === "events")?.problems,
        ).toEqual(["eventRegister"]);
    });

    test("detects a configuration whose documents do not match the count", async () => {
        const { path } = await exportFile("source-7.zip");
        const files = await filesOf(path);
        const configuration = JSON.stringify({ documents: [{ a: 1 }] });
        const manifest = JSON.parse(
            files.get(TENANT_EXPORT_MANIFEST_FILE)!.toString(),
        ) as TenantExportManifest;
        const { createHash } = await import("node:crypto");
        for (const part of manifest.parts) {
            if (part.name !== "configuration") continue;
            part.sha256 = createHash("sha256").update(configuration).digest("hex");
            part.bytes = Buffer.byteLength(configuration);
        }
        const tampered = await zipOf(
            "configuration.zip",
            [...files].map(([name, content]) => [
                name,
                name === "configuration.json"
                    ? configuration
                    : name === TENANT_EXPORT_MANIFEST_FILE
                      ? JSON.stringify(manifest)
                      : content,
            ]),
        );

        const result = await verifyTenantExportFile(tampered);

        expect(
            result.parts.find((part) => part.name === "configuration")?.problems,
        ).toEqual(["count"]);
    });

    test("reports a malformed manifest and a file listed twice", async () => {
        const malformed = await zipOf("malformed.zip", [
            [TENANT_EXPORT_MANIFEST_FILE, '{"format":"something-else"}'],
        ]);
        expect((await verifyTenantExportFile(malformed)).problems).toEqual([
            `${TENANT_EXPORT_MANIFEST_FILE} is not a ${TENANT_EXPORT_FORMAT} manifest`,
        ]);

        const missing = await zipOf("no-manifest.zip", [["a.jsonl", ""]]);
        expect((await verifyTenantExportFile(missing)).problems).toEqual([
            `${TENANT_EXPORT_MANIFEST_FILE} is missing`,
        ]);

        const { path } = await exportFile("source-8.zip");
        const files = await filesOf(path);
        const twice = await zipOf("twice.zip", [
            ["sessions.jsonl", "{}\n"],
            ...files,
        ]);
        const result = await verifyTenantExportFile(twice);
        expect(result.valid).toBe(false);
        expect(result.problems).toContain(
            "sessions.jsonl: listed twice in the archive",
        );
    });

    test("fails a part with an overlong event line instead of buffering it", async () => {
        const { path } = await exportFile("source-9.zip");
        const files = await filesOf(path);
        const huge = `{"x":"${"a".repeat(17 * 1024 * 1024)}`;
        const tampered = await zipOf(
            "long-line.zip",
            [...files].map(([name, content]) => [
                name,
                name === "events.jsonl" ? huge : content,
            ]),
        );

        const result = await verifyTenantExportFile(tampered);

        expect(
            result.parts.find((part) => part.name === "events")?.problems[0],
        ).toMatch(/line longer than/);
    }, 30_000);

    test("detects a part dropped from the manifest together with its file", async () => {
        const { path } = await exportFile("source-10.zip");
        const files = await filesOf(path);
        const manifest = JSON.parse(
            files.get(TENANT_EXPORT_MANIFEST_FILE)!.toString(),
        ) as TenantExportManifest;
        manifest.parts = manifest.parts.filter((part) => part.name !== "sessions");
        const tampered = await zipOf(
            "dropped.zip",
            [...files]
                .filter(([name]) => name !== "sessions.jsonl")
                .map(([name, content]) => [
                    name,
                    name === TENANT_EXPORT_MANIFEST_FILE
                        ? JSON.stringify(manifest)
                        : content,
                ]),
        );

        const result = await verifyTenantExportFile(tampered);

        expect(result.valid).toBe(false);
        expect(result.problems).toEqual([
            "part sessions of the full variant is not listed in the manifest",
        ]);
    });
});
