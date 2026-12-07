import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { stubSecretReferences } from "../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../test/secrets/tenant-secret-test-store.js";
import type { AuditLogService } from "../../../audit-log/audit-log.service.js";
import type { TokenPayload } from "../../../auth/token.decorator.js";
import { SecretReferences } from "../application/secret-references.js";
import { SecretUsage } from "./application/secret-usage.js";
import {
    TenantSecretChanged,
    TenantSecretInUse,
} from "./domain/tenant-secret.js";
import type { CreateSecret } from "./schemas/tenant-secret.schema.js";
import { TenantSecretService } from "./tenant-secret.service.js";

const WEBHOOK = "WebhookEndpoint:auth.config.value" as const;
const PROVIDER = "AttributeProvider:auth.config.value" as const;

function setup(references = stubSecretReferences().secrets) {
    const store = memorySecretStore();
    const { repo } = store;
    const record = vi.fn(async () => undefined);
    const usage = new SecretUsage();
    const service = new TenantSecretService(
        repo,
        { record } as unknown as AuditLogService,
        references,
        usage,
    );
    return {
        service,
        repo,
        usage,
        valueOf: (id: string) => store.valueOf("acme", id),
        record,
    };
}

/** A stored secret for any destination, unless `overrides` lists origins. */
const stored = (overrides: Partial<CreateSecret> = {}): CreateSecret => ({
    id: "crm",
    source: { type: "stored", value: "s3cret" },
    uses: [WEBHOOK],
    ...(overrides.destinations ? {} : { allowAnyDestination: true }),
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
            {
                source: { type: "stored" },
                uses: [WEBHOOK],
                allowAnyDestination: true,
                description: "new",
            },
            actor,
        );

        const [update]: any = record.mock.calls[1];
        expect(update.changedFields).toEqual(["description"]);
    });

    it("stores each field of uses once and dates a new value", async () => {
        vi.useFakeTimers();
        onTestFinished(() => void vi.useRealTimers());
        vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
        const { service } = setup();
        const created = await service.create(
            "acme",
            stored({ uses: [WEBHOOK, PROVIDER, WEBHOOK] }),
        );
        expect(created.uses).toEqual([WEBHOOK, PROVIDER]);

        vi.setSystemTime(new Date("2026-12-01T10:00:05.000Z"));
        const replaced = await service.replace("acme", "crm", stored());

        expect(replaced.valueUpdatedAt?.getTime()).toBeGreaterThan(
            created.valueUpdatedAt?.getTime() as number,
        );
        expect(replaced.revision).toBe(1);
    });

    it("needs destinations or the explicit choice of any destination, not both", async () => {
        const { service } = setup();
        const base = {
            id: "crm",
            source: { type: "stored" as const, value: "s3cret" },
            uses: [WEBHOOK],
        };

        await expect(service.create("acme", base)).rejects.toThrow(
            /^destinations: list the origins/,
        );
        await expect(
            service.create("acme", {
                ...base,
                destinations: ["https://a.example"],
                allowAnyDestination: true,
            }),
        ).rejects.toThrow(/^allowAnyDestination: cannot be combined/);
        const limited = await service.create("acme", {
            ...base,
            destinations: ["https://a.example"],
        });
        expect(limited.allowAnyDestination).toBe(false);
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
                allowAnyDestination: true,
            }),
        ).rejects.toBeInstanceOf(TenantSecretChanged);
        expect((await service.getById("acme", "crm")).uses).toEqual([WEBHOOK]);
    });

    it("does not delete a secret that resources of the tenant name", async () => {
        const { service, usage, valueOf } = setup();
        await service.create("acme", stored());
        usage.register(async (tenantId, secretId) =>
            tenantId === "acme" && secretId === "crm"
                ? [
                      {
                          kind: "WebhookEndpoint",
                          id: "shop",
                          description: "webhook endpoint 'shop'",
                      },
                  ]
                : [],
        );
        usage.register(async () => [
            {
                kind: "AttributeProvider",
                id: "crm",
                description: "attribute provider 'crm'",
            },
        ]);

        await expect(service.delete("acme", "crm")).rejects.toThrow(
            "Secret 'crm' is used by attribute provider 'crm', webhook endpoint 'shop'. Change these first, then delete the secret.",
        );
        await expect(service.delete("acme", "crm")).rejects.toBeInstanceOf(
            TenantSecretInUse,
        );
        expect(valueOf("crm")).toBe("s3cret");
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
                "source: ${vault:kv/eudiplo/other/crm#token} is refused: it is no reference of tenant 'acme' itself; name a secret below kv/eudiplo/acme/, which is the tenant's own",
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
            ).rejects.toThrow(/it is no reference of tenant 'acme' itself/);
        });

        it("refuses a source the tenant's kms.json keeps, also for KMS uses only", async () => {
            const references = stubSecretReferences().secrets;
            references.reserve({
                reservedFor: (reference, use) =>
                    reference.source === "vault" &&
                    reference.path === "eudiplo/acme/kms" &&
                    !use.field.startsWith("KmsConfig:")
                        ? "KmsConfig"
                        : undefined,
            });
            const { service } = setup(references);

            await expect(
                service.create("acme", {
                    ...vault("eudiplo/acme/kms"),
                    uses: ["KmsConfig:providers.*.vaultToken"],
                }),
            ).rejects.toThrow(
                "source: ${vault:kv/eudiplo/acme/kms#token} is refused: tenant 'acme' keeps it to the fields of KmsConfig, not Secret:source",
            );
        });

        it("refuses a path that would read another secret", async () => {
            const { service } = setup();

            await expect(
                service.create("acme", vault("eudiplo/acme/../other/crm")),
            ).rejects.toThrow(
                "source: a vault reference is <mount>/<path>#<key>, with no empty, . or .. segment",
            );
        });

        it("refuses every source where none is read", async () => {
            const { service } = setup(new SecretReferences());

            await expect(
                service.create(
                    "acme",
                    stored({ source: { type: "env", name: "ACME__TOKEN" } }),
                ),
            ).rejects.toThrow(
                "source: ${env:ACME__TOKEN} is refused: secret sources are not read here",
            );
            // A stored value needs no source.
            await service.create("acme", stored());
        });

        describe("over a source a stored field names directly", () => {
            const CRM = "${vault:kv/eudiplo/acme/crm#token}";
            const named = {
                kind: "WebhookEndpoint" as const,
                id: "orders",
                property: "auth",
                description: "webhook endpoint 'orders' (auth.config.value)",
                value: CRM,
            };
            const naming = (value = CRM) => {
                const context = setup();
                context.usage.registerFields(async (tenantId) =>
                    tenantId === "acme" ? [{ ...named, value }] : [],
                );
                return context;
            };

            it("refuses to create the secret, naming the field", async () => {
                const { service } = naming();

                await expect(
                    service.create("acme", vault("eudiplo/acme/crm")),
                ).rejects.toThrow(
                    `source: ${CRM} is named directly by webhook endpoint 'orders' (auth.config.value), which would stop being read once a secret reads it. Change these fields first, or import the secret in one bundle with these fields naming it ({ "secretRef": "crm" })`,
                );
                expect(await service.getAll("acme")).toEqual([]);
            });

            it("counts another version of the Vault key", async () => {
                const { service } = naming(
                    "${vault:kv/eudiplo/acme/crm#token@3}",
                );

                await expect(
                    service.create("acme", vault("eudiplo/acme/crm")),
                ).rejects.toThrow(/is named directly by webhook endpoint/);
            });

            it("refuses to change a secret to that source, not to keep it", async () => {
                const { service, repo } = naming();
                await service.create("acme", stored());

                await expect(
                    service.replace("acme", "crm", vault("eudiplo/acme/crm")),
                ).rejects.toThrow(/is named directly by webhook endpoint/);

                // A secret stored over the source before the field named it
                // can still be edited.
                const now = new Date();
                await repo.replace(
                    {
                        ...(await service.getById("acme", "crm")),
                        source: {
                            type: "vault",
                            mount: "kv",
                            path: "eudiplo/acme/crm",
                            key: "token",
                        },
                        revision: 1,
                        updatedAt: now,
                    },
                    null,
                );
                await service.replace("acme", "crm", {
                    ...vault("eudiplo/acme/crm"),
                    description: "edited",
                });
            });

            it("leaves a field an import rewrites to the import's plan", async () => {
                const { service } = naming();

                await service.create(
                    "acme",
                    vault("eudiplo/acme/crm"),
                    undefined,
                    undefined,
                    { rewrites: (field) => field.id === "orders" },
                );
            });

            it("tells a plan why, for the tenant's own fields only", async () => {
                const { service } = naming();
                const source = {
                    type: "vault",
                    mount: "kv",
                    path: "eudiplo/acme/crm",
                    key: "token",
                };

                expect(
                    await service.sourceNamedRefusal(
                        "acme",
                        "crm",
                        source,
                        undefined,
                    ),
                ).toMatch(/is named directly by webhook endpoint 'orders'/);
                expect(
                    await service.sourceNamedRefusal(
                        "other",
                        "crm",
                        source,
                        undefined,
                    ),
                ).toBeUndefined();
                // Unchanged source, or a stored secret: nothing to refuse.
                expect(
                    await service.sourceNamedRefusal("acme", "crm", source, {
                        ...source,
                        version: 2,
                    }),
                ).toBeUndefined();
                expect(
                    await service.sourceNamedRefusal(
                        "acme",
                        "crm",
                        { type: "stored" },
                        undefined,
                    ),
                ).toBeUndefined();
            });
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
            [
                "any destination",
                { destinations: undefined, allowAnyDestination: true },
            ],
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
                stored({ uses: [WEBHOOK, PROVIDER] }),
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
    describe("for a plan: refusal and hasValue", () => {
        const input = ({ id: _id, ...rest }: CreateSecret) => rest;

        it("asks for the value of a new stored secret, and of one that would go somewhere new", async () => {
            const { service } = setup();
            const withoutValue = {
                ...input(stored()),
                source: { type: "stored" as const },
            };

            expect(await service.refusal("acme", "crm", withoutValue)).toEqual({
                reason: "value-required",
                message: "source.value: a new stored secret needs a value",
            });
            expect(
                await service.refusal("acme", "crm", input(stored())),
            ).toBeUndefined();

            await service.create("acme", stored());
            expect(
                await service.refusal("acme", "crm", withoutValue),
            ).toBeUndefined();
            expect(
                await service.refusal("acme", "crm", {
                    ...withoutValue,
                    uses: [WEBHOOK, PROVIDER],
                }),
            ).toMatchObject({ reason: "value-required" });
        });

        it("names what a create or replace would refuse, and stores nothing", async () => {
            const { service, repo } = setup();

            expect(
                await service.refusal("acme", "crm", {
                    ...input(stored()),
                    allowAnyDestination: false,
                    destinations: ["https://crm.example/path"],
                }),
            ).toMatchObject({
                reason: "refused",
                message: expect.stringContaining("is no origin"),
            });
            expect(
                await service.refusal("acme", "crm", {
                    ...input(stored()),
                    source: {
                        type: "vault",
                        mount: "kv",
                        path: "eudiplo/other/crm",
                        key: "token",
                    },
                }),
            ).toMatchObject({
                reason: "refused",
                message: expect.stringContaining(
                    "it is no reference of tenant 'acme' itself",
                ),
            });
            expect(await repo.listForTenant("acme")).toEqual([]);
        });

        it("tells whether a value is the stored one, without giving it out", async () => {
            const { service } = setup();
            await service.create("acme", stored());

            expect(await service.hasValue("acme", "crm", "s3cret")).toBe(true);
            expect(await service.hasValue("acme", "crm", "other")).toBe(false);
            expect(await service.hasValue("other", "crm", "s3cret")).toBe(
                false,
            );
            expect(await service.hasValue("acme", "nope", "s3cret")).toBe(
                false,
            );
        });

        it("refuses to create a stored secret without a value", async () => {
            const { service } = setup();

            await expect(
                service.create("acme", {
                    ...stored(),
                    source: { type: "stored" },
                } as unknown as CreateSecret),
            ).rejects.toThrow(
                "source.value: a new stored secret needs a value",
            );
        });
    });
});
