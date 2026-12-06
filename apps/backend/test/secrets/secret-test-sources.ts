import {
    parseSecretReference,
    type SecretReference,
} from "@eudiplo/config-format/config-values.js";
import { declaredScopes } from "../../src/platform/config/config-variable-scope.js";
import { EnvSecretSource } from "../../src/platform/secrets/adapters/env-secret-source.js";
import { SecretPolicy } from "../../src/platform/secrets/application/secret-policy.js";
import { SecretReferences } from "../../src/platform/secrets/application/secret-references.js";
import {
    DEFAULT_SECRET_RESOLVER_OPTIONS,
    SecretResolver,
} from "../../src/platform/secrets/application/secret-resolver.js";
import { secretIdentity } from "../../src/platform/secrets/domain/secret-identity.js";
import { SecretValue } from "../../src/platform/secrets/domain/secret-value.js";
import type { SecretSource } from "../../src/platform/secrets/ports/secret-source.js";
import type { SecretSourceOwners } from "../../src/platform/secrets/ports/secret-source-owners.js";

/** Test helper: the parsed form of a reference that must be valid. */
export function reference(text: string): SecretReference {
    const parsed = parseSecretReference(text);
    if (!parsed?.ok) throw new Error(`no valid reference: ${text}`);
    return parsed.reference;
}

const vaultKey = (ref: SecretReference) =>
    ref.source === "vault" ? `${ref.mount}/${ref.path}#${ref.field}` : "";

/**
 * Test helper: a vault-like source over the mount `kv`. A tenant's own
 * secrets lie below `kv/eudiplo/<tenant>/`, as for every Vault source.
 */
export class StubVaultSource implements SecretSource {
    readonly type = "vault";
    values = new Map<string, string>();
    /** References whose read throws, or `all`. */
    failing: Set<string> | "all" | false = false;
    /** Reads never settle and ignore their signal. */
    hanging = false;
    reads = 0;
    lastSignal?: AbortSignal;

    refusal(): string | undefined {
        return undefined;
    }

    async read(
        ref: SecretReference,
        signal: AbortSignal,
    ): Promise<SecretValue | undefined> {
        this.reads++;
        this.lastSignal = signal;
        if (this.hanging) return new Promise(() => {});
        if (
            this.failing === "all" ||
            (this.failing && this.failing.has(vaultKey(ref)))
        )
            throw new Error("vault is down");
        const value = this.values.get(vaultKey(ref));
        return value === undefined ? undefined : new SecretValue(value);
    }
}

/** Test helper: the env source over a fixed environment. */
export const envSource = (environment: Record<string, string>) =>
    new EnvSecretSource(environment, declaredScopes());

/**
 * Test helper: secret references read from a stub Vault, under a policy
 * file `extra` (bound grants); each tenant owns `kv/eudiplo/<tenant>/`.
 */
export function stubSecretReferences(extra: Record<string, unknown> = {}) {
    const vault = new StubVaultSource();
    const secrets = new SecretReferences(
        new SecretResolver(
            SecretPolicy.create(extra, [vault]),
            DEFAULT_SECRET_RESOLVER_OPTIONS,
        ),
    );
    return { secrets, vault };
}

/**
 * Test helper: the tenants' secrets that read a source, as
 * `{ <tenant>: { <secret ID>: <reference> } }`, compared by identity as
 * TenantSecretSourceOwners does.
 */
export function secretSourceOwners(
    owned: Record<string, Record<string, string>>,
): SecretSourceOwners {
    return {
        ownerOf: async (tenantId, read) =>
            Object.entries(owned[tenantId] ?? {}).find(
                ([, text]) =>
                    secretIdentity(reference(text)) === secretIdentity(read),
            )?.[0],
    };
}
