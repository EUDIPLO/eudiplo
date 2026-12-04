import { secretFieldValues } from "@eudiplo/config-format/secret-fields.js";
import type { SecretReferences } from "../secrets/application/secret-references.js";
import {
    SecretFieldReferenceError,
    secretFieldValue,
} from "./secret-field-reference.js";

/** A private key of a key chain whose reference cannot be read. */
export interface KeyChainKeyRefusal {
    /** JSON pointer below `/spec`, such as `/keySource/jwk/d`. */
    path: string;
    message: string;
}

/**
 * The spec of a KeyChain document with each private key `d` that is a
 * secret reference (`keySource.jwk.d`, `keySource.activeJwk.d`) read once
 * for the tenant: the key is imported and stored as a written key is.
 * Undefined when no private key is a reference. A reference that cannot be
 * read is listed in `refused` and left as it is.
 */
export async function keyChainPrivateKeys(
    secrets: SecretReferences,
    tenantId: string,
    kind: string,
    spec: unknown,
): Promise<{ spec: unknown; refused: KeyChainKeyRefusal[] } | undefined> {
    if (kind !== "KeyChain") return undefined;
    const fields = secretFieldValues("KeyChain", spec, {
        type: "tenant",
        tenantId,
    }).filter((field) => secrets.isReference(field.value));
    if (fields.length === 0) return undefined;
    const copy = structuredClone(spec) as Record<string, any>;
    const refused: KeyChainKeyRefusal[] = [];
    for (const field of fields) {
        const path = `/${field.at.join("/")}`;
        try {
            const value = await secretFieldValue(
                secrets,
                field.value,
                field.use,
                `KeyChain ${path}`,
            );
            const [, key] = field.at as [string, "jwk" | "activeJwk", string];
            copy.keySource[key].d = value;
        } catch (error) {
            if (!(error instanceof SecretFieldReferenceError)) throw error;
            refused.push({ path, message: error.message });
        }
    }
    return { spec: copy, refused };
}
