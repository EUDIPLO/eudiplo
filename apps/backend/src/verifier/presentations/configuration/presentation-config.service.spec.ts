import { BadRequestException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { PresentationConfigReferences } from "../application/presentation-config-references.js";
import { PresentationConfigInUseError } from "../domain/presentation-config-reference.js";
import { PresentationConfigService } from "./presentation-config.service.js";
import { PresentationRegistrationCertificateService } from "./presentation-registration-certificate.service.js";

const trustedPid = {
    id: "pid",
    format: "dc+sd-jwt",
    meta: { vct_values: ["urn:eudi:pid:1"] },
    trusted_authorities: [
        { type: "etsi_tl", values: [{ trustListId: "pid-issuers" }] },
    ],
};
const { trusted_authorities: _, ...untrustedPid } = trustedPid;

function setup(
    options: {
        stored?: unknown[];
        storedAllowUntrustedIssuers?: boolean;
        validate?: ReturnType<typeof vi.fn>;
        registrationCertificates?: unknown;
        unregistered?: ReturnType<typeof vi.fn>;
    } = {},
) {
    const repository = {
        save: vi.fn(async (config) => config),
        delete: vi.fn(),
        findOneBy: vi.fn().mockResolvedValue({
            id: "pid",
            tenantId: "tenant",
            dcql_query: { credentials: options.stored ?? [trustedPid] },
            allowUntrustedIssuers: options.storedAllowUntrustedIssuers ?? false,
        }),
    };
    const configImportService = { importConfigsForTenant: vi.fn() };
    const auditLogService = { record: vi.fn() };
    const registrationCertificates = options.registrationCertificates ?? {
        validate: options.validate ?? vi.fn(),
        validateOverasking: vi.fn(),
    };
    const federationTrustAnchors = {
        unregistered:
            options.unregistered ?? vi.fn().mockResolvedValue([] as string[]),
    };
    const references = new PresentationConfigReferences();
    const service = new PresentationConfigService(
        repository as any,
        registrationCertificates as any,
        configImportService as any,
        { register: vi.fn() } as any,
        auditLogService as any,
        federationTrustAnchors as any,
        references,
    );
    return {
        service,
        repository,
        configImportService,
        registrationCertificates,
        federationTrustAnchors,
        references,
        auditLogService,
    };
}

describe("PresentationConfigService trusted authorities", () => {
    it("stores a config whose credential queries have trusted_authorities", async () => {
        const { service, repository } = setup();

        await service.storePresentationConfig("tenant", {
            id: "pid",
            dcql_query: { credentials: [trustedPid] },
        } as any);

        expect(repository.save).toHaveBeenCalled();
    });

    it("rejects a config naming federation trust anchors without pinned keys", async () => {
        const unregistered = vi
            .fn()
            .mockResolvedValue(["https://ta.example.org"]);
        const { service, repository } = setup({ unregistered });

        await expect(
            service.storePresentationConfig("tenant", {
                id: "pid",
                dcql_query: {
                    credentials: [
                        {
                            ...untrustedPid,
                            trusted_authorities: [
                                {
                                    type: "openid_federation",
                                    values: ["https://ta.example.org"],
                                },
                            ],
                        },
                    ],
                },
            } as any),
        ).rejects.toThrow(
            "OpenID Federation trust anchors without pinned keys: https://ta.example.org",
        );
        expect(unregistered).toHaveBeenCalledWith("tenant", [
            "https://ta.example.org",
        ]);
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("rejects a new config without trusted_authorities", async () => {
        const { service, repository } = setup();

        await expect(
            service.storePresentationConfig("tenant", {
                id: "pid",
                dcql_query: { credentials: [untrustedPid] },
            } as any),
        ).rejects.toThrow(BadRequestException);
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("rejects an update that leaves a stored config without trusted_authorities", async () => {
        const { service, repository } = setup({ stored: [untrustedPid] });

        await expect(
            service.updatePresentationConfig("pid", "tenant", {
                description: "renamed",
            }),
        ).rejects.toThrow(
            "Credential queries without trusted_authorities: pid.",
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("stores a config without trusted_authorities that sets allowUntrustedIssuers", async () => {
        const { service, repository } = setup();

        await service.storePresentationConfig("tenant", {
            id: "pid",
            allowUntrustedIssuers: true,
            dcql_query: { credentials: [untrustedPid] },
        } as any);

        expect(repository.save).toHaveBeenCalled();
    });

    it("turns a stored opt-in off when a replacing config leaves allowUntrustedIssuers out", async () => {
        const { service, repository } = setup({
            storedAllowUntrustedIssuers: true,
        });

        await service.storePresentationConfig("tenant", {
            id: "pid",
            dcql_query: { credentials: [trustedPid] },
        } as any);

        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ allowUntrustedIssuers: false }),
        );
    });

    it("stores dropUnrequestedClaims and turns it off when a replacing config leaves it out", async () => {
        const { service, repository } = setup();
        const config = { id: "pid", dcql_query: { credentials: [trustedPid] } };

        await service.storePresentationConfig("tenant", {
            ...config,
            dropUnrequestedClaims: true,
        } as any);
        await service.storePresentationConfig("tenant", config as any);

        expect(
            repository.save.mock.calls.map(
                ([saved]: any[]) => saved.dropUnrequestedClaims,
            ),
        ).toEqual([true, false]);
    });

    it("keeps a stored opt-in on an update that does not name allowUntrustedIssuers", async () => {
        const { service, repository } = setup({
            stored: [untrustedPid],
            storedAllowUntrustedIssuers: true,
        });

        await service.updatePresentationConfig("pid", "tenant", {
            description: "renamed",
        } as any);

        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ allowUntrustedIssuers: true }),
        );
    });

    it("rejects an update that turns allowUntrustedIssuers off while a query has no trusted_authorities", async () => {
        const { service, repository } = setup({
            stored: [untrustedPid],
            storedAllowUntrustedIssuers: true,
        });

        await expect(
            service.updatePresentationConfig("pid", "tenant", {
                allowUntrustedIssuers: false,
            } as any),
        ).rejects.toThrow(
            "Credential queries without trusted_authorities: pid.",
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("keeps the stored config when an imported file has no trusted_authorities", async () => {
        const { service, repository, configImportService } = setup();
        await (service as any).importForTenant("tenant");
        const { deleteExisting } =
            configImportService.importConfigsForTenant.mock.calls[0][1];

        await expect(
            deleteExisting("tenant", {
                id: "pid",
                dcql_query: { credentials: [untrustedPid] },
            }),
        ).rejects.toThrow(BadRequestException);
        expect(repository.delete).not.toHaveBeenCalled();
    });
});

describe("PresentationConfigService imported registration certificate", () => {
    const overasking = () =>
        vi.fn(async () => {
            throw new BadRequestException(
                "Registration certificate does not authorize the requested DCQL credentials",
            );
        });

    it("refuses to store a config whose imported certificate fails its checks", async () => {
        const validate = overasking();
        const { service, repository } = setup({ validate });

        await expect(
            service.storePresentationConfig("tenant", {
                id: "pid",
                dcql_query: { credentials: [trustedPid] },
                registration_cert: { jwt: "imported" },
            } as any),
        ).rejects.toThrow(
            "Registration certificate does not authorize the requested DCQL credentials",
        );
        expect(validate).toHaveBeenCalledWith(
            expect.objectContaining({
                id: "pid",
                tenantId: "tenant",
                registration_cert: { jwt: "imported" },
            }),
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("checks the certificate when an update changes it or the DCQL query", async () => {
        const { service, repository } = setup({
            validate: overasking(),
        });

        await expect(
            service.updatePresentationConfig("pid", "tenant", {
                registration_cert: { jwt: "imported" },
            } as any),
        ).rejects.toThrow(BadRequestException);
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("checks the stored certificate against a changed access key chain", async () => {
        const validate = overasking();
        const { service, repository } = setup({ validate });
        repository.findOneBy.mockResolvedValue({
            id: "pid",
            tenantId: "tenant",
            dcql_query: { credentials: [trustedPid] },
            registration_cert: { jwt: "stored" },
        });

        await expect(
            service.updatePresentationConfig("pid", "tenant", {
                accessKeyChainId: "other",
            } as any),
        ).rejects.toThrow(BadRequestException);
        expect(validate).toHaveBeenCalledWith(
            expect.objectContaining({
                accessKeyChainId: "other",
                registration_cert: { jwt: "stored" },
            }),
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("checks the stored certificate against a changed DCQL query", async () => {
        const validate = overasking();
        const { service, repository } = setup({ validate });
        repository.findOneBy.mockResolvedValue({
            id: "pid",
            tenantId: "tenant",
            dcql_query: { credentials: [trustedPid] },
            registration_cert: { jwt: "stored" },
        });
        const widened = {
            credentials: [{ ...trustedPid, claims: [{ path: ["age"] }] }],
        };

        await expect(
            service.updatePresentationConfig("pid", "tenant", {
                dcql_query: widened,
            } as any),
        ).rejects.toThrow(BadRequestException);
        expect(validate).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: "tenant",
                registration_cert: { jwt: "stored" },
                dcql_query: widened,
            }),
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("does not import a new file whose certificate is refused", async () => {
        const { service, repository, configImportService } = setup({
            validate: overasking(),
        });
        await (service as any).importForTenant("tenant");
        const { processItem } =
            configImportService.importConfigsForTenant.mock.calls[0][1];

        await expect(
            processItem("tenant", {
                id: "new",
                dcql_query: { credentials: [trustedPid] },
                registration_cert: { jwt: "imported" },
            }),
        ).rejects.toThrow(BadRequestException);
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("keeps the stored config when an imported file has a refused certificate", async () => {
        const validate = overasking();
        const { service, repository, configImportService } = setup({
            validate,
        });
        await (service as any).importForTenant("tenant");
        const { deleteExisting } =
            configImportService.importConfigsForTenant.mock.calls[0][1];

        await expect(
            deleteExisting("tenant", {
                id: "pid",
                dcql_query: { credentials: [trustedPid] },
                registration_cert: { jwt: "imported" },
            }),
        ).rejects.toThrow(BadRequestException);
        expect(validate).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: "tenant",
                registration_cert: { jwt: "imported" },
            }),
        );
        expect(repository.delete).not.toHaveBeenCalled();
    });

    it("checks the certificate with the config's allowOverasking and turns an omitted opt-in off on replace", async () => {
        const validate = vi.fn();
        const { service, repository } = setup({ validate });

        await service.storePresentationConfig("tenant", {
            id: "pid",
            allowOverasking: true,
            dcql_query: { credentials: [trustedPid] },
            registration_cert: { jwt: "imported" },
        } as any);
        expect(validate).toHaveBeenLastCalledWith(
            expect.objectContaining({ allowOverasking: true }),
        );

        await service.storePresentationConfig("tenant", {
            id: "pid",
            dcql_query: { credentials: [trustedPid] },
            registration_cert: { jwt: "imported" },
        } as any);
        expect(validate).toHaveBeenLastCalledWith(
            expect.objectContaining({ allowOverasking: false }),
        );
        expect(repository.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ allowOverasking: false }),
        );
    });

    describe("turning allowOverasking off", () => {
        const unsigned = (payload: Record<string, unknown>) =>
            `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.`;
        const certificate = (vct: string, exp: number) =>
            unsigned({
                exp,
                credentials: [
                    { format: "dc+sd-jwt", meta: { vct_values: [vct] } },
                ],
            });
        const now = () => Math.floor(Date.now() / 1000);

        function withStoredCertificate(jwt: string) {
            const registrationCertificates =
                new PresentationRegistrationCertificateService(
                    { publicUrl: "https://eudiplo.example" },
                    {
                        find: vi
                            .fn()
                            .mockRejectedValue(new NotFoundException("none")),
                    } as never,
                    {
                        setContext: vi.fn(),
                        warn: vi.fn(),
                        error: vi.fn(),
                    } as never,
                );
            const validate = vi.spyOn(registrationCertificates, "validate");
            const context = setup({ registrationCertificates });
            context.repository.findOneBy.mockResolvedValue({
                id: "pid",
                tenantId: "tenant",
                dcql_query: { credentials: [trustedPid] },
                registration_cert: { jwt },
                allowOverasking: true,
            });
            return { ...context, validate };
        }

        it("is refused while the stored certificate overasks", async () => {
            const { service, repository, validate } = withStoredCertificate(
                certificate("urn:other", now() + 3600),
            );

            await expect(
                service.updatePresentationConfig("pid", "tenant", {
                    allowOverasking: false,
                } as any),
            ).rejects.toThrow(
                "Registration certificate does not authorize the requested DCQL credentials",
            );
            expect(validate).not.toHaveBeenCalled();
            expect(repository.save).not.toHaveBeenCalled();
        });

        it("saves when the stored certificate covers the query but has expired", async () => {
            const { service, repository } = withStoredCertificate(
                certificate("urn:eudi:pid:1", now() - 3600),
            );

            await service.updatePresentationConfig("pid", "tenant", {
                allowOverasking: false,
            } as any);

            expect(repository.save).toHaveBeenCalledWith(
                expect.objectContaining({ allowOverasking: false }),
            );
        });

        it("still refuses an expired certificate when the update also replaces it", async () => {
            const { service, repository } = withStoredCertificate(
                certificate("urn:eudi:pid:1", now() + 3600),
            );

            await expect(
                service.updatePresentationConfig("pid", "tenant", {
                    allowOverasking: false,
                    registration_cert: {
                        jwt: certificate("urn:eudi:pid:1", now() - 3600),
                    },
                } as any),
            ).rejects.toThrow("Registration certificate is expired");
            expect(repository.save).not.toHaveBeenCalled();
        });

        it("lets a folder import replace a stored config with an overasking certificate only with allowOverasking", async () => {
            const { service, repository, configImportService } =
                withStoredCertificate(
                    certificate("urn:eudi:pid:1", now() + 3600),
                );
            await (service as any).importForTenant("tenant");
            const { deleteExisting, processItem } =
                configImportService.importConfigsForTenant.mock.calls[0][1];
            const file = {
                id: "pid",
                dcql_query: { credentials: [trustedPid] },
                registration_cert: {
                    jwt: certificate("urn:other", now() + 3600),
                },
            };

            await expect(deleteExisting("tenant", file)).rejects.toThrow(
                "Registration certificate does not authorize the requested DCQL credentials: pid.",
            );
            expect(repository.delete).not.toHaveBeenCalled();

            const optedIn = { ...file, allowOverasking: true };
            await deleteExisting("tenant", optedIn);
            expect(repository.delete).toHaveBeenCalledWith({
                id: "pid",
                tenantId: "tenant",
            });
            await processItem("tenant", optedIn);
            expect(repository.save).toHaveBeenCalledWith(
                expect.objectContaining({
                    id: "pid",
                    allowOverasking: true,
                    registration_cert: optedIn.registration_cert,
                }),
            );
        });
    });

    it("keeps a stored allowOverasking on an update that does not name it, without checking the certificate", async () => {
        const validate = overasking();
        const { service, repository, registrationCertificates } = setup({
            validate,
        });
        repository.findOneBy.mockResolvedValue({
            id: "pid",
            tenantId: "tenant",
            dcql_query: { credentials: [trustedPid] },
            registration_cert: { jwt: "stored" },
            allowOverasking: true,
        });

        await service.updatePresentationConfig("pid", "tenant", {
            description: "renamed",
        });

        expect(validate).not.toHaveBeenCalled();
        expect(
            (registrationCertificates as { validateOverasking: unknown })
                .validateOverasking,
        ).not.toHaveBeenCalled();
        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ allowOverasking: true }),
        );
    });

    it("does not check the certificate when an update leaves it and the DCQL query alone", async () => {
        const validate = overasking();
        const { service, repository } = setup({ validate });

        await service.updatePresentationConfig("pid", "tenant", {
            description: "renamed",
        });

        expect(validate).not.toHaveBeenCalled();
        expect(repository.save).toHaveBeenCalled();
    });
});

describe("PresentationConfigService transaction data", () => {
    const mdl = {
        id: "mdl",
        format: "mso_mdoc",
        meta: { doctype_value: "org.iso.18013.5.1.mDL" },
        trusted_authorities: trustedPid.trusted_authorities,
    };
    const payment = (credential_ids: string[]) => ({
        type: "urn:eudi:sca:payment:1",
        credential_ids,
        payload: {
            transaction_id: "t-1",
            payee: { name: "Shop", id: "shop" },
            currency: "EUR",
            amount: 1,
        },
    });

    it("stores transaction data referencing SD-JWT VC queries", async () => {
        const { service, repository } = setup();

        await service.storePresentationConfig("tenant", {
            id: "pid",
            dcql_query: { credentials: [trustedPid, mdl] },
            transaction_data: [payment(["pid"])],
        } as any);

        expect(repository.save).toHaveBeenCalled();
    });

    it.each([
        [
            "an id outside the DCQL query",
            ["pid", "card"],
            "transaction_data[0].credential_ids names ids that are not in the DCQL query: card",
        ],
        [
            "only mdoc queries",
            ["mdl"],
            "transaction_data[0].credential_ids names credential queries that are not dc+sd-jwt: mdl; EUDIPLO checks transaction data only in SD-JWT VC presentations",
        ],
        [
            "an mdoc query next to an SD-JWT VC query",
            ["pid", "mdl"],
            "transaction_data[0].credential_ids names credential queries that are not dc+sd-jwt: mdl; EUDIPLO checks transaction data only in SD-JWT VC presentations",
        ],
        [
            "no query",
            [],
            "transaction_data[0].credential_ids names no credential query",
        ],
    ])(
        "rejects transaction data that references %s",
        async (_, credentialIds, message) => {
            const { service, repository } = setup();

            await expect(
                service.storePresentationConfig("tenant", {
                    id: "pid",
                    dcql_query: { credentials: [trustedPid, mdl] },
                    transaction_data: [payment(credentialIds)],
                } as any),
            ).rejects.toThrow(new BadRequestException(message));
            expect(repository.save).not.toHaveBeenCalled();
        },
    );

    it("rejects an update that removes the query the stored transaction data references", async () => {
        const { service, repository } = setup();
        repository.findOneBy.mockResolvedValue({
            id: "pid",
            tenantId: "tenant",
            dcql_query: { credentials: [trustedPid] },
            transaction_data: [payment(["pid"])],
        });

        await expect(
            service.updatePresentationConfig("pid", "tenant", {
                dcql_query: { credentials: [mdl] },
            } as any),
        ).rejects.toThrow(
            "transaction_data[0].credential_ids names ids that are not in the DCQL query: pid",
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    it("rejects a startup import file before deleting the stored config", async () => {
        const { service, configImportService, repository } = setup();
        await (service as any).importForTenant("tenant");
        const [, options] = configImportService.importConfigsForTenant.mock
            .calls[0] as [string, { deleteExisting: Function }];

        await expect(
            options.deleteExisting("tenant", {
                id: "pid",
                dcql_query: { credentials: [trustedPid, mdl] },
                transaction_data: [payment(["mdl"])],
            }),
        ).rejects.toThrow(BadRequestException);
        expect(repository.delete).not.toHaveBeenCalled();
    });
});

describe("PresentationConfigService audit log", () => {
    it("records a change of allowedOrigins and readerAuth", async () => {
        const { service, auditLogService } = setup();

        await service.updatePresentationConfig(
            "pid",
            "tenant",
            { allowedOrigins: ["https://shop.example"], readerAuth: true },
            { sub: "admin", client: { clientId: "admin" } } as any,
        );

        expect(auditLogService.record).toHaveBeenCalledWith(
            expect.objectContaining({
                actionType: "presentation_config_updated",
                changedFields: expect.arrayContaining([
                    "allowedOrigins",
                    "readerAuth",
                ]),
                after: expect.objectContaining({
                    allowedOrigins: ["https://shop.example"],
                }),
            }),
        );
    });
});

describe("PresentationConfigService unknown config", () => {
    it("answers 404 for an unknown ID on read, update and delete", async () => {
        const { service, repository } = setup();
        repository.findOneBy.mockResolvedValue(null);

        for (const call of [
            () => service.getPresentationConfig("missing", "tenant"),
            () =>
                service.updatePresentationConfig("missing", "tenant", {
                    description: "x",
                } as any),
            () => service.deletePresentationConfig("missing", "tenant"),
        ]) {
            const error = await call().catch((e: unknown) => e);
            expect(error).toBeInstanceOf(NotFoundException);
            expect((error as NotFoundException).message).toBe(
                'Presentation config "missing" not found',
            );
        }
        expect(repository.save).not.toHaveBeenCalled();
        expect(repository.delete).not.toHaveBeenCalled();
    });

    it("does not report a failing lookup as not found", async () => {
        const { service, repository } = setup();
        repository.findOneBy.mockRejectedValue(new Error("connection lost"));

        await expect(
            service.getPresentationConfig("pid", "tenant"),
        ).rejects.toThrow("connection lost");
    });
});

describe("PresentationConfigService delete", () => {
    const naming = {
        kind: "IssuancePolicy" as const,
        findReferences: vi
            .fn()
            .mockResolvedValue([{ kind: "IssuancePolicy", id: "high" }]),
        namesPresentationConfig: () => true,
    };

    it("refuses while other configurations name the config, and records nothing", async () => {
        const { service, repository, references, auditLogService } = setup();
        references.register(naming);

        const error = await service
            .deletePresentationConfig("pid", "tenant")
            .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(PresentationConfigInUseError);
        expect((error as PresentationConfigInUseError).references).toEqual([
            { kind: "IssuancePolicy", id: "high" },
        ]);
        expect(naming.findReferences).toHaveBeenCalledWith("tenant", "pid");
        expect(repository.delete).not.toHaveBeenCalled();
        expect(auditLogService.record).not.toHaveBeenCalled();
    });

    it("deletes a config that nothing names", async () => {
        const { service, repository } = setup();

        await service.deletePresentationConfig("pid", "tenant");

        expect(repository.delete).toHaveBeenCalledOnce();
    });

    it("skips the check when the caller did it", async () => {
        const { service, repository, references } = setup();
        references.register(naming);

        await service.deletePresentationConfig(
            "pid",
            "tenant",
            undefined,
            undefined,
            { checkReferences: false },
        );

        expect(repository.delete).toHaveBeenCalledOnce();
    });
});
