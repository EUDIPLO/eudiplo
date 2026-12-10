import type { JWK } from "jose";
import type { KmsAdapter } from "./kms-adapter.js";

/**
 * A key chain whose key is held in the database resolves to a provider that
 * holds its keys outside the database, so the provider has no key of it. The
 * key chain API answers it with `409`; elsewhere it stays a server error.
 */
export class KeyNotAtProviderError extends Error {
    constructor(readonly providerId: string) {
        super(
            `KMS provider '${providerId}' holds its keys outside the database, but the key of this key chain is held in the database, so the key chain cannot use the provider. Delete the key chain and create it again on the provider.`,
        );
        this.name = "KeyNotAtProviderError";
    }
}

/**
 * True when a stored key is held in the database: it has private material
 * and no key of a provider is recorded for it. Its `kid` was chosen by the
 * caller of an import, and on a provider other tenants use it could be the
 * name of another tenant's key.
 */
export function keyHeldInDatabase(
    storedJwk: JWK,
    externalKeyId: string | null | undefined,
): boolean {
    return externalKeyId == null && "d" in storedJwk;
}

/**
 * The name of a stored key at `adapter`, a provider that holds its keys
 * outside the database.
 *
 * The recorded external key ID names it, as recorded. Rows written before
 * the ID was recorded (the CA key of an internal chain before 7.0) carry the
 * name only as the `kid` of the public JWK the provider returned. Without
 * either, the adapter decides, as before.
 *
 * @throws KeyNotAtProviderError for a key held in the database, so that its
 * `kid` is never looked up in the provider and nothing is signed with or
 * deleted there
 */
export function externalKeyReference(
    adapter: Pick<KmsAdapter, "providerId" | "type">,
    storedJwk: JWK,
    externalKeyId: string | null | undefined,
): string | undefined {
    assertKeyAtProvider(adapter, storedJwk, externalKeyId);
    return externalKeyId ?? storedJwk.kid;
}

/**
 * Refuses a key held in the database at a provider that holds its keys
 * outside the database. For callers that are about to change something at
 * the provider on behalf of the key chain.
 *
 * @throws KeyNotAtProviderError
 */
export function assertKeyAtProvider(
    adapter: Pick<KmsAdapter, "providerId" | "type">,
    storedJwk: JWK,
    externalKeyId: string | null | undefined,
): void {
    if (adapter.type !== "db" && keyHeldInDatabase(storedJwk, externalKeyId)) {
        throw new KeyNotAtProviderError(adapter.providerId);
    }
}
