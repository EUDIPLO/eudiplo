import { secretSourceIdentity } from "../../src/platform/secrets/domain/secret-identity.js";
import {
    type TenantSecret,
    TenantSecretChanged,
    type TenantSecretSpec,
} from "../../src/platform/secrets/tenant-secrets/domain/tenant-secret.js";
import type { TenantSecretRepository } from "../../src/platform/secrets/tenant-secrets/ports/tenant-secret.repository.js";
import { ResourceIdTaken } from "../../src/shared/domain/conflict-error.js";

/**
 * Test helper: an in-memory secret store that keeps values apart from what
 * its reads return, as the database adapter does.
 */
export function memorySecretStore() {
    const secrets = new Map<string, TenantSecret>();
    const values = new Map<string, string | null>();
    const key = (tenantId: string, id: string) => `${tenantId}/${id}`;
    const repo: TenantSecretRepository = {
        listForTenant: async (tenantId) =>
            [...secrets.values()].filter((s) => s.tenantId === tenantId),
        findForTenant: async (tenantId, id) =>
            secrets.get(key(tenantId, id)) ?? null,
        findIdBySourceIdentity: async (tenantId, identity) =>
            [...secrets.values()]
                .filter(
                    (s) =>
                        s.tenantId === tenantId &&
                        secretSourceIdentity(s.source) === identity,
                )
                .map((s) => s.id)
                .sort()[0],
        create: async (secret, value) => {
            const k = key(secret.tenantId, secret.id);
            if (secrets.has(k)) throw new ResourceIdTaken("Secret", secret.id);
            secrets.set(k, secret);
            values.set(k, value ?? null);
            return secret;
        },
        replace: async (secret, value) => {
            const k = key(secret.tenantId, secret.id);
            if (secrets.get(k)?.revision !== secret.revision - 1)
                throw new TenantSecretChanged(secret.id);
            secrets.set(k, secret);
            if (value !== undefined) values.set(k, value);
            return secret;
        },
        deleteForTenant: async (tenantId, id) => {
            secrets.delete(key(tenantId, id));
            values.delete(key(tenantId, id));
        },
        readValue: async (tenantId, id) => {
            const secret = secrets.get(key(tenantId, id));
            return secret
                ? { secret, value: values.get(key(tenantId, id)) ?? null }
                : null;
        },
    };
    return {
        repo,
        valueOf: (tenantId: string, id: string) =>
            values.get(key(tenantId, id)),
        /** Stores a secret directly, without the service's checks. */
        put(
            tenantId: string,
            id: string,
            spec: TenantSecretSpec,
            value?: string,
        ) {
            const now = new Date("2026-12-01T10:00:00.000Z");
            secrets.set(key(tenantId, id), {
                ...spec,
                id,
                tenantId,
                valueUpdatedAt: value === undefined ? null : now,
                revision: 0,
                createdAt: now,
                updatedAt: now,
            });
            values.set(key(tenantId, id), value ?? null);
        },
    };
}
