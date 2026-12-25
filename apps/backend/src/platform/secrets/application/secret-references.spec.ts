import {
    parseSecretReference,
    type SecretReference,
} from "@eudiplo/config-format/config-values.js";
import { describe, expect, it } from "vitest";
import { stubSecretReferences } from "../../../../test/secrets/secret-test-sources.js";
import {
    SecretMissingError,
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
} from "../domain/secret-errors.js";
import { secretIdentity } from "../domain/secret-identity.js";
import type { SecretUse } from "../domain/secret-use.js";
import type { SecretSourceOwners } from "../ports/secret-source-owners.js";
import { SecretReferences } from "./secret-references.js";

const use: SecretUse = {
    scope: { type: "tenant", tenantId: "acme" },
    field: "Client:secret",
};
/** A field that sends its value to an address the resource names. */
const webhook: SecretUse = {
    scope: { type: "tenant", tenantId: "acme" },
    field: "WebhookEndpoint:auth.config.value",
    destination: "https://shop.example/hook",
};
const own = "${vault:kv/eudiplo/acme/shop#token}";

describe("SecretReferences", () => {
    it("treats every value as a literal without a policy", async () => {
        const secrets = new SecretReferences();

        expect(secrets.enabled).toBe(false);
        expect(secrets.isReference(own)).toBe(false);
        await expect(
            secrets.assertAllowed("${vault:kv/other#x}", use),
        ).resolves.toBeUndefined();
        expect((await secrets.valueOf(own, use)).reveal()).toBe(own);
    });

    it("resolves a granted reference and passes a literal through", async () => {
        const { secrets, vault } = stubSecretReferences();
        vault.values.set("kv/eudiplo/acme/shop#token", "s3cret");

        expect(secrets.enabled).toBe(true);
        expect(secrets.isReference(own)).toBe(true);
        expect(secrets.isReference("plain-key")).toBe(false);
        expect((await secrets.valueOf(own, use)).reveal()).toBe("s3cret");
        expect((await secrets.valueOf("plain-key", use)).reveal()).toBe(
            "plain-key",
        );
    });

    it("shows only well-formed references", () => {
        expect(new SecretReferences().isShown(own)).toBe(false);
        const { secrets } = stubSecretReferences();
        expect(secrets.isShown(own)).toBe(true);
        expect(secrets.isShown("${vault:kv}")).toBe(false);
        expect(secrets.isShown("${foo:bar}")).toBe(false);
        expect(secrets.isShown("plain-key")).toBe(false);
    });

    it("checks references before they are stored, without reading them", async () => {
        const { secrets, vault } = stubSecretReferences();

        await expect(secrets.assertAllowed(own, use)).resolves.toBeUndefined();
        await expect(
            secrets.assertAllowed("plain-key", use),
        ).resolves.toBeUndefined();
        await expect(
            secrets.assertAllowed("${vault:kv/eudiplo/bob/shop#token}", use),
        ).rejects.toThrow(SecretReferenceRefusedError);
        // A malformed reference is refused rather than kept as text.
        await expect(secrets.assertAllowed("${vault:kv}", use)).rejects.toThrow(
            SecretReferenceInvalidError,
        );
        await expect(secrets.assertAllowed("${foo:bar}", use)).rejects.toThrow(
            SecretReferenceInvalidError,
        );
        expect(vault.reads).toBe(0);
    });

    it("reports a granted reference without a value as missing", async () => {
        const { secrets } = stubSecretReferences();

        await expect(secrets.valueOf(own, use)).rejects.toBeInstanceOf(
            SecretMissingError,
        );
    });

    it("tells a tenant's own references, and none without a policy", () => {
        const { secrets } = stubSecretReferences();

        expect(secrets.isTenantsOwn(own, "acme")).toBe(true);
        expect(secrets.isTenantsOwn(own, "beta")).toBe(false);
        expect(
            secrets.isTenantsOwn("${vault:kv/operator/kms#token}", "acme"),
        ).toBe(false);
        // No reference: a literal, or a malformed one.
        expect(secrets.isTenantsOwn("plain-key", "acme")).toBe(false);
        expect(secrets.isTenantsOwn("${vault:kv}", "acme")).toBe(false);
        expect(new SecretReferences().isTenantsOwn(own, "acme")).toBe(false);
    });

    describe("assertOwn", () => {
        const scope = "acme";
        const fields = ["WebhookEndpoint:auth.config.value", "Client:secret"];

        it("accepts a reference of the tenant's namespace without reading it", async () => {
            const { secrets, vault } = stubSecretReferences();

            await secrets.assertOwn(own, scope, fields);

            expect(vault.reads).toBe(0);
        });

        it("refuses a reference outside it, a malformed one, and every one without a policy", async () => {
            const { secrets } = stubSecretReferences();

            await expect(
                secrets.assertOwn(
                    "${vault:kv/eudiplo/other/x#y}",
                    scope,
                    fields,
                ),
            ).rejects.toThrow(SecretReferenceRefusedError);
            await expect(
                secrets.assertOwn("${vault:kv}", scope, fields),
            ).rejects.toThrow(SecretReferenceInvalidError);
            await expect(
                new SecretReferences().assertOwn(own, scope, fields),
            ).rejects.toThrow(/secret sources are not read here/);
        });
    });

    describe("the sources of the tenant's secrets", () => {
        const source = "${vault:kv/eudiplo/acme/crm#token}";

        /** Owners that know one secret `crm` of `acme` reading `read`. */
        const owners = (read = source) => {
            const asked: string[] = [];
            const parsed = parseSecretReference(read);
            const owners: SecretSourceOwners & { failing?: boolean } = {
                ownerOf: async (
                    tenantId: string,
                    reference: SecretReference,
                ) => {
                    asked.push(tenantId);
                    if (owners.failing) throw new Error("database down");
                    return parsed?.ok &&
                        tenantId === "acme" &&
                        secretIdentity(parsed.reference) ===
                            secretIdentity(reference)
                        ? "crm"
                        : undefined;
                },
            };
            return { owners, asked };
        };
        const create = (read?: string) => {
            const stub = stubSecretReferences();
            stub.vault.values.set("kv/eudiplo/acme/crm#token", "crm-token");
            const tracked = owners(read);
            stub.secrets.trackSources(tracked.owners);
            return { ...stub, ...tracked };
        };
        // The secret fields that may name the tenant's own references; the
        // outbound fields refuse every one of them (OUTBOUND_SECRET_FIELDS).
        const fields = [
            "Client:secret",
            "KmsConfig:providers.*.vaultToken",
            "Secret:source.value",
        ];

        it.each(fields)(
            "refuses a reference to a secret's source the same way whatever the field (%s), naming the secret",
            async (field) => {
                const { secrets, vault: stub } = create();
                const at: SecretUse = { ...use, field };

                await expect(secrets.assertAllowed(source, at)).rejects.toThrow(
                    /reads the source of the tenant's secret 'crm'.*\{ "secretRef": "crm" \}/,
                );
                await expect(secrets.valueOf(source, at)).rejects.toThrow(
                    SecretReferenceRefusedError,
                );
                expect(stub.reads).toBe(0);
            },
        );

        it("counts another version of the same Vault secret", async () => {
            const { secrets } = create();

            await expect(
                secrets.assertAllowed(
                    "${vault:kv/eudiplo/acme/crm#token@3}",
                    use,
                ),
            ).rejects.toThrow(SecretReferenceRefusedError);
        });

        it("refuses a value read before the secret was defined", async () => {
            const stub = stubSecretReferences();
            stub.vault.values.set("kv/eudiplo/acme/crm#token", "crm-token");
            // The field held the reference before the secret existed.
            expect((await stub.secrets.valueOf(source, use)).reveal()).toBe(
                "crm-token",
            );
            stub.secrets.trackSources(owners().owners);

            await expect(stub.secrets.valueOf(source, use)).rejects.toThrow(
                /\{ "secretRef": "crm" \}/,
            );
        });

        it("lets the secret itself read its source", async () => {
            const { secrets } = create();

            expect((await secrets.valueOfOwn(source, use)).reveal()).toBe(
                "crm-token",
            );
        });

        it("lets the secret read its source for an outbound field, which cannot name it itself", async () => {
            const { secrets } = create();

            await expect(secrets.assertAllowed(own, webhook)).rejects.toThrow(
                /only through a secret of the tenant/,
            );
            expect((await secrets.valueOfOwn(source, webhook)).reveal()).toBe(
                "crm-token",
            );
        });

        it("reads a secret's own source only for a tenant", async () => {
            const { secrets, vault: stub } = create();

            await expect(
                secrets.valueOfOwn(source, {
                    scope: { type: "instance" },
                    field: "KmsConfig:providers.*.vaultToken",
                }),
            ).rejects.toThrow("only a tenant defines secrets of its own");
            expect(stub.reads).toBe(0);
        });

        it("passes other references and literals of the tenant", async () => {
            const { secrets } = create();

            await expect(
                secrets.assertAllowed(own, use),
            ).resolves.toBeUndefined();
            await expect(
                secrets.assertAllowed(
                    "${vault:kv/eudiplo/acme/crm#other}",
                    use,
                ),
            ).resolves.toBeUndefined();
            expect(
                (await secrets.valueOf("kv/eudiplo/acme/crm", use)).reveal(),
            ).toBe("kv/eudiplo/acme/crm");
        });

        it("does not ask for the instance, which has no secrets", async () => {
            const operator = "${vault:kv/operator/kms#token}";
            const { secrets, asked } = create(operator);
            const instance: SecretUse = {
                scope: { type: "instance" },
                field: "KmsConfig:providers.*.vaultToken",
            };

            await expect(
                secrets.assertAllowed(operator, instance),
            ).resolves.toBeUndefined();
            expect(asked).toEqual([]);
        });

        it("fails closed when the secrets cannot be looked up", async () => {
            const { secrets, owners: tracked } = create();
            tracked.failing = true;

            await expect(secrets.assertAllowed(own, use)).rejects.toThrow(
                "database down",
            );
            await expect(secrets.valueOf(own, use)).rejects.toThrow(
                "database down",
            );
        });
    });
});
