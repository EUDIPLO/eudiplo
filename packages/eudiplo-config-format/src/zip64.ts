// A streaming ZIP writer and a ZIP reader for files on disk, for archives
// that may exceed 4 GiB. Every entry is written in ZIP64 form with a data
// descriptor, so its size need not be known before its content is written,
// the way Python's zipfile writes a stream with `force_zip64`. Node only.
import type { FileHandle } from "node:fs/promises";
import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { createInflateRaw, crc32 } from "node:zlib";
import { Deflate } from "fflate";

const LOCAL_HEADER = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;
const CENTRAL_HEADER = 0x02014b50;
const ZIP64_END = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP64_EXTRA = 0x0001;
const VERSION = 45;
/** Bit 3: sizes and CRC in the data descriptor; bit 11: UTF-8 names. */
const FLAGS = 0x0808;
const DEFLATE = 8;
const STORED = 0;
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

/** Most entries and largest central directory the reader accepts. */
const MAX_ENTRIES = 10_000;
const MAX_CENTRAL_DIRECTORY_BYTES = 16 * 1024 * 1024;

interface WrittenEntry {
    name: Buffer;
    offset: number;
    crc: number;
    compressedSize: number;
    size: number;
}

/** MS-DOS time and date of `date`, in UTC. */
function dosDateTime(date: Date): { time: number; date: number } {
    const year = Math.max(date.getUTCFullYear(), 1980);
    return {
        time:
            (date.getUTCHours() << 11) |
            (date.getUTCMinutes() << 5) |
            Math.floor(date.getUTCSeconds() / 2),
        date:
            ((year - 1980) << 9) |
            ((date.getUTCMonth() + 1) << 5) |
            date.getUTCDate(),
    };
}

/**
 * Writes a ZIP archive as a sequence of chunks: call {@link entry} for each
 * file, write its content, end it, then {@link finish}. Only one entry is
 * open at a time; the writer keeps nothing of an entry's content.
 */
export class ZipStreamWriter {
    private offset = 0;
    private readonly entries: WrittenEntry[] = [];
    private readonly stamp: { time: number; date: number };
    private open = false;

    constructor(modified: Date = new Date()) {
        this.stamp = dosDateTime(modified);
    }

    /** Starts a deflated entry; returns its header chunk and a writer. */
    entry(name: string): { header: Uint8Array; writer: ZipEntryWriter } {
        if (this.open) throw new Error("The previous entry is still open");
        this.open = true;
        const encodedName = Buffer.from(name, "utf8");
        const header = Buffer.alloc(30 + encodedName.length + 20);
        header.writeUInt32LE(LOCAL_HEADER, 0);
        header.writeUInt16LE(VERSION, 4);
        header.writeUInt16LE(FLAGS, 6);
        header.writeUInt16LE(DEFLATE, 8);
        header.writeUInt16LE(this.stamp.time, 10);
        header.writeUInt16LE(this.stamp.date, 12);
        header.writeUInt32LE(0, 14);
        header.writeUInt32LE(MAX32, 18);
        header.writeUInt32LE(MAX32, 22);
        header.writeUInt16LE(encodedName.length, 26);
        header.writeUInt16LE(20, 28);
        encodedName.copy(header, 30);
        const extra = 30 + encodedName.length;
        header.writeUInt16LE(ZIP64_EXTRA, extra);
        header.writeUInt16LE(16, extra + 2);
        // Sizes are 0 here; the data descriptor carries them.
        const entryOffset = this.offset;
        this.offset += header.length;
        const writer = new ZipEntryWriter((result, descriptorLength) => {
            this.entries.push({
                name: encodedName,
                offset: entryOffset,
                ...result,
            });
            this.offset += result.compressedSize + descriptorLength;
            this.open = false;
        });
        return { header, writer };
    }

    /** The central directory and end records; the last chunk of the archive. */
    finish(): Uint8Array {
        if (this.open) throw new Error("An entry is still open");
        const centralStart = this.offset;
        const headers = this.entries.map((entry) => {
            const header = Buffer.alloc(46 + entry.name.length + 28);
            header.writeUInt32LE(CENTRAL_HEADER, 0);
            // Made by Unix (3), so the permissions below apply.
            header.writeUInt16LE((3 << 8) | VERSION, 4);
            header.writeUInt16LE(VERSION, 6);
            header.writeUInt16LE(FLAGS, 8);
            header.writeUInt16LE(DEFLATE, 10);
            header.writeUInt16LE(this.stamp.time, 12);
            header.writeUInt16LE(this.stamp.date, 14);
            header.writeUInt32LE(entry.crc, 16);
            header.writeUInt32LE(MAX32, 20);
            header.writeUInt32LE(MAX32, 24);
            header.writeUInt16LE(entry.name.length, 28);
            header.writeUInt16LE(28, 30);
            header.writeUInt32LE((0o100644 << 16) >>> 0, 38);
            header.writeUInt32LE(MAX32, 42);
            entry.name.copy(header, 46);
            const extra = 46 + entry.name.length;
            header.writeUInt16LE(ZIP64_EXTRA, extra);
            header.writeUInt16LE(24, extra + 2);
            header.writeBigUInt64LE(BigInt(entry.size), extra + 4);
            header.writeBigUInt64LE(BigInt(entry.compressedSize), extra + 12);
            header.writeBigUInt64LE(BigInt(entry.offset), extra + 20);
            return header;
        });
        const central = Buffer.concat(headers);
        const zip64EndOffset = centralStart + central.length;
        const end = Buffer.alloc(56 + 20 + 22);
        end.writeUInt32LE(ZIP64_END, 0);
        end.writeBigUInt64LE(44n, 4);
        end.writeUInt16LE((3 << 8) | VERSION, 12);
        end.writeUInt16LE(VERSION, 14);
        end.writeBigUInt64LE(BigInt(this.entries.length), 24);
        end.writeBigUInt64LE(BigInt(this.entries.length), 32);
        end.writeBigUInt64LE(BigInt(central.length), 40);
        end.writeBigUInt64LE(BigInt(centralStart), 48);
        end.writeUInt32LE(ZIP64_LOCATOR, 56);
        end.writeBigUInt64LE(BigInt(zip64EndOffset), 64);
        end.writeUInt32LE(1, 72);
        end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 76);
        end.writeUInt16LE(MAX16, 84);
        end.writeUInt16LE(MAX16, 86);
        end.writeUInt32LE(MAX32, 88);
        end.writeUInt32LE(MAX32, 92);
        return Buffer.concat([central, end]);
    }
}

/** The content of one entry: deflates what it is given, chunk by chunk. */
export class ZipEntryWriter {
    private crc = 0;
    private size = 0;
    private compressedSize = 0;
    private pending: Uint8Array[] = [];
    private readonly deflate = new Deflate({ level: 6 }, (chunk) => {
        this.compressedSize += chunk.length;
        this.pending.push(chunk);
    });

    constructor(
        private readonly done: (
            result: { crc: number; size: number; compressedSize: number },
            descriptorLength: number,
        ) => void,
    ) {}

    /** Adds content; returns the compressed chunks ready so far. */
    write(data: Uint8Array): Uint8Array[] {
        this.crc = crc32(data, this.crc);
        this.size += data.length;
        this.deflate.push(data);
        return this.take();
    }

    /** Ends the entry; returns the last compressed chunks and the descriptor. */
    end(): Uint8Array[] {
        this.deflate.push(new Uint8Array(0), true);
        const chunks = this.take();
        const descriptor = Buffer.alloc(24);
        descriptor.writeUInt32LE(DATA_DESCRIPTOR, 0);
        descriptor.writeUInt32LE(this.crc >>> 0, 4);
        descriptor.writeBigUInt64LE(BigInt(this.compressedSize), 8);
        descriptor.writeBigUInt64LE(BigInt(this.size), 16);
        this.done(
            {
                crc: this.crc >>> 0,
                size: this.size,
                compressedSize: this.compressedSize,
            },
            descriptor.length,
        );
        return [...chunks, descriptor];
    }

    private take(): Uint8Array[] {
        const chunks = this.pending;
        this.pending = [];
        return chunks;
    }
}

/** An entry of an archive read by {@link ZipFileReader}. */
export interface ZipEntry {
    name: string;
    method: number;
    crc: number;
    compressedSize: number;
    size: number;
    localHeaderOffset: number;
}

/** The archive is not a ZIP file this reader understands. */
export class ZipFormatError extends Error {}

function readUInt64(buffer: Buffer, offset: number): number {
    const value = buffer.readBigUInt64LE(offset);
    if (value > BigInt(Number.MAX_SAFE_INTEGER))
        throw new ZipFormatError("A size or offset is too large");
    return Number(value);
}

/**
 * Reads the entries of a ZIP file on disk, with or without ZIP64 records,
 * and streams their content without extracting anything to disk.
 */
export class ZipFileReader {
    private constructor(
        private readonly handle: FileHandle,
        private readonly fileSize: number,
        readonly entries: ZipEntry[],
    ) {}

    static async open(path: string): Promise<ZipFileReader> {
        const handle = await open(path, "r");
        try {
            const { size } = await handle.stat();
            const entries = await readCentralDirectory(handle, size);
            return new ZipFileReader(handle, size, entries);
        } catch (error) {
            await handle.close();
            throw error;
        }
    }

    /** The uncompressed content of `entry`. */
    async content(entry: ZipEntry): Promise<Readable> {
        const local = await readExactly(
            this.handle,
            entry.localHeaderOffset,
            30,
        );
        if (local.readUInt32LE(0) !== LOCAL_HEADER)
            throw new ZipFormatError(`No local header for ${entry.name}`);
        const start =
            entry.localHeaderOffset +
            30 +
            local.readUInt16LE(26) +
            local.readUInt16LE(28);
        if (start + entry.compressedSize > this.fileSize)
            throw new ZipFormatError(`${entry.name} ends after the file`);
        if (entry.compressedSize === 0) return Readable.from([]);
        const raw = this.handle.createReadStream({
            start,
            end: start + entry.compressedSize - 1,
            autoClose: false,
        });
        if (entry.method === STORED) return raw;
        if (entry.method !== DEFLATE)
            throw new ZipFormatError(
                `${entry.name} uses compression method ${entry.method}`,
            );
        const inflate = createInflateRaw();
        raw.on("error", (error) => inflate.destroy(error));
        return raw.pipe(inflate);
    }

    close(): Promise<void> {
        return this.handle.close();
    }
}

async function readExactly(
    handle: FileHandle,
    position: number,
    length: number,
): Promise<Buffer> {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    if (bytesRead !== length)
        throw new ZipFormatError("The file ends unexpectedly");
    return buffer;
}

async function readCentralDirectory(
    handle: FileHandle,
    fileSize: number,
): Promise<ZipEntry[]> {
    const tailLength = Math.min(fileSize, 22 + MAX16);
    if (tailLength < 22) throw new ZipFormatError("Not a ZIP file");
    const tail = await readExactly(
        handle,
        fileSize - tailLength,
        tailLength,
    );
    let endAt = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === END_OF_CENTRAL_DIRECTORY) {
            endAt = i;
            break;
        }
    }
    if (endAt < 0) throw new ZipFormatError("Not a ZIP file");
    let count = tail.readUInt16LE(endAt + 10);
    let centralSize = tail.readUInt32LE(endAt + 12);
    let centralOffset = tail.readUInt32LE(endAt + 16);
    const endPosition = fileSize - tailLength + endAt;
    if (
        (count === MAX16 || centralSize === MAX32 || centralOffset === MAX32) &&
        endPosition >= 20
    ) {
        const locator = await readExactly(handle, endPosition - 20, 20);
        if (locator.readUInt32LE(0) !== ZIP64_LOCATOR)
            throw new ZipFormatError("ZIP64 locator missing");
        const zip64 = await readExactly(handle, readUInt64(locator, 8), 56);
        if (zip64.readUInt32LE(0) !== ZIP64_END)
            throw new ZipFormatError("ZIP64 end record missing");
        count = readUInt64(zip64, 32);
        centralSize = readUInt64(zip64, 40);
        centralOffset = readUInt64(zip64, 48);
    }
    if (count > MAX_ENTRIES || centralSize > MAX_CENTRAL_DIRECTORY_BYTES)
        throw new ZipFormatError(
            `More than ${MAX_ENTRIES} entries or a central directory larger than ${MAX_CENTRAL_DIRECTORY_BYTES} bytes`,
        );
    if (centralOffset + centralSize > fileSize)
        throw new ZipFormatError("The central directory ends after the file");
    const central = await readExactly(handle, centralOffset, centralSize);
    const entries: ZipEntry[] = [];
    let at = 0;
    for (let n = 0; n < count; n++) {
        if (at + 46 > central.length || central.readUInt32LE(at) !== CENTRAL_HEADER)
            throw new ZipFormatError("Malformed central directory");
        const nameLength = central.readUInt16LE(at + 28);
        const extraLength = central.readUInt16LE(at + 30);
        const commentLength = central.readUInt16LE(at + 32);
        const next = at + 46 + nameLength + extraLength + commentLength;
        if (next > central.length)
            throw new ZipFormatError("Malformed central directory");
        let size = central.readUInt32LE(at + 24);
        let compressedSize = central.readUInt32LE(at + 20);
        let localHeaderOffset = central.readUInt32LE(at + 42);
        // ZIP64 extra: the 64-bit values of the fields set to 0xFFFFFFFF,
        // in this order.
        let extra = at + 46 + nameLength;
        const extraEnd = extra + extraLength;
        while (extra + 4 <= extraEnd) {
            const id = central.readUInt16LE(extra);
            const length = central.readUInt16LE(extra + 2);
            if (id === ZIP64_EXTRA) {
                let field = extra + 4;
                const take = (): number => {
                    if (field + 8 > extra + 4 + length)
                        throw new ZipFormatError("Malformed ZIP64 extra field");
                    const value = readUInt64(central, field);
                    field += 8;
                    return value;
                };
                if (size === MAX32) size = take();
                if (compressedSize === MAX32) compressedSize = take();
                if (localHeaderOffset === MAX32) localHeaderOffset = take();
            }
            extra += 4 + length;
        }
        entries.push({
            name: central.toString("utf8", at + 46, at + 46 + nameLength),
            method: central.readUInt16LE(at + 10),
            crc: central.readUInt32LE(at + 16),
            compressedSize,
            size,
            localHeaderOffset,
        });
        at = next;
    }
    return entries;
}
