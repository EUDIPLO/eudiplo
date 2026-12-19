import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateSync, gzipSync } from "node:zlib";
import { Logger } from "@nestjs/common";
import {
    CoseKey,
    IdentifierList,
    IdentifierListCwt,
    SignatureAlgorithm,
} from "@owf/mdoc";
import {
    StatusList,
    StatusListCbor,
    StatusListCwt,
} from "@owf/token-status-list";
import { base64url, exportJWK } from "jose";
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import { MAX_STATUS_LIST_CAPACITY } from "../shared/domain/status-list-capacity.js";
import { mdocContext } from "../verifier/presentations/mdoc-context.js";
import { OutboundUrlPolicyService } from "../webhook/outbound-url-policy.service.js";
import { MalformedStatusReferenceError } from "./domain/status-list-reference.js";
import { RevocationListUnavailableError } from "./revocation-policy.util.js";
import {
    InvalidStatusListTokenError,
    StatusListVerifierService,
} from "./status-list-verifier.service.js";
import { TrustFetchService } from "./trust-fetch.service.js";

const minute = 60_000;
const hour = 60 * minute;

/** The maps of a COSE_Sign1 that {@link withRepeatedKey} can change. */
type Sign1Map = "protected header" | "unprotected header" | "payload";

/**
 * Repeats every entry of one map of an encoded COSE_Sign1, without signing
 * it again: the service checks the map keys before the signature is
 * verified, and the decoder keeps the last entry, which has the same value.
 * The unprotected header is empty and gets kid (4) twice. Reads only the
 * shapes the tokens of these tests have.
 */
function withRepeatedKey(token: Uint8Array, part: Sign1Map): Uint8Array {
    expect([...token.subarray(0, 2)]).toEqual([0xd2, 0x84]);
    let offset = 2;
    const byteString = () => {
        const head = token[offset];
        const [length, headLength] =
            head < 0x58
                ? [head - 0x40, 1]
                : head === 0x58
                  ? [token[offset + 1], 2]
                  : [(token[offset + 1] << 8) | token[offset + 2], 3];
        const content = token.subarray(
            offset + headLength,
            offset + headLength + length,
        );
        offset += headLength + length;
        return content;
    };
    const encodeByteString = (content: Uint8Array) =>
        Buffer.concat([
            content.length < 24
                ? Buffer.from([0x40 + content.length])
                : content.length < 256
                  ? Buffer.from([0x58, content.length])
                  : Buffer.from([
                        0x59,
                        content.length >> 8,
                        content.length & 0xff,
                    ]),
            content,
        ]);
    const extend = (map: Uint8Array) => {
        const count = map[0] - 0xa0;
        // A map of fewer than 12 entries, whose head stays one byte.
        expect(count).toBeGreaterThanOrEqual(0);
        expect(count).toBeLessThan(12);
        return count === 0
            ? Buffer.from("a2044101044101", "hex")
            : Buffer.concat([
                  Buffer.from([0xa0 + 2 * count]),
                  map.subarray(1),
                  map.subarray(1),
              ]);
    };

    const protectedHeader = byteString();
    const unprotectedHeader = token.subarray(offset, offset + 1);
    expect(unprotectedHeader[0]).toBe(0xa0);
    offset += 1;
    const payload = byteString();
    const rest = token.subarray(offset);

    return new Uint8Array(
        Buffer.concat([
            token.subarray(0, 2),
            encodeByteString(
                part === "protected header"
                    ? extend(protectedHeader)
                    : protectedHeader,
            ),
            part === "unprotected header"
                ? extend(unprotectedHeader)
                : unprotectedHeader,
            encodeByteString(part === "payload" ? extend(payload) : payload),
            rest,
        ]),
    );
}

/**
 * The status list URIs come from presented credentials, so the caches are
 * bounded and a token's own ttl cannot keep it cached for longer than an
 * hour. Status lists are served from a local server on EUDIPLO's own
 * PUBLIC_URL, which the outbound URL policy exempts.
 */
describe("StatusListVerifierService cache", () => {
    let server: Server;
    let origin: string;
    let requests: string[];
    let tokens: Map<string, string | Uint8Array>;
    let signingJwk: Record<string, unknown>;

    beforeAll(async () => {
        server = createServer((request, response) => {
            const path = request.url ?? "";
            requests.push(path);
            const token = tokens.get(path) ?? jwt({});
            response.writeHead(200, {
                "content-type":
                    typeof token === "string"
                        ? "application/statuslist+jwt"
                        : "application/statuslist+cwt",
            });
            response.end(token);
        });
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve),
        );
        const { port } = server.address() as AddressInfo;
        origin = `http://127.0.0.1:${port}`;

        const keys = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
        );
        signingJwk = (await exportJWK(keys.privateKey)) as Record<
            string,
            unknown
        >;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(() => {
        requests = [];
        tokens = new Map();
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-10-05T12:00:00Z"));
        vi.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const service = () =>
        new StatusListVerifierService(
            new TrustFetchService(
                new OutboundUrlPolicyService({
                    get: vi.fn((_key: string, fallback?: unknown) => fallback),
                } as never),
                { publicUrl: origin },
            ),
        );

    const now = () => Math.floor(Date.now() / 1000);

    /** Status list JWT; the service does not verify its signature. */
    function jwt(
        claims: { ttl?: unknown; exp?: number; sub?: string },
        lst = deflateSync(new Uint8Array(1)),
    ): string {
        const encode = (value: unknown) =>
            base64url.encode(JSON.stringify(value));
        return [
            encode({ alg: "ES256", typ: "statuslist+jwt" }),
            encode({
                sub: "status-list",
                iat: now(),
                ...claims,
                status_list: { bits: 1, lst: base64url.encode(lst) },
            }),
            "c2ln",
        ].join(".");
    }

    async function cwt(
        claims: {
            ttl?: number;
            exp?: number;
        },
        statusList: StatusList | StatusListCbor = new StatusList(
            [0, 0, 0, 0, 0, 0, 0, 0],
            1,
        ),
    ): Promise<Uint8Array> {
        return new StatusListCwt({
            payload: {
                subject: "status-list",
                issuedAt: new Date(now() * 1000),
                expirationTime: claims.exp
                    ? new Date(claims.exp * 1000)
                    : undefined,
                timeToLive: claims.ttl,
                statusList,
            },
            protectedHeaders: new Map<number, unknown>([
                [1, SignatureAlgorithm.ES256],
            ]),
        }).signAndEncode(
            {
                signingKey: CoseKey.fromJwk(signingJwk),
                algorithm: SignatureAlgorithm.ES256,
            },
            { sign: mdocContext.cose.sign1.sign },
        );
    }

    const caches = [
        {
            name: "status list JWTs",
            token: (claims: { ttl?: number; exp?: number }) =>
                Promise.resolve(jwt(claims)),
            get: (statusLists: StatusListVerifierService, uri: string) =>
                statusLists.getStatusListJwt(uri, "tenant-a"),
        },
        {
            name: "status list CWTs",
            token: cwt,
            get: (statusLists: StatusListVerifierService, uri: string) =>
                statusLists.getStatusListCwt(uri, "tenant-a"),
        },
    ];

    describe.each(caches)("$name", ({ token, get }) => {
        it.each([
            {
                case: "for its ttl",
                claims: () => ({ ttl: 60 }),
                cachedFor: minute,
            },
            {
                case: "until its exp",
                claims: () => ({ ttl: 600, exp: now() + 120 }),
                cachedFor: 2 * minute,
            },
            {
                case: "for five minutes without a ttl",
                claims: () => ({}),
                cachedFor: 5 * minute,
            },
            {
                case: "for at most one hour, whatever its ttl",
                claims: () => ({ ttl: 30 * 24 * 3600, exp: now() + 31e5 }),
                cachedFor: hour,
            },
        ])("caches a token $case", async ({ claims, cachedFor }) => {
            const statusLists = service();
            const fetchedAt = Date.now();
            tokens.set("/list", await token(claims()));

            await get(statusLists, `${origin}/list`);
            vi.setSystemTime(fetchedAt + cachedFor - 1);
            await get(statusLists, `${origin}/list`);
            expect(requests).toEqual(["/list"]);

            vi.setSystemTime(fetchedAt + cachedFor);
            await get(statusLists, `${origin}/list`);
            expect(requests).toEqual(["/list", "/list"]);
        });

        it("does not report expired status lists", async () => {
            const statusLists = service();
            tokens.set("/short", await token({ ttl: 60 }));
            tokens.set("/long", await token({ ttl: 600 }));

            await get(statusLists, `${origin}/short`);
            await get(statusLists, `${origin}/long`);
            vi.setSystemTime(Date.now() + minute);

            expect(statusLists.getCacheStats().uris).toEqual([
                `${origin}/long`,
            ]);
        });
    });

    it.each([
        { case: 'a ttl of "300"', ttl: "300" },
        { case: "a ttl of -300", ttl: -300 },
        { case: "a ttl of 0", ttl: 0 },
    ])(
        "caches a status list JWT with $case for five minutes",
        async ({ ttl }) => {
            const statusLists = service();
            const fetchedAt = Date.now();
            tokens.set("/list", jwt({ ttl }));

            await statusLists.getStatusListJwt(`${origin}/list`, "tenant-a");
            vi.setSystemTime(fetchedAt + 5 * minute - 1);
            await statusLists.getStatusListJwt(`${origin}/list`, "tenant-a");
            expect(requests).toEqual(["/list"]);
            expect(statusLists.getCacheStats().uris).toEqual([
                `${origin}/list`,
            ]);

            vi.setSystemTime(fetchedAt + 5 * minute);
            await statusLists.getStatusListJwt(`${origin}/list`, "tenant-a");
            expect(requests).toEqual(["/list", "/list"]);
        },
    );

    describe("status list CWT size", () => {
        // @owf/mdoc reads these lists itself and turns every status into a
        // number, so they are refused above 1 MiB decompressed.
        const mebibyte = 1024 * 1024;
        const eightBitList = (statuses: number) =>
            new StatusList(new Array<number>(statuses).fill(0), 8);

        it("accepts the largest list EUDIPLO issues, at eight bits per status", async () => {
            const statusLists = service();
            tokens.set(
                "/max",
                await cwt({}, eightBitList(MAX_STATUS_LIST_CAPACITY)),
            );

            await expect(
                statusLists.getStatusListCwt(`${origin}/max`),
            ).resolves.toBeInstanceOf(Uint8Array);
        });

        it("accepts a list that decompresses to exactly 1 MiB", async () => {
            const statusLists = service();
            tokens.set("/mebibyte", await cwt({}, eightBitList(mebibyte)));

            await expect(
                statusLists.getStatusListCwt(`${origin}/mebibyte`),
            ).resolves.toBeInstanceOf(Uint8Array);
        });

        it("rejects a gzip-compressed list and does not cache it", async () => {
            // Token Status List requires the ZLIB format. The library refuses
            // to create a gzip list, so the bytes are swapped in afterwards,
            // as an issuer that does not use the library could send them.
            const statusLists = service();
            const gzipList = StatusListCbor.create({
                statusList: new StatusList([0], 1),
            });
            (
                gzipList as unknown as { structure: Map<string, unknown> }
            ).structure.set("lst", gzipSync(new Uint8Array(1)));
            tokens.set("/gzip", await cwt({}, gzipList));

            await expect(
                statusLists.getStatusListCwt(`${origin}/gzip`),
            ).rejects.toThrow(/cannot be decompressed/);
            expect(statusLists.getCacheStats().uris).toEqual([]);
        });

        it("rejects a larger one before the library reads it and does not cache it", async () => {
            const statusLists = service();
            tokens.set("/big", await cwt({}, eightBitList(mebibyte + 1)));
            const libraryDecompress = vi.spyOn(
                StatusList,
                "decompressStatusListFromBytes",
            );

            const error = await statusLists
                .getStatusListCwt(`${origin}/big`)
                .catch((e: unknown) => e);

            expect(error).toBeInstanceOf(InvalidStatusListTokenError);
            expect((error as Error).message).toContain(
                `at most ${mebibyte} bytes`,
            );
            expect(libraryDecompress).not.toHaveBeenCalled();
            expect(statusLists.getCacheStats().uris).toEqual([]);
        });
    });

    describe("status list CWT map keys", () => {
        it("accepts a token whose maps do not repeat a key", async () => {
            const statusLists = service();
            tokens.set("/unique", await cwt({}));

            await expect(
                statusLists.getStatusListCwt(`${origin}/unique`, "t"),
            ).resolves.toBeInstanceOf(Uint8Array);
        });

        it.each([
            ["protected header", "protected header repeats the map key 1"],
            ["unprotected header", "repeats the map key 4"],
            ["payload", "payload repeats the map key 2"],
        ] as const)(
            "rejects a token whose %s repeats a key and does not cache it",
            async (part, message) => {
                const statusLists = service();
                tokens.set("/repeated", withRepeatedKey(await cwt({}), part));

                const error = await statusLists
                    .getStatusListCwt(`${origin}/repeated`, "t")
                    .catch((e: unknown) => e);

                expect(error).toBeInstanceOf(InvalidStatusListTokenError);
                expect((error as Error).message).toBe(
                    `Status list token at ${origin}/repeated ${message}`,
                );
                expect(statusLists.getCacheStats().uris).toEqual([]);
            },
        );
    });

    it("evicts the least recently used status list beyond 1000 entries", async () => {
        const statusLists = service();
        for (let i = 0; i < 1000; i++) {
            await statusLists.getStatusListJwt(
                `${origin}/list/${i}`,
                "tenant-a",
            );
        }
        await statusLists.getStatusListJwt(`${origin}/list/0`, "tenant-a");
        requests = [];

        await statusLists.getStatusListJwt(`${origin}/list/1000`, "tenant-a");

        const { jwtCacheSize, uris } = statusLists.getCacheStats();
        expect(jwtCacheSize).toBe(1000);
        expect(uris).toContain(`${origin}/list/0`);
        expect(uris).not.toContain(`${origin}/list/1`);
        await statusLists.getStatusListJwt(`${origin}/list/0`, "tenant-a");
        await statusLists.getStatusListJwt(`${origin}/list/1`, "tenant-a");
        expect(requests).toEqual(["/list/1000", "/list/1"]);
    }, 30_000);

    it("bounds decompressed status lists by their size", async () => {
        // A few kilobytes of token, 16 MiB decompressed each: the 64 MiB
        // budget holds three of them.
        const lst = deflateSync(Buffer.alloc(16 * 1024 * 1024));
        const statusLists = service();

        for (const uri of ["/big/1", "/big/2", "/big/3", "/big/4"]) {
            statusLists.getStatusFromStatusListJwt(
                jwt({ ttl: 600, sub: uri }, lst),
                { uri, idx: 0 },
            );
        }

        expect(statusLists.getCacheStats()).toMatchObject({
            size: 3,
            uris: ["/big/2", "/big/3", "/big/4"],
        });
    }, 30_000);

    it("clears one or all status lists", async () => {
        const statusLists = service();
        statusLists.getStatusFromStatusListJwt(jwt({ sub: `${origin}/a` }), {
            uri: `${origin}/a`,
            idx: 0,
        });
        await statusLists.getStatusListJwt(`${origin}/a`, "tenant-a");
        await statusLists.getStatusListJwt(`${origin}/b`, "tenant-a");
        tokens.set("/c", await cwt({}));
        await statusLists.getStatusListCwt(`${origin}/c`, "tenant-a");

        statusLists.clearCache(`${origin}/a`);
        expect(statusLists.getCacheStats()).toEqual({
            size: 0,
            jwtCacheSize: 1,
            uris: [`${origin}/b`, `${origin}/c`],
        });

        statusLists.clearCache();
        expect(statusLists.getCacheStats()).toEqual({
            size: 0,
            jwtCacheSize: 0,
            uris: [],
        });
    });

    it("lists and clears only the status lists a tenant used", async () => {
        const statusLists = service();
        await statusLists.getStatusListJwt(`${origin}/a`, "tenant-a");
        await statusLists.getStatusListJwt(`${origin}/b`, "tenant-b");
        await statusLists.getStatusListJwt(`${origin}/shared`, "tenant-a");
        await statusLists.getStatusListJwt(`${origin}/shared`, "tenant-b");
        await statusLists.getStatusListJwt(`${origin}/untracked`, undefined);

        expect(statusLists.getCacheStats("tenant-a")).toEqual({
            size: 0,
            jwtCacheSize: 2,
            uris: [`${origin}/a`, `${origin}/shared`],
        });

        statusLists.clearTenantCache("tenant-a");

        expect(statusLists.getCacheStats("tenant-a").uris).toEqual([]);
        // The shared list is fetched again by tenant-b, which then sees it.
        expect(statusLists.getCacheStats("tenant-b").uris).toEqual([
            `${origin}/b`,
        ]);
        expect(statusLists.getCacheStats().uris).toEqual([
            `${origin}/b`,
            `${origin}/untracked`,
        ]);
    });
});

describe("StatusListVerifierService.getStatusFromStatusListJwt", () => {
    const uri = "https://wallet-provider.example/status/1";
    const list = new StatusList([0, 1, 2, 0, 0, 0, 0, 3], 2);
    const lst = base64url.encode(list.compressStatusListToBytes());
    const now = () => Math.floor(Date.now() / 1000);

    function token(
        payload: Record<string, unknown> = {},
        header: Record<string, unknown> = { typ: "statuslist+jwt" },
    ): string {
        return [
            base64url.encode(JSON.stringify({ alg: "ES256", ...header })),
            base64url.encode(
                JSON.stringify({
                    sub: uri,
                    iat: now(),
                    exp: now() + 3600,
                    status_list: { bits: 2, lst },
                    ...payload,
                }),
            ),
            "c2ln",
        ].join(".");
    }

    let statusLists: StatusListVerifierService;
    beforeEach(() => {
        statusLists = new StatusListVerifierService({} as TrustFetchService);
    });

    it.each([
        { idx: 0, status: 0, isValid: true, description: "Valid" },
        { idx: 1, status: 1, isValid: false, description: "Invalid/Revoked" },
        { idx: 2, status: 2, isValid: false, description: "Suspended" },
        {
            idx: 7,
            status: 3,
            isValid: false,
            description: "Unknown status (3)",
        },
    ])("reads status $status at index $idx", ({ idx, ...expected }) => {
        expect(
            statusLists.getStatusFromStatusListJwt(token(), { uri, idx }),
        ).toEqual(expected);
    });

    it("reads every status of a one-bit list like the library", () => {
        const statuses = Array.from({ length: 64 }, (_, i) =>
            i % 3 === 0 ? 1 : 0,
        );
        const jwt = token({
            status_list: {
                bits: 1,
                lst: base64url.encode(
                    new StatusList(statuses, 1).compressStatusListToBytes(),
                ),
            },
        });
        expect(
            statuses.map(
                (_, idx) =>
                    statusLists.getStatusFromStatusListJwt(jwt, { uri, idx })
                        .status,
            ),
        ).toEqual(statuses);
    });

    it.each([
        { name: "an index outside the list", jwt: () => token(), idx: 8 },
        { name: "a negative index", jwt: () => token(), idx: -1 },
        { name: "a fractional index", jwt: () => token(), idx: 1.5 },
        {
            name: "another list's sub",
            jwt: () => token({ sub: `${uri}-other` }),
            idx: 0,
        },
        { name: "no sub", jwt: () => token({ sub: undefined }), idx: 0 },
        { name: "no iat", jwt: () => token({ iat: undefined }), idx: 0 },
        {
            name: "an exp in the past",
            jwt: () => token({ exp: now() - 1 }),
            idx: 0,
        },
        {
            name: "a typ other than statuslist+jwt",
            jwt: () => token({}, { typ: "JWT" }),
            idx: 0,
        },
        { name: "no typ", jwt: () => token({}, {}), idx: 0 },
        { name: "an undecodable token", jwt: () => "not-a-jwt", idx: 0 },
        {
            name: "an exp that is not a number",
            jwt: () => token({ exp: "tomorrow" }),
            idx: 0,
        },
        {
            name: "an exp of now",
            jwt: () => token({ exp: now() }),
            idx: 0,
        },
        {
            name: "no lst",
            jwt: () => token({ status_list: { bits: 1 } }),
            idx: 0,
        },
        {
            name: "invalid bits",
            jwt: () => token({ status_list: { bits: 3, lst } }),
            idx: 0,
        },
        {
            name: "an lst that is not DEFLATE",
            jwt: () =>
                token({ status_list: { bits: 1, lst: base64url.encode("x") } }),
            idx: 0,
        },
    ])("rejects a token with $name", ({ jwt, idx }) => {
        expect(() =>
            statusLists.getStatusFromStatusListJwt(jwt(), { uri, idx }),
        ).toThrow(InvalidStatusListTokenError);
    });

    it.each([
        { name: 'a ttl of "300"', ttl: "300" },
        { name: "a ttl of -300", ttl: -300 },
        { name: "a ttl of 0", ttl: 0 },
        { name: "a ttl of null", ttl: null },
    ])("rejects a token with $name for its ttl", ({ ttl }) => {
        const read = () =>
            statusLists.getStatusFromStatusListJwt(token({ ttl }), {
                uri,
                idx: 0,
            });
        expect(read).toThrow(InvalidStatusListTokenError);
        expect(read).toThrow(/has a ttl that is not a positive number$/);
    });

    it("accepts a positive ttl", () => {
        expect(
            statusLists.getStatusFromStatusListJwt(token({ ttl: 300 }), {
                uri,
                idx: 0,
            }).isValid,
        ).toBe(true);
    });

    it("accepts an exp within the clock tolerance", () => {
        expect(
            statusLists.getStatusFromStatusListJwt(
                token({ exp: now() - 5 }),
                { uri, idx: 0 },
                30,
            ).isValid,
        ).toBe(true);
    });

    it.each(["application/statuslist+jwt", "Statuslist+JWT"])(
        "accepts %s as typ",
        (typ) => {
            expect(
                statusLists.getStatusFromStatusListJwt(token({}, { typ }), {
                    uri,
                    idx: 0,
                }).isValid,
            ).toBe(true);
        },
    );

    it("rejects a list that decompresses to more than 16 MiB", () => {
        const bomb = deflateSync(Buffer.alloc(16 * 1024 * 1024 + 1));
        expect(() =>
            statusLists.getStatusFromStatusListJwt(
                token({
                    status_list: { bits: 1, lst: base64url.encode(bomb) },
                }),
                { uri, idx: 0 },
            ),
        ).toThrow(/decompressed/);
    });

    it("rejects a gzip-compressed list", () => {
        const gzip = gzipSync(new Uint8Array(1));
        expect(() =>
            statusLists.getStatusFromStatusListJwt(
                token({
                    status_list: { bits: 1, lst: base64url.encode(gzip) },
                }),
                { uri, idx: 0 },
            ),
        ).toThrow(InvalidStatusListTokenError);
    });

    it("decompresses a token once while it is served for the URI", () => {
        const cache = (
            statusLists as unknown as {
                inflatedLists: {
                    get: (k: string) => { jwt: string; bytes: Uint8Array };
                };
            }
        ).inflatedLists;
        const jwt = token();
        statusLists.getStatusFromStatusListJwt(jwt, { uri, idx: 0 });
        const first = cache.get(uri)?.bytes;
        statusLists.getStatusFromStatusListJwt(jwt, { uri, idx: 1 });
        expect(first).toBeDefined();
        expect(cache.get(uri)?.bytes).toBe(first);

        statusLists.clearCache(uri);
        statusLists.getStatusFromStatusListJwt(jwt, { uri, idx: 0 });
        expect(cache.get(uri)?.bytes).not.toBe(first);

        // Another token for the same URI replaces the cached list.
        const revoked = token({
            status_list: {
                bits: 2,
                lst: base64url.encode(
                    new StatusList([1, 1, 1, 1], 2).compressStatusListToBytes(),
                ),
            },
        });
        expect(
            statusLists.getStatusFromStatusListJwt(revoked, { uri, idx: 0 })
                .status,
        ).toBe(1);
        expect(cache.get(uri)?.jwt).toBe(revoked);
    });
});

describe("StatusListVerifierService.getAttestationStatusEntries", () => {
    const statusLists = new StatusListVerifierService({} as TrustFetchService);
    const jwtWith = (payload: Record<string, unknown>) =>
        [
            base64url.encode(JSON.stringify({ alg: "ES256" })),
            base64url.encode(JSON.stringify(payload)),
            "c2ln",
        ].join(".");

    it("reads the status_list reference", () => {
        expect(
            statusLists.getAttestationStatusEntries(
                jwtWith({
                    status: {
                        status_list: { uri: "https://wp.example/s", idx: 4 },
                    },
                }),
                "wallet",
            ),
        ).toEqual([{ uri: "https://wp.example/s", idx: 4 }]);
    });

    it.each([
        { case: "no status claim", payload: {} },
        {
            case: "a status claim of another mechanism",
            payload: { status: { identifier_list: { id: "1", uri: "x" } } },
        },
    ])("returns no reference for $case", ({ payload }) => {
        expect(
            statusLists.getAttestationStatusEntries(jwtWith(payload), "key"),
        ).toEqual([]);
    });

    it.each([
        { case: "a status claim that is a string", status: "revoked" },
        { case: "a status claim that is an array", status: [] },
        { case: "a status claim that is null", status: null },
        { case: "a status claim without a mechanism", status: {} },
        {
            case: "an idx beyond the safe integers",
            status: { status_list: { uri: "https://s", idx: 2 ** 53 } },
        },
        {
            case: "an empty uri",
            status: { status_list: { uri: "", idx: 1 } },
        },
        { case: "a status_list that is null", status: { status_list: null } },
        { case: "no uri", status: { status_list: { idx: 1 } } },
        {
            case: "a uri that is not a string",
            status: { status_list: { uri: 1, idx: 1 } },
        },
        { case: "no idx", status: { status_list: { uri: "https://s" } } },
        {
            case: "an idx that is a string",
            status: { status_list: { uri: "https://s", idx: "1" } },
        },
        {
            case: "a negative idx",
            status: { status_list: { uri: "https://s", idx: -1 } },
        },
        {
            case: "a fractional idx",
            status: { status_list: { uri: "https://s", idx: 1.5 } },
        },
        {
            case: "a relative uri",
            status: { status_list: { uri: "/status/1", idx: 1 } },
        },
        {
            case: "a uri that is not a URI",
            status: { status_list: { uri: "not a uri", idx: 1 } },
        },
    ])("throws for $case", ({ status }) => {
        expect(() =>
            statusLists.getAttestationStatusEntries(
                jwtWith({ status }),
                "wallet",
            ),
        ).toThrow(MalformedStatusReferenceError);
    });

    it("throws for a token that cannot be decoded", () => {
        expect(() =>
            statusLists.getAttestationStatusEntries("not-a-jwt", "wallet"),
        ).toThrow();
    });
});

/**
 * Identifier lists of wallet and key attestations (ETSI TS 119 472-1
 * EAA-6.2.10.1-09 to -11): fetched with the status list limits, cached by
 * ttl and exp, and read as revoked when the identifier is listed.
 */
describe("StatusListVerifierService identifier lists", () => {
    let server: Server;
    let origin: string;
    let requests: string[];
    let responses: Map<string, { type: string; body: Uint8Array | string }>;
    let signingJwk: Record<string, unknown>;
    const revokedId = new Uint8Array([1, 2, 3, 4]);
    const validId = new Uint8Array([5, 6, 7, 8]);

    beforeAll(async () => {
        server = createServer((request, response) => {
            const path = request.url ?? "";
            requests.push(path);
            const served = responses.get(path);
            if (!served) {
                response.writeHead(404);
                response.end();
                return;
            }
            response.writeHead(
                200,
                served.type ? { "content-type": served.type } : {},
            );
            response.end(served.body);
        });
        await new Promise<void>((resolve) =>
            server.listen(0, "127.0.0.1", resolve),
        );
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const keys = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
        );
        signingJwk = (await exportJWK(keys.privateKey)) as Record<
            string,
            unknown
        >;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    beforeEach(() => {
        requests = [];
        responses = new Map();
        vi.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const service = () =>
        new StatusListVerifierService(
            new TrustFetchService(
                new OutboundUrlPolicyService({
                    get: vi.fn((_key: string, fallback?: unknown) => fallback),
                } as never),
                { publicUrl: origin },
            ),
        );

    /** Identifier list token for `uri`, listing `revokedId`. */
    async function identifierList(
        uri: string,
        claims: { exp?: number; ttl?: unknown } = {},
        identifiers: Uint8Array[] = [revokedId],
    ): Promise<Uint8Array> {
        const now = Math.floor(Date.now() / 1000);
        const cwt = new IdentifierListCwt({
            payload: {
                uri,
                issuedAt: new Date((now - 60) * 1000),
                expirationTime: new Date((claims.exp ?? now + 3600) * 1000),
                identifierList: IdentifierList.create({ identifiers }),
                ...(claims.ttl === undefined
                    ? {}
                    : { additionalClaims: new Map([[65534, claims.ttl]]) }),
            },
        });
        return cwt.signAndEncode(
            {
                signingKey: CoseKey.fromJwk(signingJwk),
                algorithm: SignatureAlgorithm.ES256,
            },
            { sign: mdocContext.cose.sign1.sign },
        );
    }

    async function serve(path: string, token?: Uint8Array) {
        const uri = `${origin}${path}`;
        responses.set(path, {
            type: "application/identifierlist+cwt",
            body: token ?? (await identifierList(uri)),
        });
        return uri;
    }

    it("reads a listed identifier as revoked and another as valid", async () => {
        const uri = await serve("/ids");
        const verifier = service();
        const list = await verifier.getIdentifierList(uri, "tenant-a");

        expect(
            verifier.getStatusFromIdentifierList(list, { uri, id: revokedId }),
        ).toEqual({
            status: 1,
            isValid: false,
            description: "Invalid/Revoked",
        });
        expect(
            verifier.getStatusFromIdentifierList(list, { uri, id: validId }),
        ).toEqual({ status: 0, isValid: true, description: "Valid" });
    });

    it("asks for an identifier list and caches it", async () => {
        const uri = await serve("/ids");
        const verifier = service();

        const first = await verifier.getIdentifierList(uri, "tenant-a");
        const second = await verifier.getIdentifierList(uri, "tenant-a");

        expect(second).toBe(first);
        expect(requests).toEqual(["/ids"]);
        expect(verifier.getCacheStats("tenant-a").uris).toEqual([uri]);
        expect(verifier.getCacheStats("tenant-b").uris).toEqual([]);
        verifier.clearTenantCache("tenant-a");
        await verifier.getIdentifierList(uri, "tenant-a");
        expect(requests).toEqual(["/ids", "/ids"]);
    });

    it("fetches the list again once one URI is cleared", async () => {
        const uri = await serve("/ids");
        const verifier = service();

        await verifier.getIdentifierList(uri, "tenant-a");
        verifier.clearCache(uri);
        await verifier.getIdentifierList(uri, "tenant-a");

        expect(requests).toEqual(["/ids", "/ids"]);
    });

    it("fetches a list again after a failed fetch", async () => {
        const uri = `${origin}/later`;
        const verifier = service();

        await expect(verifier.getIdentifierList(uri, "t")).rejects.toThrow(
            RevocationListUnavailableError,
        );
        await serve("/later");
        await expect(verifier.getIdentifierList(uri, "t")).resolves.toEqual(
            expect.objectContaining({ identifiers: expect.any(Set) }),
        );
        expect(requests).toEqual(["/later", "/later"]);
    });

    it("fetches a list once for concurrent checks", async () => {
        const uri = await serve("/ids");
        const verifier = service();

        const [first, second] = await Promise.all([
            verifier.getIdentifierList(uri, "tenant-a"),
            verifier.getIdentifierList(uri, "tenant-b"),
        ]);

        expect(second).toBe(first);
        expect(requests).toEqual(["/ids"]);
        expect(verifier.getCacheStats("tenant-b").uris).toEqual([uri]);
    });

    it.each([
        { case: "for its ttl", claims: { ttl: 120 }, cachedFor: 120 },
        { case: "until its exp", claims: { exp: 90 }, cachedFor: 90 },
        { case: "for five minutes without a ttl", claims: {}, cachedFor: 300 },
        {
            case: "for five minutes with a ttl of -300",
            claims: { ttl: -300 },
            cachedFor: 300,
        },
        {
            case: "for at most one hour, whatever its ttl",
            claims: { ttl: 86_400, exp: 7200 },
            cachedFor: 3600,
        },
    ])("caches a list $case", async ({ claims, cachedFor }) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-10-05T12:00:00Z"));
        const now = Math.floor(Date.now() / 1000);
        const uri = `${origin}/ids`;
        await serve(
            "/ids",
            await identifierList(uri, {
                ...claims,
                exp: "exp" in claims ? now + claims.exp : undefined,
            }),
        );
        const verifier = service();

        await verifier.getIdentifierList(uri, "t");
        vi.setSystemTime((now + cachedFor - 1) * 1000);
        await verifier.getIdentifierList(uri, "t");
        expect(requests).toEqual(["/ids"]);
        vi.setSystemTime((now + cachedFor) * 1000);
        await verifier.getIdentifierList(uri, "t");
        expect(requests).toEqual(["/ids", "/ids"]);
    });

    it("rejects a list of more than a million identifiers", async () => {
        const uri = `${origin}/many`;
        const identifiers = Array.from({ length: 1_000_001 }, (_, i) => {
            const id = new Uint8Array(4);
            new DataView(id.buffer).setUint32(0, i);
            return id;
        });
        await serve("/many", await identifierList(uri, {}, identifiers));

        await expect(service().getIdentifierList(uri, "t")).rejects.toThrow(
            /holds 1000001 identifiers, more than 1000000$/,
        );
    }, 60_000);

    it("throws a list that cannot be fetched as unavailable", async () => {
        await expect(
            service().getIdentifierList(`${origin}/missing`, "tenant-a"),
        ).rejects.toThrow(RevocationListUnavailableError);
    });

    it("rejects a response that is not served as an identifier list", async () => {
        const uri = `${origin}/status`;
        responses.set("/status", {
            type: "application/statuslist+cwt",
            body: await identifierList(uri),
        });

        await expect(service().getIdentifierList(uri, "t")).rejects.toThrow(
            InvalidStatusListTokenError,
        );
    });

    it("reads a list served without a content type", async () => {
        const uri = `${origin}/untyped`;
        responses.set("/untyped", {
            type: "",
            body: await identifierList(uri),
        });

        await expect(
            service().getIdentifierList(uri, "t"),
        ).resolves.toBeDefined();
    });

    it("rejects a token that is not an identifier list", async () => {
        const uri = `${origin}/garbage`;
        responses.set("/garbage", {
            type: "application/identifierlist+cwt",
            body: new Uint8Array([1, 2, 3]),
        });

        await expect(service().getIdentifierList(uri, "t")).rejects.toThrow(
            /^Identifier list token cannot be decoded/,
        );
    });

    it.each([
        ["protected header", "protected header repeats the map key 16"],
        ["unprotected header", "repeats the map key 4"],
        ["payload", "payload repeats the map key 2"],
    ] as const)(
        "rejects a token whose %s repeats a key and does not cache it",
        async (part, message) => {
            const uri = `${origin}/repeated`;
            await serve(
                "/repeated",
                withRepeatedKey(await identifierList(uri), part),
            );
            const verifier = service();

            await expect(verifier.getIdentifierList(uri, "t")).rejects.toThrow(
                new InvalidStatusListTokenError(
                    `Identifier list token at ${uri} ${message}`,
                ),
            );
            expect(verifier.getCacheStats().uris).toEqual([]);
        },
    );

    describe("fetched for an mDOC", () => {
        const fetchForMdoc = (uri: string) =>
            service().mdocFetch(
                uri,
                { headers: { accept: "application/identifierlist+cwt" } },
                "t",
            );

        it("hands over a token whose maps do not repeat a key", async () => {
            const uri = await serve("/ids");

            const response = await fetchForMdoc(uri);

            expect(response.status).toBe(200);
        });

        it.each([
            ["protected header", "protected header repeats the map key 16"],
            ["unprotected header", "repeats the map key 4"],
            ["payload", "payload repeats the map key 2"],
        ] as const)(
            "rejects a token whose %s repeats a key",
            async (part, message) => {
                const uri = `${origin}/repeated`;
                await serve(
                    "/repeated",
                    withRepeatedKey(await identifierList(uri), part),
                );

                await expect(fetchForMdoc(uri)).rejects.toThrow(
                    new InvalidStatusListTokenError(
                        `Identifier list token at ${uri} ${message}`,
                    ),
                );
            },
        );

        // Refused here, before @owf/mdoc reads it.
        it("rejects a response that is not a COSE message", async () => {
            const uri = `${origin}/page`;
            responses.set("/page", {
                type: "text/html",
                body: "<html></html>",
            });

            await expect(fetchForMdoc(uri)).rejects.toThrow(
                new InvalidStatusListTokenError(
                    `Identifier list token at ${uri} is not well-formed CBOR`,
                ),
            );
        });
    });

    it("rejects a list published for another URI", async () => {
        const uri = await serve(
            "/ids",
            await identifierList(`${origin}/other-ids`),
        );
        const verifier = service();
        const list = await verifier.getIdentifierList(uri, "t");

        expect(() =>
            verifier.getStatusFromIdentifierList(list, { uri, id: validId }),
        ).toThrow(InvalidStatusListTokenError);
    });

    it.each([
        { case: 'a ttl of "300"', ttl: "300" },
        { case: "a ttl of -300", ttl: -300 },
        { case: "a ttl of 0", ttl: 0 },
        { case: "a ttl of null", ttl: null },
    ])("rejects a list with $case for its ttl", async ({ ttl }) => {
        const uri = await serve(
            "/ids",
            await identifierList(`${origin}/ids`, { ttl }),
        );
        const verifier = service();
        const list = await verifier.getIdentifierList(uri, "t");

        const read = () =>
            verifier.getStatusFromIdentifierList(list, { uri, id: validId });
        expect(read).toThrow(InvalidStatusListTokenError);
        expect(read).toThrow(/has a ttl that is not a positive number$/);
    });

    it("accepts a list with a positive ttl", async () => {
        const uri = await serve(
            "/ids",
            await identifierList(`${origin}/ids`, { ttl: 300 }),
        );
        const verifier = service();
        const list = await verifier.getIdentifierList(uri, "t");

        expect(
            verifier.getStatusFromIdentifierList(list, { uri, id: validId })
                .isValid,
        ).toBe(true);
    });

    it("rejects an expired list, outside the clock tolerance only", async () => {
        const exp = Math.floor(Date.now() / 1000) - 10;
        const uri = await serve(
            "/ids",
            await identifierList(`${origin}/ids`, { exp }),
        );
        const verifier = service();
        const list = await verifier.getIdentifierList(uri, "t");

        expect(() =>
            verifier.getStatusFromIdentifierList(list, { uri, id: validId }, 0),
        ).toThrow(/^Identifier list token rejected/);
        expect(
            verifier.getStatusFromIdentifierList(list, { uri, id: validId }, 30)
                .isValid,
        ).toBe(true);
    });
});
