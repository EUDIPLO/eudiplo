import { describe, expect, it, vi } from "vitest";
import { stubSecretReferences } from "../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../test/secrets/tenant-secret-test-store.js";
import { effectiveRoles, Role } from "../../../auth/roles/role.enum.js";
import type { TokenPayload } from "../../../auth/token.decorator.js";
import { SecretReferences } from "../../../platform/secrets/application/secret-references.js";
import { SecretFieldValues } from "../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import type { ConfigurationSide } from "../../../shared/domain/configuration-side.js";
import { ConflictError } from "../../../shared/domain/conflict-error.js";
import { AttributeProviderService } from "../attribute-provider/attribute-provider.service.js";
import { WebhookEndpointReferences } from "./application/webhook-endpoint-references.js";
import { WebhookEndpointKeptForOtherSide } from "./application/webhook-endpoint-sides.js";
import { WebhookEndpointInUseError } from "./domain/webhook-endpoint-reference.js";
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
            // No configuration names it; each service has its own lookup.
            references: {
                find: vi.fn().mockResolvedValue([]),
                configurationsNaming: vi.fn().mockResolvedValue([]),
            },
            secrets,
            secretValues: new SecretFieldValues(secretStore.repo, secrets),
            // Webhook endpoints only: the sides they are kept for.
            sides: { claim: vi.fn() },
            offerUse: { isMarked: vi.fn().mockResolvedValue(false) },
        }) as WebhookEndpointService;
        vi.spyOn(instance, "getById").mockResolvedValue(existing);
        return { instance, record };
    }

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

describe("WebhookEndpointService recorded sides", () => {
    const stored = {
        id: "e",
        tenantId: "t",
        name: "Endpoint",
        url: "https://endpoint.example",
        description: null,
        auth: { type: "none" as const },
        sides: [] as ConfigurationSide[],
    };
    const fresh = { ...stored, id: "new", sides: undefined };
    const caller = (...roles: Role[]) =>
        ({
            client: { clientId: "caller" },
            roles: effectiveRoles(roles),
        }) as unknown as TokenPayload;
    const issuer = caller(Role.Issuances);

    function service(marked = false) {
        const secrets = new SecretReferences();
        const instance = Object.assign(
            Object.create(WebhookEndpointService.prototype),
            {
                repo: {
                    findForTenant: vi.fn(async (_t: string, id: string) =>
                        id === stored.id ? stored : null,
                    ),
                    existsForTenant: vi.fn(
                        async (_t: string, id: string) => id === stored.id,
                    ),
                    create: vi.fn(async (value) => value),
                    save: vi.fn(async (value) => value),
                    deleteForTenant: vi.fn(),
                },
                tenantActionLogService: { record: vi.fn() },
                outboundUrlPolicyService: { assertSafeUrl: vi.fn() },
                secrets,
                secretValues: new SecretFieldValues(
                    memorySecretStore().repo,
                    secrets,
                ),
                sides: { claim: vi.fn() },
                offerUse: { isMarked: vi.fn().mockResolvedValue(marked) },
                references: new WebhookEndpointReferences(),
            },
        ) as WebhookEndpointService;
        const internals = instance as unknown as {
            repo: Record<
                "create" | "save" | "deleteForTenant",
                ReturnType<typeof vi.fn>
            >;
            sides: { claim: ReturnType<typeof vi.fn> };
            tenantActionLogService: { record: ReturnType<typeof vi.fn> };
            outboundUrlPolicyService: { assertSafeUrl: unknown };
            configImportService: unknown;
            importForTenant(tenantId: string): Promise<void>;
        };
        return { instance, internals };
    }

    it.each([
        ["issuance:manage alone", [Role.Issuances], ["issuance"]],
        ["presentation:manage alone", [Role.Presentations], ["presentation"]],
        ["both manage roles", [Role.Issuances, Role.Presentations], []],
        ["tenant:admin", [Role.TenantAdmin], []],
    ] as [string, Role[], ConfigurationSide[]][])(
        "records the side of a creator with %s",
        async (_name, roles, sides) => {
            const { instance, internals } = service();

            await instance.create("t", fresh, caller(...roles));

            expect(internals.repo.create).toHaveBeenCalledWith(
                expect.objectContaining({ id: "new", sides }),
            );
        },
    );

    it("names the recorded sides in the entries of a creation and a deletion", async () => {
        const { instance, internals } = service();
        internals.repo.create.mockImplementation(async (data) => data);
        internals.repo.deleteForTenant = vi.fn();
        vi.spyOn(instance, "getById").mockResolvedValue({
            ...stored,
            sides: ["presentation"],
        } as never);

        await instance.create("t", fresh, issuer);
        await instance.delete("t", "e", caller(Role.Presentations));

        const [created, deleted] =
            internals.tenantActionLogService.record.mock.calls.map(
                ([entry]) => entry,
            );
        expect(created).toMatchObject({
            actionType: "webhook_endpoint_created",
            after: { id: "new", sides: ["issuance"] },
        });
        expect(created.changedFields).toContain("sides");
        expect(deleted).toMatchObject({
            actionType: "webhook_endpoint_deleted",
            before: { id: "e", sides: ["presentation"] },
        });
    });

    it("records no side for an endpoint that no API caller creates", async () => {
        const { instance, internals } = service();

        await instance.create("t", fresh);

        expect(internals.repo.create).toHaveBeenCalledWith(
            expect.objectContaining({ sides: [] }),
        );
    });

    it.each([
        ["both manage roles", [Role.Issuances, Role.Presentations]],
        ["issuance:manage alone", [Role.Issuances]],
    ] as [string, Role[]][])(
        "keeps an endpoint created under an ID that offers named for issuance, with %s",
        async (_name, roles) => {
            const { instance, internals } = service(true);

            await instance.create("t", fresh, caller(...roles));

            expect(internals.repo.create).toHaveBeenCalledWith(
                expect.objectContaining({ sides: ["issuance"] }),
            );
        },
    );

    it("records the side of a caller that manages one side alone on the endpoint it changes, before the change", async () => {
        const { instance, internals } = service();

        await instance.update("t", "e", { name: "Renamed" }, issuer, {
            requestId: "request-1",
        });

        expect(internals.sides.claim).toHaveBeenCalledExactlyOnceWith(
            "t",
            "e",
            "issuance",
            {
                manages: ["issuance"],
                actor: expect.objectContaining({
                    type: "client",
                    id: "caller",
                }),
                requestId: "request-1",
            },
        );
        expect(internals.sides.claim.mock.invocationCallOrder[0]).toBeLessThan(
            internals.repo.save.mock.invocationCallOrder[0],
        );
    });

    it.each([
        [
            "a caller that manages both sides",
            (s: WebhookEndpointService) =>
                s.update(
                    "t",
                    "e",
                    { name: "Renamed" },
                    caller(Role.Issuances, Role.Presentations),
                ),
        ],
        [
            "a request that changes nothing",
            (s: WebhookEndpointService) =>
                s.update("t", "e", { name: stored.name }, issuer),
        ],
        [
            "a change that no API caller makes",
            (s: WebhookEndpointService) =>
                s.update("t", "e", { name: "Renamed" }),
        ],
    ])("records no side for %s", async (_name, change) => {
        const { instance, internals } = service();

        await change(instance);

        expect(internals.sides.claim).not.toHaveBeenCalled();
        expect(internals.repo.save).toHaveBeenCalled();
    });

    it("records no side for a change that its address check refuses", async () => {
        const { instance, internals } = service();
        internals.outboundUrlPolicyService.assertSafeUrl = vi.fn(async () => {
            throw new Error("refused address");
        });

        await expect(
            instance.update(
                "t",
                "e",
                { url: "https://internal.example" },
                issuer,
            ),
        ).rejects.toThrow("refused address");

        expect(internals.sides.claim).not.toHaveBeenCalled();
        expect(internals.repo.save).not.toHaveBeenCalled();
    });

    it("passes on the conflict of an endpoint that kept changing, and changes nothing", async () => {
        const { instance, internals } = service();
        const conflict = new ConflictError("changed meanwhile");
        internals.sides.claim.mockRejectedValue(conflict);

        await expect(
            instance.update("t", "e", { name: "Renamed" }, issuer),
        ).rejects.toBe(conflict);
        expect(internals.repo.save).not.toHaveBeenCalled();
    });

    it("leaves the sides out of the entry of a change, which has an entry of its own for them", async () => {
        const { instance, internals } = service();
        internals.repo.save.mockResolvedValue({
            ...stored,
            name: "Renamed",
            sides: ["issuance"],
        });

        await instance.update("t", "e", { name: "Renamed" }, issuer);

        const entry = internals.tenantActionLogService.record.mock.calls[0][0];
        expect(entry.changedFields).toEqual(["name"]);
        expect(entry.before).not.toHaveProperty("sides");
        expect(entry.after).not.toHaveProperty("sides");
    });

    it("answers 403 and changes nothing when the other side was recorded since the caller was checked", async () => {
        const { instance, internals } = service();
        internals.sides.claim.mockRejectedValue(
            new WebhookEndpointKeptForOtherSide("e", "presentation"),
        );

        await expect(
            instance.update("t", "e", { name: "Renamed" }, issuer),
        ).rejects.toMatchObject({
            status: 403,
            response: {
                errorCode: "REFERENCED_BY_OTHER_SIDE",
                message:
                    'Webhook endpoint "e" is used for presentations, so this also needs the role presentation:manage.',
            },
        });
        expect(internals.repo.save).not.toHaveBeenCalled();
    });

    it("keeps the recorded sides of an endpoint that a folder file replaces", async () => {
        const { instance, internals } = service();
        const importConfigsForTenant = vi.fn();
        internals.configImportService = { importConfigsForTenant };
        vi.spyOn(instance, "getById").mockResolvedValue({
            ...stored,
            sides: ["presentation"],
        } as never);
        (
            internals.repo as unknown as {
                findForTenant: ReturnType<typeof vi.fn>;
            }
        ).findForTenant.mockResolvedValue({
            ...stored,
            sides: ["presentation"],
        });
        await internals.importForTenant("t");
        const { deleteExisting, processItem } =
            importConfigsForTenant.mock.calls[0][1];
        const file = { ...stored, sides: undefined };

        await deleteExisting("t", file);
        (
            internals.repo as unknown as {
                existsForTenant: ReturnType<typeof vi.fn>;
            }
        ).existsForTenant.mockResolvedValue(false);
        await processItem("t", file);

        expect(internals.repo.create).toHaveBeenCalledWith(
            expect.objectContaining({ id: "e", sides: ["presentation"] }),
        );
    });
});

describe("WebhookEndpointService delete", () => {
    const stored = { id: "e", tenantId: "t", name: "Endpoint", sides: [] };

    function service() {
        const references = new WebhookEndpointReferences();
        const deleteForTenant = vi.fn();
        const record = vi.fn();
        const instance = Object.assign(
            Object.create(WebhookEndpointService.prototype),
            {
                repo: { deleteForTenant },
                tenantActionLogService: { record },
                references,
            },
        ) as WebhookEndpointService;
        vi.spyOn(instance, "getById").mockResolvedValue(stored as never);
        return { instance, references, deleteForTenant, record };
    }

    it("refuses while configurations name the endpoint, and records nothing", async () => {
        const { instance, references, deleteForTenant, record } = service();
        references.registerConfigurations(async () => [
            { kind: "CredentialConfig", id: "card" },
        ]);

        const error = await instance.delete("t", "e").catch((e: unknown) => e);

        expect(error).toBeInstanceOf(WebhookEndpointInUseError);
        expect((error as WebhookEndpointInUseError).references).toEqual([
            { kind: "CredentialConfig", id: "card" },
        ]);
        expect(deleteForTenant).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
    });

    it("deletes an endpoint that only offers, sessions or events use", async () => {
        const { instance, references, deleteForTenant } = service();
        references.register(async () => ["issuance"]);

        await instance.delete("t", "e");

        expect(deleteForTenant).toHaveBeenCalledOnce();
    });

    it("skips the check when the caller did it", async () => {
        const { instance, references, deleteForTenant } = service();
        references.registerConfigurations(async () => [
            { kind: "CredentialConfig", id: "card" },
        ]);

        await instance.delete("t", "e", undefined, undefined, {
            checkReferences: false,
        });

        expect(deleteForTenant).toHaveBeenCalledOnce();
    });
});
