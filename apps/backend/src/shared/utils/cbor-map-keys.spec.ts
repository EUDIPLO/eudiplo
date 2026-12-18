import { cborEncode } from "@owf/cose";
import { describe, expect, it } from "vitest";
import {
    assertUniqueCborMapKeys,
    assertUniqueCoseTokenMapKeys,
    MalformedCborError,
} from "./cbor-map-keys.js";

const hex = (value: string) =>
    new Uint8Array(Buffer.from(value.replaceAll(" ", ""), "hex"));

const check = (encoded: string) => () =>
    assertUniqueCborMapKeys(hex(encoded), "Header");

describe("assertUniqueCborMapKeys", () => {
    it.each([
        ["an empty map", "a0"],
        ["distinct integer labels", "a2 01 26 04 41 01"],
        ["1 and -2, which share their argument", "a2 01 26 21 26"],
        ["the integer 1 and the text 1", "a2 01 26 61 31 26"],
        ["a key that an array repeats", "82 a1 01 26 a1 01 26"],
        ["an indefinite-length map", "bf 01 26 04 41 01 ff"],
        [
            "text keys that differ by a leading U+FEFF",
            "a2 61 61 00 64 ef bb bf 61 00",
        ],
        ["nested maps with the same key", "a1 01 a1 01 26"],
        ["floats, simple values and tags", "a3 01 f9 3e 00 02 f5 03 c1 00"],
        [
            "simple values and distinct floats",
            "a4 f4 00 f5 00 f9 3e 00 00 f9 3f 00 00",
        ],
        [
            "an encoded item whose map differs from the outer one",
            "a2 01 d8 18 43 a1 01 26 02 26",
        ],
    ])("accepts %s", (_name, encoded) => {
        expect(check(encoded)).not.toThrow();
    });

    it.each([
        ["an integer label", "a2 01 26 01 26", "1"],
        ["a label in a longer encoding", "a2 01 26 18 01 26", "1"],
        ["a negative label", "a2 20 26 20 26", "-1"],
        ["a text key", "a2 61 61 01 61 61 02", '"a"'],
        [
            "a text key in an indefinite-length encoding",
            "a2 61 61 01 7f 61 61 ff 02",
            '"a"',
        ],
        ["a byte string key", "a2 41 01 00 41 01 00", "h'01'"],
        [
            "a byte string key in a longer encoding",
            "a2 41 01 00 58 01 01 00",
            "h'01'",
        ],
        ["a tagged key", "a2 c1 00 00 c1 00 00", "0xc100"],
        [
            "an integer label as a half-precision float",
            "a2 01 26 f9 3c 00 26",
            "1",
        ],
        [
            "an integer label as a single-precision float",
            "a2 01 26 fa 3f 80 00 00 26",
            "1",
        ],
        [
            "an integer label as a double-precision float",
            "a2 20 26 fb bf f0 00 00 00 00 00 00 26",
            "-1",
        ],
        ["zero as negative zero", "a2 00 26 f9 80 00 26", "0"],
        ["a float in two widths", "a2 f9 3e 00 00 fa 3f c0 00 00 00", "1.5"],
        ["a simple value", "a2 f6 00 f6 00", "0xf6"],
        [
            "infinity in two widths",
            "a2 f9 7c 00 00 fa 7f 80 00 00 00",
            "Infinity",
        ],
        [
            "a subnormal half-precision float in a wider encoding",
            "a2 f9 00 01 00 fa 33 80 00 00 00",
            "5.960464477539063e-8",
        ],
        ["a key in an indefinite-length map", "bf 01 26 01 26 ff", "1"],
        ["a key in a nested map", "a1 04 a2 02 00 02 01", "2"],
        ["a key in an array element", "81 a2 01 26 01 26", "1"],
        ["a key below a tag", "c1 a2 01 26 01 26", "1"],
        [
            "a key in an indefinite-length byte string tagged as encoded CBOR",
            "d8 18 5f 42 a2 01 43 26 01 26 ff",
            "1",
        ],
        [
            "a key in a byte string tagged as encoded CBOR",
            "d8 18 45 a2 01 26 01 26",
            "1",
        ],
    ])("refuses a map that repeats %s", (_name, encoded, key) => {
        expect(check(encoded)).toThrow(`Header repeats the map key ${key}`);
    });

    it("names a long key by its start only", () => {
        const key = cborEncode("k".repeat(100));
        const map = Buffer.concat([hex("a2"), key, hex("00"), key, hex("00")]);

        expect(() => assertUniqueCborMapKeys(map, "Header")).toThrow(
            `Header repeats the map key "${"k".repeat(32)}…"`,
        );
    });

    it.each([
        ["no data", ""],
        ["a map that ends early", "a2 01 26"],
        ["a string longer than the input", "a1 01 58 ff 00"],
        ["a reserved additional information value", "a1 01 1c"],
        ["a break outside an indefinite-length item", "ff"],
        ["a break in place of a map value", "bf 01 ff"],
        [
            "an indefinite-length string with a chunk of another type",
            "5f 61 61 ff",
        ],
        ["text that is not UTF-8", "a1 61 ff 00"],
        ["an integer of indefinite length", "1f"],
        ["a simple value below 32 in two bytes", "f8 14"],
        ["a break in an array of definite length", "81 ff"],
        ["a tag of indefinite length", "df"],
        ["a break as the content of a tag", "c1 ff"],
        [
            "an indefinite-length string in an indefinite-length string",
            "5f 5f ff ff",
        ],
        [
            "a truncated item in a byte string tagged as encoded CBOR",
            "d8 18 41 a1",
        ],
    ])("refuses %s", (_name, encoded) => {
        expect(check(encoded)).toThrow("Header is not well-formed CBOR");
    });

    it("counts byte strings tagged as encoded CBOR towards the nesting limit", () => {
        let nested: Uint8Array = hex("00");
        for (let level = 0; level < 130; level++) {
            nested = Buffer.concat([hex("d8 18"), cborEncode(nested)]);
        }

        expect(() => assertUniqueCborMapKeys(nested, "Header")).toThrow(
            "Header is nested too deeply",
        );
    });

    it("accepts an array as a map key up to 1024 bytes and refuses a longer one", () => {
        const mapWithKey = (keyLength: number) =>
            Buffer.concat([
                hex("a1"),
                // An array of one byte string: 1 + 3 bytes of heads.
                hex("81"),
                cborEncode(new Uint8Array(keyLength - 4)),
                hex("00"),
            ]);

        expect(() =>
            assertUniqueCborMapKeys(mapWithKey(1024), "Header"),
        ).not.toThrow();
        expect(() =>
            assertUniqueCborMapKeys(mapWithKey(1025), "Header"),
        ).toThrow("Header has a map key of more than 1024 bytes");
    });

    it("throws an error the verifier recognizes by its type", () => {
        expect(check("a2 01 26 01 26")).toThrow(MalformedCborError);
        expect(check("a2 01 26")).toThrow(MalformedCborError);
    });

    it("accepts 128 levels of nesting and refuses 129", () => {
        const nested = (levels: number) =>
            Buffer.concat([Buffer.alloc(levels, 0x81), hex("00")]);

        expect(() =>
            assertUniqueCborMapKeys(nested(128), "Header"),
        ).not.toThrow();
        expect(() => assertUniqueCborMapKeys(nested(129), "Header")).toThrow(
            "Header is nested too deeply",
        );
    });

    it("checks the first data item and leaves bytes after it alone", () => {
        expect(check("a1 01 26 a2 01 26 01 26")).not.toThrow();
    });
});

describe("assertUniqueCoseTokenMapKeys", () => {
    // COSE_Sign1 (tag 18): protected header, unprotected header, payload,
    // signature. Only the encoding matters here.
    const sign1 = (protectedHeader: string, payload: string) => () =>
        assertUniqueCoseTokenMapKeys(
            hex(`d2 84 ${protectedHeader} a0 ${payload} 40`),
            "Token",
        );

    it("accepts a COSE_Sign1 whose maps do not repeat a key", () => {
        expect(sign1("43 a1 01 26", "43 a1 02 00")).not.toThrow();
    });

    it("refuses a protected header that repeats a label", () => {
        expect(sign1("45 a2 01 26 01 26", "43 a1 02 00")).toThrow(
            new MalformedCborError(
                "Token protected header repeats the map key 1",
            ),
        );
    });

    it("checks a COSE_Mac0 as well", () => {
        const mac0 = (protectedHeader: string) => () =>
            assertUniqueCoseTokenMapKeys(
                hex(`d1 84 ${protectedHeader} a0 43 a1 02 00 40`),
                "Token",
            );

        expect(mac0("43 a1 01 05")).not.toThrow();
        expect(mac0("45 a2 01 05 01 05")).toThrow(
            new MalformedCborError(
                "Token protected header repeats the map key 1",
            ),
        );
    });

    it("refuses a payload that repeats a key", () => {
        expect(sign1("43 a1 01 26", "45 a2 02 00 02 00")).toThrow(
            new MalformedCborError("Token payload repeats the map key 2"),
        );
    });

    it("refuses an unprotected header that repeats a label", () => {
        expect(() =>
            assertUniqueCoseTokenMapKeys(
                hex("d2 84 43 a1 01 26 a2 04 41 01 04 41 01 43 a1 02 00 40"),
                "Token",
            ),
        ).toThrow(new MalformedCborError("Token repeats the map key 4"));
    });

    it.each([
        ["a map", "a0"],
        // @owf/cose cannot decode a zero-length protected header.
        ["a COSE_Sign1 its decoder refuses", "d2 84 40 a0 43 a1 02 00 40"],
    ])(
        "refuses %s, which is not a COSE_Sign1 or COSE_Mac0",
        (_case, encoded) => {
            expect(() =>
                assertUniqueCoseTokenMapKeys(hex(encoded), "Token"),
            ).toThrow(
                new MalformedCborError(
                    "Token is not a tagged COSE_Sign1 or COSE_Mac0",
                ),
            );
        },
    );
});
