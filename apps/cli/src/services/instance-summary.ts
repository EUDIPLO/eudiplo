import type { InstanceConfig } from "../types.js";
import { redactUrl } from "./url.js";

/**
 * An instance as `instance list`, `config validate` and `status` print it in
 * JSON. Scripts rely on these fields. The URL is masked, and other settings
 * such as `clientUrl` are left out.
 */
export function instanceSummary(name: string, instance: InstanceConfig) {
    return {
        name,
        target: instance.target,
        url: redactUrl(instance.url),
    };
}
