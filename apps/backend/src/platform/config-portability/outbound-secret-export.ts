import { escapeConfigPlaceholders } from "@eudiplo/config-format/config-values.js";
import { secretFieldValues } from "@eudiplo/config-format/secret-fields.js";
import { exportedSecretId } from "@eudiplo/config-format/secret-ids.js";
import {
    isOutboundSecretField,
    origin,
} from "@eudiplo/config-format/secret-policy.js";
import { exportedSecretVariable } from "@eudiplo/config-format/tenant-placeholders.js";
import type {
    ConfigBundleRequirement,
    ConfigResourceKind,
} from "./config-resource.types.js";

/** A secret an export writes for the value of an outbound field. */
export interface ExportedOutboundSecret {
    id: string;
    /** The spec of its `Secret` document, escaped as an export writes it. */
    spec: Record<string, unknown>;
    requirement: ConfigBundleRequirement;
}

/**
 * The secrets an export of one tenant writes for the outbound fields that
 * hold a value themselves (OUTBOUND_SECRET_FIELDS): the API key of a webhook
 * endpoint or attribute provider, an upstream client secret and the status
 * list publication key. Such a field cannot name one of the tenant's own
 * references, so the export writes `{ "secretRef": "<id>" }` there and a
 * stored secret whose value is the reference the export wrote before 11.0,
 * `${env:EUDIPLO_<TENANT>__<KIND>_<ID>_<PATH>}`. The secret may be used only
 * in that field, and sent only to the origin the resource names.
 */
export class OutboundSecretExport {
    private readonly taken: Set<string>;
    private readonly exported: ExportedOutboundSecret[] = [];

    /** @param existing the IDs of the tenant's secrets */
    constructor(
        private readonly tenantId: string,
        existing: Iterable<string>,
    ) {
        this.taken = new Set(existing);
    }

    /** The secrets written so far, in the order of their fields. */
    get secrets(): readonly ExportedOutboundSecret[] {
        return this.exported;
    }

    /**
     * The field of `path` in a resource of `kind` as `<Kind>:<path>`, `*` for
     * a position in a list, when it is an outbound field.
     */
    static field(kind: ConfigResourceKind, path: readonly string[]) {
        const field = `${kind}:${path
            .map((part) => (/^\d+$/.test(part) ? "*" : part))
            .join(".")}`;
        return isOutboundSecretField(field) ? field : undefined;
    }

    /**
     * Where the value of each outbound field of `spec` is sent, by its path
     * joined with `.`, as the backend checks it when the value is used.
     */
    static destinations(
        kind: ConfigResourceKind,
        spec: unknown,
    ): Map<string, string | undefined> {
        return new Map(
            secretFieldValues(kind, spec, { type: "instance" }).map(
                ({ at, use }) => [at.join("."), use.destination || undefined],
            ),
        );
    }

    /**
     * Writes a secret for the value at `path` of the resource `kind`/`id`,
     * used in `field` and sent to `destination`.
     *
     * @returns the ID of the secret
     */
    add(
        kind: ConfigResourceKind,
        id: string,
        path: readonly string[],
        field: string,
        destination: string | undefined,
    ): string {
        const dotted = path.join(".");
        const secretId = exportedSecretId(kind, id, dotted, this.taken);
        this.taken.add(secretId);
        const variable = exportedSecretVariable(
            this.tenantId,
            kind,
            id,
            dotted,
        );
        const reference = `\${env:${variable}}`;
        const allowed = destination ? origin(destination) : undefined;
        this.exported.push({
            id: secretId,
            spec: {
                id: secretId,
                description: escapeConfigPlaceholders(
                    `${field.split(":")[1]} of ${kind} '${id}'`,
                ),
                uses: [field],
                ...(allowed
                    ? { destinations: [allowed] }
                    : { allowAnyDestination: true }),
                // The reference stays one: the value is read once, when the
                // document is applied, and then stored in the secret.
                source: { type: "stored", value: reference },
            },
            requirement: {
                code: "SECRET_REQUIRED",
                resource: { kind: "Secret", id: secretId },
                path: "/spec/source/value",
                placeholder: variable,
                reference,
                message: `${kind} '${id}' names the secret '${secretId}' for ${dotted}. Set ${variable} in the backend's environment, or replace the reference with the value.${
                    kind === "IssuanceConfig"
                        ? " Add the origin of the upstream token endpoint to the secret's destinations when it differs from the issuer's."
                        : ""
                }`,
            },
        });
        return secretId;
    }
}
