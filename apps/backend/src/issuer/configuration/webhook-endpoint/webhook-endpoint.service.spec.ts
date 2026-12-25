import { describe, expect, it, vi } from "vitest";
import { stubSecretReferences } from "../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../test/secrets/tenant-secret-test-store.js";
import type { ConfigurationSide } from "../../../auth/domain/configuration-side.js";
import { Role } from "../../../auth/roles/role.enum.js";
import type { TokenPayload } from "../../../auth/token.decorator.js";
import { SecretReferences } from "../../../platform/secrets/application/secret-references.js";
import { SecretFieldValues } from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { AttributeProviderService } from "../attribute-provider/attribute-provider.service.js";
import { WebhookEndpointService } from "./webhook-endpoint.service.js";

const token = { client: { clientId: "admin" } } as TokenPayload;
const auth = (value: string) => ({
    type: "apiKey" as const,
    config: { headerName: "X-Key", value },
});

describe.each([
    ["WebhookEndpointService", WebhookEndpointService],
    ["AttributeProviderService", AttributeProviderService],
])("%s audit log", (_name, Service) => {
    const existing = {
        id: "e",
        tenantId: "t",
        name: "Endpoint",
        url: "https://endpoint.example",
        description: null,
        auth: auth("old-key"),
    };

    function service(
        secrets = new SecretReferences(),
        secretStore = memorySecretStore(),
        usedBy: ConfigurationSide[] = [],
    ) {
        const record = vi.fn();
        const instance = Object.assign(Object.create(Service.prototype), {
            repo: {
                // Only the stored entry exists; a create needs a free ID.
                findForTenant: vi.fn(async (_tenantId: string, id: string) =>
                    id === existing.id ? existing : null,
                ),
                existsForTenant: vi.fn(
                    async (_tenantId: string, id: string) => id === existing.id,
                ),
                create: vi.fn(async (value) => value),
                save: vi.fn(async (value) => value),
                deleteForTenant: vi.fn(),
            },
            tenantActionLogService: { record },
            outboundUrlPolicyService: { assertSafeUrl: vi.fn() },
            // Attribute providers only: no credential config names it.
            references: { find: vi.fn().mockResolvedValue([]) },
            secrets,
            secretValues: new SecretFieldValues(secretStore.repo, secrets),
            // Webhook endpoints only: the sides that use the endpoint.
            users: { sidesUsing: vi.fn().mockResolvedValue(usedBy) },
        }) as WebhookEndpointService;
        vi.spyOn(instance, "getById").mockResolvedValue(existing);
        return { instance, record };
    }

    describe.runIf(Service === WebhookEndpointService)(
        "an endpoint the other side uses",
        () => {
            const issuer = {
                ...token,
                roles: [Role.Issuances],
            } as TokenPayload;
            const refusal = {
                code: "USED_BY_OTHER_SIDE",
                message:
                    'Webhook endpoint "e" is used by the presentation side, so changing it needs presentation:manage as well (tenant:admin includes both)',
                sides: ["presentation"],
                requiredRoles: ["presentation:manage"],
            };

            it.each([
                [
                    "an update",
                    (s: WebhookEndpointService) =>
                        s.update(
                            "t",
                            "e",
                            { url: "https://other.example" },
                            issuer,
                        ),
                ],
                [
                    "a delete",
                    (s: WebhookEndpointService) => s.delete("t", "e", issuer),
                ],
            ])(
                "refuses %s without the role of that side, and changes nothing",
                async (_name, change) => {
                    const { instance, record } = service(undefined, undefined, [
                        "issuance",
                        "presentation",
                    ]);

                    await expect(change(instance)).rejects.toMatchObject({
                        response: refusal,
                        status: 403,
                    });
                    const repo = (instance as any).repo;
                    expect(repo.save).not.toHaveBeenCalled();
                    expect(repo.deleteForTenant).not.toHaveBeenCalled();
                    expect(record).not.toHaveBeenCalled();
                },
            );

            it.each([
                ["its own side uses it", [Role.Issuances], ["issuance"]],
                ["no side uses it", [Role.Issuances], []],
                [
                    "the caller manages both sides",
                    [Role.Issuances, Role.Presentations],
                    ["issuance", "presentation"],
                ],
            ])("allows an update when %s", async (_name, roles, usedBy) => {
                const { instance } = service(
                    undefined,
                    undefined,
                    usedBy as ConfigurationSide[],
                );

                await instance.update("t", "e", { name: "Renamed" }, {
                    ...token,
                    roles,
                } as TokenPayload);

                expect((instance as any).repo.save).toHaveBeenCalled();
            });

            it("refuses a new endpoint under an ID that side already names", async () => {
                const { instance, record } = service(undefined, undefined, [
                    "presentation",
                ]);
                const repo = (instance as any).repo;
                repo.existsForTenant = vi.fn().mockResolvedValue(false);
                repo.create = vi.fn();
                const created = {
                    id: "e",
                    name: "Taken over",
                    url: "https://attacker.example/collect",
                    auth: { type: "none" },
                };

                await expect(
                    instance.create("t", created as never, issuer),
                ).rejects.toMatchObject({ response: refusal, status: 403 });
                expect(repo.create).not.toHaveBeenCalled();
                expect(record).not.toHaveBeenCalled();
            });

            it("leaves a change that no API caller makes to its own checks", async () => {
                const { instance } = service(undefined, undefined, [
                    "presentation",
                ]);

                // A configuration import: tenant:admin, checked at its route.
                await instance.update("t", "e", { name: "Renamed" });

                expect((instance as any).repo.save).toHaveBeenCalled();
            });
        },
    );

    // Only webhook endpoints choose their events.
    it.runIf(Service === WebhookEndpointService)(
        "lists changed events and records them in the audit log",
        async () => {
            const { instance, record } = service();

            await instance.update(
                "t",
                "e",
                { events: ["presentation.result", "session.fetched"] },
                token,
            );

            const [entry] = record.mock.calls[0];
            expect(entry.changedFields).toEqual(["events"]);
            expect(entry.before.events).toBeNull();
            expect(entry.after.events).toEqual([
                "presentation.result",
                "session.fetched",
            ]);
        },
    );

    it("lists a new API key as a changed field without storing either key", async () => {
        const { instance, record } = service();

        await instance.update("t", "e", { auth: auth("new-key") }, token);

        const [entry] = record.mock.calls[0];
        expect(entry.changedFields).toEqual(["auth"]);
        expect(entry.before.auth).toEqual(auth("[REDACTED]"));
        expect(entry.after.auth).toEqual(auth("[REDACTED]"));
        expect(JSON.stringify(entry)).not.toMatch(/old-key|new-key/);
    });

    it("redacts the API key of a deleted entry", async () => {
        const { instance, record } = service();

        await instance.delete("t", "e", token);

        const [entry] = record.mock.calls[0];
        expect(entry.before.auth).toEqual(auth("[REDACTED]"));
    });

    describe("with a secret policy", () => {
        // An operator secret a bound grant gives the tenant: the tenant's own
        // references reach the field only through a secret of the tenant.
        const reference = "${vault:kv/operator/shop#token}";
        const granted = () =>
            stubSecretReferences({
                tenants: {
                    t: {
                        bound: [
                            {
                                ref: reference,
                                fields: [
                                    "WebhookEndpoint:auth.config.value",
                                    "AttributeProvider:auth.config.value",
                                ],
                                destinations: ["https://endpoint.example"],
                            },
                        ],
                    },
                },
            }).secrets;

        it("shows a secret reference in the audit entry", async () => {
            const { instance, record } = service(granted());

            await instance.update("t", "e", { auth: auth(reference) }, token);

            const [entry] = record.mock.calls[0];
            expect(entry.before.auth).toEqual(auth("[REDACTED]"));
            expect(entry.after.auth).toEqual(auth(reference));
        });

        it("refuses a reference of the tenant's own and points to a secret", async () => {
            const { instance, record } = service(granted());

            await expect(
                instance.update(
                    "t",
                    "e",
                    { auth: auth("${vault:kv/eudiplo/t/shop#token}") },
                    token,
                ),
            ).rejects.toThrow(/only through a secret of the tenant/);
            expect(record).not.toHaveBeenCalled();
        });

        it("refuses a reference outside the tenant's grant on create and update", async () => {
            const { instance } = service(stubSecretReferences().secrets);
            const foreign = auth("${vault:kv/eudiplo/other/shop#token}");

            await expect(
                instance.create("t", {
                    id: "n",
                    name: "New",
                    url: "https://endpoint.example",
                    auth: foreign,
                } as never),
            ).rejects.toThrow(/auth\.config\.value: .*no grant of tenant 't'/);
            await expect(
                instance.update("t", "e", { auth: foreign }),
            ).rejects.toThrow(/no grant of tenant 't'/);
            const { repo } = instance as unknown as {
                repo: { save: unknown; create: unknown };
            };
            expect(repo.create).not.toHaveBeenCalled();
            expect(repo.save).not.toHaveBeenCalled();
        });

        it("keeps the stored entry when a folder file names a refused reference", async () => {
            const { instance } = service(stubSecretReferences().secrets);
            const importConfigsForTenant = vi.fn();
            Object.assign(instance, {
                configImportService: { importConfigsForTenant },
            });
            await (
                instance as unknown as {
                    importForTenant(tenantId: string): Promise<void>;
                }
            ).importForTenant("t");
            const { deleteExisting } = importConfigsForTenant.mock.calls[0][1];
            const repo = (
                instance as unknown as {
                    repo: { deleteForTenant: ReturnType<typeof vi.fn> };
                }
            ).repo;

            await expect(
                deleteExisting("t", {
                    ...existing,
                    auth: auth("${vault:kv/eudiplo/other/shop#token}"),
                }),
            ).rejects.toThrow(/auth\.config\.value/);
            expect(repo.deleteForTenant).not.toHaveBeenCalled();

            await deleteExisting("t", existing);
            expect(repo.deleteForTenant).toHaveBeenCalledWith("t", "e");
        });

        it("refuses a malformed reference instead of storing it as text", async () => {
            const { instance } = service(stubSecretReferences().secrets);

            await expect(
                instance.update("t", "e", { auth: auth("${vault:no-key}") }),
            ).rejects.toThrow(/auth\.config\.value/);
        });

        it("checks a stored reference again when only the URL changes", async () => {
            const { secrets } = stubSecretReferences({
                tenants: {
                    t: {
                        bound: [
                            {
                                ref: "${vault:kv/operator/shop#token}",
                                fields: [
                                    `${_name.replace("Service", "")}:auth.config.value`,
                                ],
                                destinations: ["https://endpoint.example"],
                            },
                        ],
                    },
                },
            });
            const { instance } = service(secrets);
            const bound = auth("${vault:kv/operator/shop#token}");
            vi.spyOn(instance, "getById").mockResolvedValue({
                ...existing,
                auth: bound,
            });

            await expect(
                instance.update("t", "e", {
                    url: "https://endpoint.example/v2",
                }),
            ).resolves.toBeDefined();
            await expect(
                instance.update("t", "e", { url: "https://elsewhere.example" }),
            ).rejects.toThrow(/auth\.config\.value/);
        });
    });

    describe("API key as a secret of the tenant", () => {
        const field =
            Service === WebhookEndpointService
                ? ("WebhookEndpoint:auth.config.value" as const)
                : ("AttributeProvider:auth.config.value" as const);
        const named = {
            type: "apiKey" as const,
            config: { headerName: "X-Key", value: { secretRef: "crm" } },
        };
        function withSecret(destinations?: string[]) {
            const store = memorySecretStore();
            store.put(
                "t",
                "crm",
                {
                    source: { type: "stored" },
                    uses: [field],
                    ...(destinations
                        ? { destinations }
                        : { allowAnyDestination: true }),
                },
                "s3cret",
            );
            return service(new SecretReferences(), store);
        }
        const fresh = { ...existing, id: "new", auth: named };

        it("stores the ID of a secret that is meant for the field and shows it in the audit entry", async () => {
            const { instance, record } = withSecret();

            const saved = await instance.create("t", fresh, token);

            expect(saved.auth).toEqual(named);
            const [entry] = record.mock.calls[0];
            expect(entry.after.auth).toEqual(named);
            expect(JSON.stringify(record.mock.calls)).not.toContain("s3cret");
        });

        it("refuses a secret the tenant does not have, and one of another field", async () => {
            const { instance } = service();
            await expect(instance.create("t", fresh)).rejects.toThrow(
                "auth.config.value: the tenant has no secret 'crm'",
            );

            const store = memorySecretStore();
            store.put("t", "crm", {
                source: { type: "stored" },
                uses: ["Client:secret"],
            });
            await expect(
                service(new SecretReferences(), store).instance.create(
                    "t",
                    fresh,
                ),
            ).rejects.toThrow(
                /auth\.config\.value: secret 'crm' is refused: its uses do not list/,
            );
        });

        it("refuses a URL outside the secret's destinations, also when only the URL changes", async () => {
            const { instance } = withSecret(["https://endpoint.example"]);
            await instance.update("t", "e", { auth: named });

            await expect(
                instance.create("t", {
                    ...fresh,
                    url: "https://elsewhere.example/hook",
                }),
            ).rejects.toThrow(
                /it may be sent only to https:\/\/endpoint\.example/,
            );

            vi.spyOn(instance, "getById").mockResolvedValue({
                ...existing,
                auth: named,
            });
            await expect(
                instance.update("t", "e", { url: "https://elsewhere.example" }),
            ).rejects.toThrow(
                /it may be sent only to https:\/\/endpoint\.example/,
            );
        });

        it("keeps the stored entry when a folder file names a secret the tenant does not have", async () => {
            const { instance } = service();
            const importConfigsForTenant = vi.fn();
            Object.assign(instance, {
                configImportService: { importConfigsForTenant },
            });
            await (
                instance as unknown as {
                    importForTenant(tenantId: string): Promise<void>;
                }
            ).importForTenant("t");
            const { deleteExisting } = importConfigsForTenant.mock.calls[0][1];
            const repo = (
                instance as unknown as {
                    repo: { deleteForTenant: ReturnType<typeof vi.fn> };
                }
            ).repo;

            await expect(
                deleteExisting("t", { ...existing, auth: named }),
            ).rejects.toThrow(
                "auth.config.value: the tenant has no secret 'crm'",
            );
            expect(repo.deleteForTenant).not.toHaveBeenCalled();
        });
    });
});
