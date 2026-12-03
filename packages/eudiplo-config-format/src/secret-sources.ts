import type { SecretReference } from "./config-values.js";
import type { SecretScope, SecretSourceRules } from "./secret-policy.js";

/*
 * The grant rules of the secret sources (`${env:…}`, `${vault:…}`): which
 * patterns are grants, which references they cover, and which references no
 * grant can cover. The backend's sources extend these with the read; the CLI
 * uses them as they are to check tenant folders offline.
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

/** A variable name, or a prefix of names ending in `*`. */
const ENV_PATTERN = /^[A-Z0-9_]*\*$|^[A-Z0-9_]+$/;

const isPrefix = (pattern: string) => pattern.endsWith("*");
const prefixOf = (pattern: string) =>
    isPrefix(pattern) ? pattern.slice(0, -1) : pattern;

/**
 * `${env:NAME}`: a variable of the backend's process environment.
 *
 * A grant is a name (`SHOP_TOKEN`) or a prefix (`ACME_*`); only the instance
 * may have the prefix `*` alone, which covers variables the platform injects
 * (Kubernetes service links, sidecar tokens). Settings of EUDIPLO itself
 * (`declared`) are refused as for the `${VAR}` placeholders of configuration
 * files ({@link settingRefusal}). A prefix never covers a setting of
 * EUDIPLO, nor the cloud credentials of the instance; the operator can
 * only grant those by name. A tenant has no `env` grants: its variables are
 * those of its prefix, `EUDIPLO_<TENANT>__`.
 */
export class EnvSecretRules implements SecretSourceRules {
    readonly type = "env";
    readonly tenantTemplates = false;

    /**
     * @param declared the settings of EUDIPLO itself, by name. The CLI does
     * not know them and passes none.
     */
    constructor(
        protected readonly declared: ReadonlyMap<string, PlaceholderScope>,
        protected readonly cloudCredentials: ReadonlyMap<string, string>,
    ) {}

    validatePattern(
        pattern: string,
        scopeType: SecretScope["type"],
    ): string | undefined {
        if (!ENV_PATTERN.test(pattern))
            return "an env grant is a variable name of A-Z, 0-9 and _, or a prefix of one ending in *";
        if (pattern === "*" && scopeType === "tenant")
            return "a tenant cannot be granted every variable; name a prefix";
        if (isPrefix(pattern)) return undefined;
        return this.refusedName(pattern, scopeType);
    }

    within(
        reference: SecretReference,
        pattern: string,
        scopeType: SecretScope["type"],
    ): boolean {
        if (reference.source !== "env") return false;
        const name = reference.variable;
        if (!isPrefix(pattern)) return name === pattern;
        return (
            name.startsWith(prefixOf(pattern)) &&
            !this.declared.has(name) &&
            !(scopeType === "tenant" && this.cloudCredentials.has(name))
        );
    }

    overlaps(pattern: string, other: string): boolean {
        return this.contains(pattern, other) || this.contains(other, pattern);
    }

    contains(outer: string, inner: string): boolean {
        if (!isPrefix(outer)) return outer === inner;
        return prefixOf(inner).startsWith(prefixOf(outer));
    }

    refusal(
        reference: SecretReference,
        scopeType: SecretScope["type"],
    ): string | undefined {
        return reference.source === "env"
            ? this.refusedName(reference.variable, scopeType)
            : undefined;
    }

    private refusedName(
        name: string,
        scopeType: SecretScope["type"],
    ): string | undefined {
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

const SEGMENT = /^[A-Za-z0-9._~+=,:-]+$/;
const TENANT_SEGMENT = "{tenant}";
const FIELD = /^[A-Za-z0-9._-]+$/;

/** Why one segment of a grant path is none, or undefined. */
function segmentProblem(segment: string): string | undefined {
    if (segment === TENANT_SEGMENT) return undefined;
    if (segment.includes(TENANT_SEGMENT))
        return "{tenant} must be a whole path segment, such as kv/tenants/{tenant}/";
    if (segment === "." || segment === ".." || !SEGMENT.test(segment))
        return "a vault grant is a path of segments of A-Z, a-z, 0-9 and ._~+=,:- with no empty, . or .. segment";
    return undefined;
}

const keyOf = (reference: SecretReference) =>
    reference.source === "vault" ? `${reference.mount}/${reference.path}` : "";

/** The KV mounts references may name, with their KV version. */
export type VaultMounts = Readonly<Record<string, { version: 1 | 2 }>>;

/**
 * `${vault:<mount>/<path>#<key>[@<version>]}`: a key of a secret in a KV
 * secrets engine of HashiCorp Vault (v1 or v2). Only the KV mounts listed in
 * the policy file's `sources.vault.mounts` can be named.
 */
export class VaultSecretRules implements SecretSourceRules {
    readonly type = "vault";
    readonly tenantTemplates = true;

    constructor(protected readonly mounts: VaultMounts) {}

    validatePattern(pattern: string): string | undefined {
        const hash = pattern.indexOf("#");
        const path = hash === -1 ? pattern : pattern.slice(0, hash);
        const field = hash === -1 ? undefined : pattern.slice(hash + 1);
        const prefix = path.endsWith("/");
        const segments = (prefix ? path.slice(0, -1) : path).split("/");
        if (prefix && field !== undefined)
            return "a vault grant is a path ending in /, a secret, or a secret#key";
        if (field !== undefined && !FIELD.test(field))
            return "the key after # is made of A-Z, a-z, 0-9, ., _ and -";
        if (!prefix && segments.length < 2)
            return "a vault grant names a mount and a path, such as kv/eudiplo/";
        const problem = segments.map(segmentProblem).find(Boolean);
        if (problem) return problem;
        if (segments[0] === TENANT_SEGMENT)
            return "{tenant} cannot be the mount";
        const mount = segments[0];
        if (!Object.hasOwn(this.mounts, mount))
            return `'${mount}' is no KV mount this instance lists for references`;
        return undefined;
    }

    within(reference: SecretReference, pattern: string): boolean {
        if (reference.source !== "vault") return false;
        return this.contains(pattern, `${keyOf(reference)}#${reference.field}`);
    }

    /**
     * A pattern is a set of references: `kv/eudiplo/tenants/` (ending in
     * `/`) every secret below the path, `kv/operator/csc` every key of one
     * secret, `kv/operator/csc#clientSecret` one key of one secret.
     */
    contains(outer: string, inner: string): boolean {
        if (outer.endsWith("/")) return inner.startsWith(outer);
        if (!outer.includes("#"))
            return inner === outer || inner.startsWith(`${outer}#`);
        return inner === outer;
    }

    overlaps(pattern: string, other: string): boolean {
        return this.contains(pattern, other) || this.contains(other, pattern);
    }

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

