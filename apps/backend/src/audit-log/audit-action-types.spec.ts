import { describe, expect, it } from "vitest";
import {
    ACCESS_ACTION_TYPES,
    AUDIT_ACTION_TYPES,
    AUDIT_OBJECT_TYPES,
    actionTypesMatching,
    actionTypesOf,
    EXPORT_ACTION_TYPES,
} from "./audit-action-types.js";

describe("audit action catalog", () => {
    it("names every action as its object followed by one verb", () => {
        // The web client derives the object from the action type this way.
        for (const objectType of AUDIT_OBJECT_TYPES) {
            for (const action of actionTypesOf(objectType)) {
                expect(action.startsWith(`${objectType}_`), action).toBe(true);
                expect(
                    action.slice(objectType.length + 1),
                    action,
                ).not.toContain("_");
            }
        }
        expect(
            AUDIT_OBJECT_TYPES.flatMap((objectType) =>
                actionTypesOf(objectType),
            ),
        ).toHaveLength(AUDIT_ACTION_TYPES.length);
    });

    it("counts every read and check of the register as an access entry", () => {
        // Outside the access budget, reads would prune the record of changes.
        const reads = AUDIT_ACTION_TYPES.filter((action) =>
            /_(read|listed)$/.test(action),
        );
        expect(reads).toContain("event_register_read");
        expect(reads).toContain("audit_log_read");
        expect(ACCESS_ACTION_TYPES).toEqual(
            expect.arrayContaining([...reads, "event_register_verified"]),
        );
    });

    it("counts the exports of key chains and configuration with the changes", () => {
        // In the export group, exports audit:read alone allows could push the
        // record of a key that left out of the log.
        const apart = [...ACCESS_ACTION_TYPES, ...EXPORT_ACTION_TYPES];
        for (const action of [
            "key_chain_exported",
            "config_resource_exported",
            "config_bundle_exported",
        ] as const) {
            expect(apart, action).not.toContain(action);
        }
    });

    it("finds actions as written and as the web client labels them", () => {
        expect(actionTypesMatching("OpenID Connect Client Created")).toEqual([
            "oidc_client_created",
        ]);
        expect(actionTypesMatching("bundle_exported")).toEqual([
            "config_bundle_exported",
        ]);
        expect(actionTypesMatching("  ")).toEqual([]);
    });
});
