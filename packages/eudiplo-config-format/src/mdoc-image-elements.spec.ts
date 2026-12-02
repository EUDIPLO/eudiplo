import { describe, expect, it } from "vitest";
import { byteFormatForMdocImageFields } from "./mdoc-image-elements.js";

const PID = "eu.europa.ec.eudi.pid.1";
const mdoc = (docType?: string) => ({ format: "mso_mdoc", docType });

describe("byteFormatForMdocImageFields", () => {
    it("sets byte on a PID portrait named by its namespace property", () => {
        const fields = [{ namespace: PID, path: ["portrait"], type: "string" }];
        const result = byteFormatForMdocImageFields(mdoc(PID), fields);
        expect(result.fields).toEqual([{ ...fields[0], format: "byte" }]);
        expect(result.changed).toEqual([
            { pointer: "/0", namespace: PID, element: "portrait" },
        ]);
        // Pure: the input is not changed.
        expect(fields[0]).not.toHaveProperty("format");
    });

    it("resolves a one-segment path in the PID document type's namespace", () => {
        const result = byteFormatForMdocImageFields(mdoc(PID), [
            { path: ["portrait"], type: "string" },
        ]);
        expect(result.changed).toHaveLength(1);
    });

    it("sets byte on a portrait nested under its namespace field", () => {
        const result = byteFormatForMdocImageFields(mdoc(PID), [
            {
                path: [PID],
                type: "object",
                children: [
                    { path: ["given_name"], type: "string" },
                    { path: ["portrait"], type: "string" },
                ],
            },
        ]);
        expect(result.changed).toEqual([
            { pointer: "/0/children/1", namespace: PID, element: "portrait" },
        ]);
        expect(
            (result.fields as { children: object[] }[])[0].children[1],
        ).toMatchObject({ format: "byte" });
    });

    it("refuses an image field of another type and leaves it as it is", () => {
        const fields = [{ path: ["portrait"], type: "array" }];
        const result = byteFormatForMdocImageFields(mdoc(), fields);
        expect(result.fields).toBe(fields);
        expect(result.refused).toEqual([
            {
                pointer: "/0",
                namespace: "org.iso.18013.5.1",
                element: "portrait",
            },
        ]);
    });

    it("leaves fields that are not image data elements alone", () => {
        const fields = [
            // A two-segment path names its own namespace.
            { path: ["address", "portrait"], type: "string" },
            { path: ["family_name"], type: "string" },
            { path: ["portrait"], type: "string", format: "byte" },
        ];
        const result = byteFormatForMdocImageFields(mdoc(), fields);
        expect(result).toEqual({ fields, changed: [], refused: [] });
        expect(
            byteFormatForMdocImageFields(
                { format: "dc+sd-jwt" },
                [{ path: ["portrait"], type: "string" }],
            ).changed,
        ).toEqual([]);
    });

    it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
        "treats the namespace %s as one without images",
        (namespace) => {
            const fields = [{ path: [namespace, "x"], type: "string" }];
            expect(
                byteFormatForMdocImageFields({ format: "mso_mdoc" }, fields),
            ).toEqual({ fields, changed: [], refused: [] });
        },
    );
});
