import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { stubSecretReferences } from "../../../../test/secrets/secret-test-sources.js";
import type { AuditLogService } from "../../../audit-log/audit-log.service.js";
import type { TokenPayload } from "../../../auth/token.decorator.js";
import { ResourceIdTaken } from "../../../shared/domain/conflict-error.js";
import { SecretReferences } from "../application/secret-references.js";
import {
    type TenantSecret,
    TenantSecretChanged,
} from "./domain/tenant-secret.js";
import type { TenantSecretRepository } from "./ports/tenant-secret.repository.js";
import type { CreateSecret } from "./schemas/tenant-secret.schema.js";
import { TenantSecretService } from "./tenant-secret.service.js";

const WEBHOOK = "WebhookEndpoint:auth.config.value" as const;
const PROVIDER = "AttributeProvider:auth.config.value" as const;

/** An in-memory repository that keeps values apart from what it returns. */
function memoryRepository() {
    const secrets = new Map<string, TenantSecret>();
    const values = new Map<string, string | null>();
    const key = (tenantId: string, id: string) => `${tenantId}/${id}`;
    const repo: TenantSecretRepository = {
        listForTenant: async (tenantId) =>
            [...secrets.values()].filter((s) => s.tenantId === tenantId),
        findForTenant: async (tenantId, id) =>
            secrets.get(key(tenantId, id)) ?? null,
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
    };
    return { repo, valueOf: (id: string) => values.get(key("acme", id)) };
}

function setup(references = stubSecretReferences().secrets) {
    const { repo, valueOf } = memoryRepository();
    const record = vi.fn(async () => undefined);
    const service = new TenantSecretService(
        repo,
        { record } as unknown as AuditLogService,
        references,
    );
    return { service, repo, valueOf, record };
}

const stored = (overrides: Partial<CreateSecret> = {}): CreateSecret => ({
    id: "crm",
    source: { type: "stored", value: "s3cret" },
    uses: [WEBHOOK],
    ...overrides,
});

const actor = { sub: "admin", client: { clientId: "admin" } } as TokenPayload;

describe("TenantSecretService", () => {
    it("stores a value and returns the secret without it", async () => {
        const { service, valueOf } = setup();

        const created = await service.create("acme", stored());

        expect(valueOf("crm")).toBe("s3cret");
        expect(created.source).toEqual({ type: "stored" });
        expect(created.valueUpdatedAt).toBeInstanceOf(Date);
        expect(JSON.stringify(created)).not.toContain("s3cret");
        expect(
            JSON.stringify(await service.getById("acme", "crm")),
        ).not.toContain("s3cret");
    });

    it("keeps the secrets of tenants apart", async () => {
        const { service } = setup();
        await service.create("acme", stored());

        expect(await service.getAll("other")).toEqual([]);
        await expect(service.getById("other", "crm")).rejects.toBeInstanceOf(
            NotFoundException,
        );
        await expect(
            service.replace("other", "crm", stored()),
        ).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.delete("other", "crm")).rejects.toBeInstanceOf(
            NotFoundException,
        );
    });

    it("never writes a value to the audit log", async () => {
        const { service, record } = setup();

        await service.create("acme", stored(), actor);
        await service.replace(
            "acme",
            "crm",
            { ...stored(), source: { type: "stored", value: "n3w-value" } },
            actor,
        );
        await service.delete("acme", "crm", actor);

        expect(
            record.mock.calls.map(([entry]: any) => entry.actionType),
        ).toEqual(["secret_created", "secret_updated", "secret_deleted"]);
        const logged = JSON.stringify(record.mock.calls);
        expect(logged).not.toContain("s3cret");
        expect(logged).not.toContain("n3w-value");
        const [update]: any = record.mock.calls[1];
        expect(update.changedFields).toContain("value");
    });

    it("records a replace that keeps the value without naming the value", async () => {
        const { service, record } = setup();
        await service.create("acme", stored(), actor);

        await service.replace(
            "acme",
            "crm",
            { source: { type: "stored" }, uses: [WEBHOOK], description: "new" },
            actor,
        );

        const [update]: any = record.mock.calls[1];
        expect(update.changedFields).toEqual(["description"]);
    });

    it("stores each field of uses once and dates a new value", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
        const { service } = setup();
        const created = await service.create(
            "acme",
            stored({ uses: [WEBHOOK, PROVIDER, WEBHOOK] }),
        );
        expect(created.uses).toEqual([WEBHOOK, PROVIDER]);

        vi.setSystemTime(new Date("2026-12-01T10:00:05.000Z"));
        const replaced = await service.replace("acme", "crm", stored());
        vi.useRealTimers();

        expect(replaced.valueUpdatedAt?.getTime()).toBeGreaterThan(
            created.valueUpdatedAt?.getTime() as number,
        );
        expect(replaced.revision).toBe(1);
    });

    it("refuses a destination that is no origin", async () => {
        const { service } = setup();

        await expect(
            service.create(
                "acme",
                stored({ destinations: ["https://crm.example/hooks"] }),
            ),
        ).rejects.toThrow(
            /destinations: 'https:\/\/crm.example\/hooks' is no origin/,
        );
    });

    it("refuses a replace of a secret that changed since it was read", async () => {
        const { service, repo } = setup();
        await service.create("acme", stored({ uses: [WEBHOOK, PROVIDER] }));
        // Another request narrows the secret between this one's read and
        // its write.
        const find = repo.findForTenant.bind(repo);
        repo.findForTenant = async (tenantId, id) => {
            const read = await find(tenantId, id);
            repo.findForTenant = find;
            await service.replace("acme", "crm", stored());
            return read;
        };

        await expect(
            service.replace("acme", "crm", {
                source: { type: "stored" },
                uses: [WEBHOOK, PROVIDER],
            }),
        ).rejects.toBeInstanceOf(TenantSecretChanged);
        expect((await service.getById("acme", "crm")).uses).toEqual([WEBHOOK]);
    });

    describe("a source other than stored", () => {
        const vault = (path: string) =>
            stored({
                source: { type: "vault", mount: "kv", path, key: "token" },
            });

        it("accepts a source of the tenant's own namespace and stores no value", async () => {
            const { service, valueOf } = setup();

            const created = await service.create(
                "acme",
                vault("eudiplo/acme/crm"),
            );

            expect(created.source).toEqual({
                type: "vault",
                mount: "kv",
                path: "eudiplo/acme/crm",
                key: "token",
            });
            expect(created.valueUpdatedAt).toBeNull();
            expect(valueOf("crm")).toBeNull();
        });

        it("refuses a source outside the tenant's namespace", async () => {
            const { service } = setup();

            await expect(
                service.create("acme", vault("eudiplo/other/crm")),
            ).rejects.toThrow(
                "source: ${vault:kv/eudiplo/other/crm#token} is refused: no grant of tenant 'acme' covers it as a secret of its own",
            );
        });

        it("refuses an operator secret the tenant may only use (bound grant)", async () => {
            const bound = {
                tenants: {
                    acme: {
                        bound: [
                            {
                                ref: "${vault:kv/operator/crm#token}",
                                fields: [WEBHOOK],
                                destinations: ["https://crm.example"],
                            },
                        ],
                    },
                },
            };
            const { service } = setup(stubSecretReferences(bound).secrets);

            await expect(
                service.create("acme", vault("operator/crm")),
            ).rejects.toThrow(/covers it as a secret of its own/);
        });

        it("refuses a path that would read another secret", async () => {
            const { service } = setup();

            await expect(
                service.create("acme", vault("eudiplo/acme/../other/crm")),
            ).rejects.toThrow(
                "source: a vault reference is <mount>/<path>#<key>, with no empty, . or .. segment",
            );
        });

        it("refuses every source without a secret policy", async () => {
            const { service } = setup(new SecretReferences());

            await expect(
                service.create(
                    "acme",
                    stored({ source: { type: "env", name: "ACME__TOKEN" } }),
                ),
            ).rejects.toThrow(
                "source: ${env:ACME__TOKEN} is refused: this instance has no secret policy, so no secret can be read from a source",
            );
            // A stored value needs no policy.
            await service.create("acme", stored());
        });

        it("removes the stored value when the source changes", async () => {
            const { service, valueOf } = setup();
            await service.create("acme", stored());

            const replaced = await service.replace(
                "acme",
                "crm",
                vault("eudiplo/acme/crm"),
            );

            expect(valueOf("crm")).toBeNull();
            expect(replaced.valueUpdatedAt).toBeNull();
        });
    });

    describe("replacing a stored secret without sending the value", () => {
        const keep = (overrides: Partial<CreateSecret> = {}) => ({
            ...stored(overrides),
            source: { type: "stored" as const },
        });

        it("keeps the value while it goes nowhere new", async () => {
            const { service, valueOf } = setup();
            const created = await service.create(
                "acme",
                stored({
                    uses: [WEBHOOK, PROVIDER],
                    destinations: ["https://a.example", "https://b.example"],
                }),
            );

            const replaced = await service.replace(
                "acme",
                "crm",
                keep({
                    description: "narrowed",
                    destinations: ["https://a.example"],
                }),
            );

            expect(valueOf("crm")).toBe("s3cret");
            expect(replaced.valueUpdatedAt).toEqual(created.valueUpdatedAt);
            expect(replaced.uses).toEqual([WEBHOOK]);
            expect(replaced.destinations).toEqual(["https://a.example"]);
        });

        it.each([
            ["a field more", { uses: [WEBHOOK, PROVIDER] }],
            [
                "an origin more",
                { destinations: ["https://a.example", "https://evil.example"] },
            ],
            ["no limit on origins", { destinations: null }],
        ])("refuses %s", async (_name, change) => {
            const { service, valueOf } = setup();
            await service.create(
                "acme",
                stored({ destinations: ["https://a.example"] }),
            );

            await expect(
                service.replace(
                    "acme",
                    "crm",
                    keep({ destinations: ["https://a.example"], ...change }),
                ),
            ).rejects.toThrow(/send the value again/);
            expect((await service.getById("acme", "crm")).destinations).toEqual(
                ["https://a.example"],
            );
            expect(valueOf("crm")).toBe("s3cret");
        });

        it("accepts the same change with the value", async () => {
            const { service, valueOf } = setup();
            await service.create(
                "acme",
                stored({ destinations: ["https://a.example"] }),
            );

            await service.replace(
                "acme",
                "crm",
                stored({ uses: [WEBHOOK, PROVIDER], destinations: null }),
            );

            expect(valueOf("crm")).toBe("s3cret");
        });

        it("needs a value when the secret had another source", async () => {
            const { service } = setup();
            await service.create(
                "acme",
                stored({
                    source: {
                        type: "vault",
                        mount: "kv",
                        path: "eudiplo/acme/crm",
                        key: "token",
                    },
                }),
            );

            await expect(
                service.replace("acme", "crm", keep()),
            ).rejects.toThrow(/has no stored value yet/);
        });
    });
});
