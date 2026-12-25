import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { valueAt } from "./kms-credential-references.js";
import { kmsServerUrlFields } from "./kms-tenant-restrictions.js";

/**
 * The servers of the providers of a KMS configuration for its audit entry,
 * by the setting that names them, such as `{ provider: "remote", baseUrl:
 * "https://kms.example" }`: they decide where the tenant's credentials and
 * signing requests go. Providers without a server are left out. Whoever
 * reads the audit log may lack `kms:manage`, so a URL is recorded without
 * its user information, query and fragment, which could hold a credential.
 */
export function kmsConfigServers(
    config: KmsConfig | null | undefined,
): Record<string, string>[] {
    return (config?.providers ?? []).flatMap((provider) => {
        const servers = kmsServerUrlFields(provider).flatMap((field) => {
            const url = valueAt(provider, field.split("."));
            return typeof url === "string" ? [[field, recordedUrl(url)]] : [];
        });
        return servers.length > 0
            ? [{ provider: provider.id, ...Object.fromEntries(servers) }]
            : [];
    });
}

/** `url` without the parts that could hold a credential. */
function recordedUrl(url: string): string {
    // Parsing would change the spelling of a `${VAR}` an operator wrote.
    if (url.includes("${") || !URL.canParse(url))
        return url
            .replace(/(?:\?|#).*$/s, "")
            .replace(/^([^/]*\/\/)[^/]*@/, "$1");
    const { origin, pathname } = new URL(url);
    return pathname === "/" ? origin : `${origin}${pathname}`;
}
