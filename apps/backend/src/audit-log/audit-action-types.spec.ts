import { describe, expect, it } from "vitest";
import {
    ACCESS_ACTION_TYPES,
    AUDIT_ACTION_TYPES,
    AUDIT_OBJECT_TYPES,
    type AuditActionType,
    type AuditObjectType,
    actionTypesMatching,
    actionTypesOf,
    CONFIG_EXPORT_ACTION_TYPES,
    EXPORT_ACTION_TYPES,
    KEY_EXPORT_ACTION_TYPES,
    OPERATION_ACTION_TYPES,
    PRUNING_GROUPS,
    PRUNING_RECORD_ACTION_TYPE,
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

    it("prunes the exports of configuration apart from every other entry", () => {
        // With the changes, repeated document exports, which the roles that
        // manage a kind allow, would push the record of a change out of the
        // log; with the exports audit:read alone allows, those would push
        // them out.
        expect(PRUNING_GROUPS).toContain(CONFIG_EXPORT_ACTION_TYPES);
        expect(PRUNING_GROUPS).toContain(EXPORT_ACTION_TYPES);
        for (const action of [
            "config_resource_exported",
            "config_bundle_exported",
        ] as const) {
            expect(CONFIG_EXPORT_ACTION_TYPES, action).toContain(action);
            expect(EXPORT_ACTION_TYPES, action).not.toContain(action);
        }
    });

    it("prunes the export of a key chain apart from every other entry", () => {
        // With other exports, cheaper ones could push the record of a key
        // that left out of the log; with the changes, repeated key exports
        // would push those out.
        expect(PRUNING_GROUPS).toContain(KEY_EXPORT_ACTION_TYPES);
        expect(KEY_EXPORT_ACTION_TYPES).toEqual(["key_chain_exported"]);
    });

    it("prunes actions on sessions, credentials and deliveries apart from the changes", () => {
        expect(PRUNING_GROUPS).toContain(OPERATION_ACTION_TYPES);
        const objects: AuditObjectType[] = [
            "session",
            "credential_status",
            "bulk_revocation",
            "refresh_grant",
            "deferred_transaction",
            "webhook_event",
        ];
        const operations = objects
            .flatMap((objectType) => actionTypesOf(objectType))
            .filter((action) => !ACCESS_ACTION_TYPES.includes(action));
        expect([...OPERATION_ACTION_TYPES].sort()).toEqual(
            [...operations, "webhook_endpoint_resumed"].sort(),
        );
    });

    it("prunes every export apart from the changes", () => {
        // An export changes nothing and can be repeated at will: a new one
        // belongs in a pruning group, or here with the reason it does not.
        const exports = AUDIT_ACTION_TYPES.filter((action) =>
            action.endsWith("_exported"),
        );
        expect(
            [
                ...EXPORT_ACTION_TYPES,
                ...CONFIG_EXPORT_ACTION_TYPES,
                ...KEY_EXPORT_ACTION_TYPES,
            ].sort(),
        ).toEqual(exports.sort());
    });

    it("counts as changes only the actions listed here", () => {
        // An action in no pruning group shares the budget of the changes, so a
        // new one that can be repeated at will could push them out of the log.
        // Before adding it here, check the rule at PRUNING_GROUPS.
        const changes: AuditActionType[] = [
            "tenant_created",
            "tenant_updated",
            "tenant_deleted",
            "presentation_config_created",
            "presentation_config_updated",
            "presentation_config_deleted",
            "issuance_config_updated",
            "credential_config_created",
            "credential_config_updated",
            "credential_config_deleted",
            "status_list_config_updated",
            "status_list_config_reset",
            "status_list_publication_updated",
            "status_list_publication_removed",
            "status_list_publication_failed",
            "status_list_publication_recovered",
            "webhook_endpoint_created",
            "webhook_endpoint_updated",
            "webhook_endpoint_deleted",
            "webhook_endpoint_signing_secret_generated",
            "oidc_client_created",
            "oidc_client_updated",
            "oidc_client_deleted",
            "oidc_client_subject_key_rotated",
            "oidc_client_secret_added",
            "oidc_client_secret_updated",
            "oidc_client_secret_deleted",
            "attribute_provider_created",
            "attribute_provider_updated",
            "attribute_provider_deleted",
            "federation_trust_anchor_created",
            "federation_trust_anchor_updated",
            "federation_trust_anchor_deleted",
            "issuance_policy_created",
            "issuance_policy_updated",
            "issuance_policy_deleted",
            "config_bundle_imported",
            "config_client_secret_generated",
            "config_resource_detached",
            "config_resource_reattached",
            "legal_hold_set",
            "legal_hold_lifted",
            "key_chain_created",
            "key_chain_imported",
            "key_chain_updated",
            "key_chain_deleted",
            "key_chain_rotated",
            "key_chain_retired_key_withdrawn",
            "key_chain_provider_moved",
            "trust_list_created",
            "trust_list_updated",
            "trust_list_deleted",
            "client_created",
            "client_updated",
            "client_deleted",
            "client_secret_rotated",
            "user_created",
            "user_updated",
            "user_deleted",
            "session_config_updated",
            "session_config_reset",
            "status_list_created",
            "status_list_updated",
            "status_list_deleted",
            "status_list_reconciled",
            "kms_config_updated",
            "kms_config_reset",
            "secret_created",
            "secret_updated",
            "secret_deleted",
            "cache_cleared",
            "file_uploaded",
        ];
        const grouped = PRUNING_GROUPS.flat();
        expect(
            AUDIT_ACTION_TYPES.filter(
                (action) =>
                    action !== PRUNING_RECORD_ACTION_TYPE &&
                    !grouped.includes(action),
            ).sort(),
        ).toEqual(changes.sort());
    });

    it("puts no action into two pruning groups and the pruning record into none", () => {
        const grouped = PRUNING_GROUPS.flat();
        expect(PRUNING_GROUPS).toContain(ACCESS_ACTION_TYPES);
        expect(new Set(grouped).size).toBe(grouped.length);
        // The service keeps the records of its runs apart on its own.
        expect(grouped).not.toContain(PRUNING_RECORD_ACTION_TYPE);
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
