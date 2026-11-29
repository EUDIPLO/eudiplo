/** Injection token of the {@link ConfigTemplatePolicy}. */
export const CONFIG_TEMPLATE_POLICY = Symbol("CONFIG_TEMPLATE_POLICY");

/**
 * What the `${VAR}` placeholders of files in tenant folders may name, from
 * the operator's secret policy file (`templates`).
 */
export interface ConfigTemplatePolicy {
    /**
     * Variables the files of every tenant folder may use: names
     * (`SHOP_URL`) and prefixes ending in `*` (`SHOP_*`), on top of the
     * variables EUDIPLO lets every tenant file use (`PUBLIC_URL`).
     * Undefined when the policy file sets none: then the files of tenant
     * folders may use only those built-in variables.
     */
    tenant?: readonly string[];
}

/** A variable name, or a prefix of names ending in `*` (shared with the CLI). */
export { TEMPLATE_PATTERN } from "@eudiplo/config-format/tenant-placeholders.js";
