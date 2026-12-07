import type { SecretReference } from "./config-values.js";
import type { SecretScope, SecretSourceRules } from "./secret-policy.js";

/*
 * The rules of the secret sources (`${env:…}`, `${vault:…}`): which
 * references no scope can name. The backend's sources extend these with the
 * read; the CLI uses them as they are to check tenant folders offline.
 */

/**
 * Which configuration files may name a variable EUDIPLO declares, set as
 * `.meta({ placeholder })` in its validation schema:
 *
 * - `none` (default): no file. The variable configures EUDIPLO itself.
 * - `global`: global files only.
 * - `any`: every file, also those of tenant folders.
 */
export type PlaceholderScope = "none" | "global" | "any";

/**
 * Who may not name a setting of EUDIPLO declared with `scope`: everyone
 * (`never`), everyone but the operator's instance-wide files
 * (`instance-only`), or nobody (undefined, also for a variable EUDIPLO does
 * not declare). `${VAR}` placeholders and `${env:…}` references both follow
 * it.
 */
export function settingRefusal(
    scope: PlaceholderScope | undefined,
    forInstance: boolean,
): "never" | "instance-only" | undefined {
    if (scope === "none") return "never";
    if (scope === "global" && !forInstance) return "instance-only";
    return undefined;
}

/**
 * `${env:NAME}`: a variable of the backend's process environment. No scope
 * can name a setting of EUDIPLO itself (`declared`), except the instance one
 * that the settings allow its global files ({@link settingRefusal}), as for
 * the `${VAR}` placeholders of configuration files. Which other variables a
 * scope may name, the secret policy decides.
 */
export class EnvSecretRules implements SecretSourceRules {
    readonly type = "env";

    /**
     * @param declared the settings of EUDIPLO itself, by name. The CLI does
     * not know them and passes none.
     */
    constructor(protected readonly declared: ReadonlyMap<string, PlaceholderScope>) {}

    refusal(
        reference: SecretReference,
        scopeType: SecretScope["type"],
    ): string | undefined {
        if (reference.source !== "env") return undefined;
        const name = reference.variable;
        switch (
            settingRefusal(this.declared.get(name), scopeType === "instance")
        ) {
            case "never":
                return `${name} is a setting of EUDIPLO itself, which no reference can name`;
            case "instance-only":
                return `${name} is a setting of EUDIPLO itself, which only the instance can name`;
            default:
                return undefined;
        }
    }
}

/** The KV mounts references may name, with their KV version. */
export type VaultMounts = Readonly<Record<string, { version: 1 | 2 }>>;

/**
 * `${vault:<mount>/<path>#<key>[@<version>]}`: a key of a secret in a KV
 * secrets engine of HashiCorp Vault (v1 or v2). Only the KV mounts the
 * instance lists (SECRET_VAULT_MOUNTS) can be named.
 */
export class VaultSecretRules implements SecretSourceRules {
    readonly type = "vault";

    constructor(protected readonly mounts: VaultMounts) {}

    refusal(
        reference: SecretReference,
        _scopeType: SecretScope["type"],
    ): string | undefined {
        if (reference.source !== "vault") return undefined;
        if (!Object.hasOwn(this.mounts, reference.mount))
            return `'${reference.mount}' is no KV mount this instance lists for references`;
        if (
            reference.version !== undefined &&
            this.mounts[reference.mount].version === 1
        )
            return `'${reference.mount}' is a KV version 1 mount, which keeps no versions`;
        return undefined;
    }
}

/**
 * The KV mounts of SECRET_VAULT_MOUNTS, `<mount>:<version>` separated by
 * commas, such as `kv:2,legacy:1`.
 *
 * @throws Error naming the entry that is no mount with version 1 or 2
 */
export function parseVaultMounts(text: string): VaultMounts {
    const mounts: Record<string, { version: 1 | 2 }> = {};
    for (const entry of text.split(",").map((part) => part.trim())) {
        if (entry === "") continue;
        const match = /^([A-Za-z0-9._-]+):([12])$/.exec(entry);
        if (!match)
            throw new Error(
                `'${entry}' is no KV mount; write <mount>:<version> with version 1 or 2, for example kv:2`,
            );
        mounts[match[1]] = { version: Number(match[2]) as 1 | 2 };
    }
    if (Object.keys(mounts).length === 0)
        throw new Error("list at least one KV mount, for example kv:2");
    return mounts;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Why `address` cannot be the Vault server's, or undefined: it must be an
 * http(s) URL, and `http:` only for a loopback host unless `allowHttp`.
 */
export function vaultAddressProblem(
    address: string,
    allowHttp = false,
): string | undefined {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return "The Vault address is no URL";
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
        return "The Vault address is no http(s) URL";
    if (url.protocol === "http:" && !LOOPBACK.has(url.hostname) && !allowHttp)
        return "The Vault address uses http:, which would send the token unencrypted; use https: or allow http explicitly";
    return undefined;
}

