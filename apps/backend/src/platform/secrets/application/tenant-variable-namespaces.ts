/** Injection token of the TenantVariableNamespaceRegistry of the backend. */
export const TENANT_VARIABLE_NAMESPACES = Symbol("TENANT_VARIABLE_NAMESPACES");

/**
 * The variables of each tenant, `EUDIPLO_<TENANT>__…`. TenantService loads
 * the stored tenants when its module starts and keeps the registry current;
 * before that, every tenant gets its prefix as its ID gives it.
 */
export { TenantVariableNamespaceRegistry } from "@eudiplo/config-format/tenant-placeholders.js";
