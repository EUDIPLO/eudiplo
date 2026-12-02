import { byteFormatForMdocImageFields } from "@eudiplo/config-format/mdoc-image-elements.js";
import { describe, expect, it } from "vitest";
import type { ClaimFieldDefinition } from "../utils/types.js";
import { mdocImageFieldProblems } from "./mdoc-image-elements.js";

const PID = "eu.europa.ec.eudi.pid.1";
const MDL = "org.iso.18013.5.1.mDL";

/**
 * The upgrade (config-format step and database migration) and the backend's
 * validation resolve namespaces separately; they must flag the same fields,
 * or an upgraded configuration is refused on import or issuance.
 */
describe("mDOC image fields: upgrade and validation agree", () => {
    const cases: [string, string, ClaimFieldDefinition[]][] = [
        ["default namespace", MDL, [{ path: ["portrait"], type: "string" }]],
        [
            "namespace property",
            PID,
            [{ namespace: PID, path: ["portrait"], type: "string" }],
        ],
        [
            "namespace in the path",
            MDL,
            [
                {
                    path: ["org.iso.18013.5.1", "signature_usual_mark"],
                    type: "string",
                },
            ],
        ],
        [
            "nested under the namespace field",
            PID,
            [
                {
                    path: [PID],
                    type: "object",
                    children: [{ path: ["portrait"], type: "string" }],
                },
            ],
        ],
        [
            "two-segment path in another namespace",
            MDL,
            [{ path: ["address", "portrait"], type: "string" }],
        ],
        ["other element", MDL, [{ path: ["family_name"], type: "string" }]],
        [
            "prototype name",
            MDL,
            [{ path: ["constructor", "x"], type: "string" }],
        ],
    ];

    it.each(cases)("%s", (_case, docType, fields) => {
        const upgrade = byteFormatForMdocImageFields(
            { format: "mso_mdoc", docType },
            fields,
        );
        // Validation refuses exactly the fields the upgrade changes.
        expect(mdocImageFieldProblems(fields, docType)).toHaveLength(
            upgrade.changed.length + upgrade.refused.length,
        );
        // After the upgrade, validation accepts the configuration.
        expect(
            mdocImageFieldProblems(
                upgrade.fields as ClaimFieldDefinition[],
                docType,
            ),
        ).toEqual([]);
    });
});
