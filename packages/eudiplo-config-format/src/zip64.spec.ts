import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ZipFileReader, ZipFormatError } from "./zip64.js";

let directory: string;

beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "zip64-"));
});

afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
});

async function file(name: string, bytes: Uint8Array): Promise<string> {
    const path = join(directory, name);
    await writeFile(path, bytes);
    return path;
}

async function text(reader: ZipFileReader, name: string): Promise<string> {
    const entry = reader.entries.find((candidate) => candidate.name === name)!;
    const chunks: Buffer[] = [];
    for await (const chunk of await reader.content(entry))
        chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8");
}

describe("ZipFileReader", () => {
    test("reads a plain ZIP archive with stored and deflated entries", async () => {
        const path = await file(
            "plain.zip",
            zipSync({
                "stored.txt": [strToU8("as is"), { level: 0 }],
                "deflated.txt": [strToU8("x".repeat(1000)), { level: 9 }],
                "empty.txt": [new Uint8Array(0), { level: 0 }],
            }),
        );
        const reader = await ZipFileReader.open(path);
        try {
            expect(reader.entries.map((entry) => entry.name)).toEqual([
                "stored.txt",
                "deflated.txt",
                "empty.txt",
            ]);
            expect(reader.entries[0].method).toBe(0);
            expect(await text(reader, "stored.txt")).toBe("as is");
            expect(await text(reader, "deflated.txt")).toBe("x".repeat(1000));
            expect(await text(reader, "empty.txt")).toBe("");
        } finally {
            await reader.close();
        }
    });

    test("refuses a file without an end of central directory", async () => {
        const path = await file("none.zip", strToU8("not a zip archive at all"));
        await expect(ZipFileReader.open(path)).rejects.toBeInstanceOf(
            ZipFormatError,
        );
    });

    test("refuses a central directory that ends after the file", async () => {
        const archive = zipSync({ "a.txt": strToU8("a") });
        const end = archive.length - 22;
        // Central directory offset far beyond the end.
        new DataView(archive.buffer).setUint32(end + 16, 0x7fffffff, true);
        const path = await file("beyond.zip", archive);
        await expect(ZipFileReader.open(path)).rejects.toThrow(
            /central directory ends after the file/,
        );
    });

    test("refuses a ZIP64 end record without its locator", async () => {
        const archive = zipSync({ "a.txt": strToU8("a") });
        const end = archive.length - 22;
        // Entry count 0xFFFF asks for the ZIP64 record, which is absent.
        new DataView(archive.buffer).setUint16(end + 10, 0xffff, true);
        const path = await file("no-locator.zip", archive);
        await expect(ZipFileReader.open(path)).rejects.toThrow(
            /ZIP64 locator missing/,
        );
    });

    test("refuses an unsupported compression method when read", async () => {
        const archive = zipSync({ "a.txt": [strToU8("a"), { level: 0 }] });
        const view = new DataView(archive.buffer);
        const end = archive.length - 22;
        const central = view.getUint32(end + 16, true);
        view.setUint16(central + 10, 12, true); // bzip2
        const path = await file("bzip2.zip", archive);
        const reader = await ZipFileReader.open(path);
        try {
            await expect(reader.content(reader.entries[0])).rejects.toThrow(
                /compression method 12/,
            );
        } finally {
            await reader.close();
        }
    });

    test("refuses more entries than the reader accepts", async () => {
        const archive = zipSync({ "a.txt": strToU8("a") });
        const end = archive.length - 22;
        // 0xFFFE entries, more than the cap of 10,000.
        new DataView(archive.buffer).setUint16(end + 10, 0xfffe, true);
        const path = await file("many.zip", archive);
        await expect(ZipFileReader.open(path)).rejects.toThrow(
            /More than 10000 entries/,
        );
    });

    test("refuses an entry whose local header is missing", async () => {
        const archive = zipSync({ "a.txt": [strToU8("a"), { level: 0 }] });
        // Overwrite the local header signature at offset 0.
        archive[0] = 0;
        const path = await file("no-local.zip", archive);
        const reader = await ZipFileReader.open(path);
        try {
            await expect(reader.content(reader.entries[0])).rejects.toThrow(
                /No local header/,
            );
        } finally {
            await reader.close();
        }
    });
});
