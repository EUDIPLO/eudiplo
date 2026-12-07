import { describe, expect, it } from "vitest";
import { reference } from "../../../../test/secrets/secret-test-sources.js";
import type { SecretReservations } from "../../../platform/secrets/ports/secret-reservations.js";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import type { KmsConfigService } from "./kms-config.service.js";
import { KmsSecretReservations } from "./kms-secret-reservations.js";

const KMS_TOKEN = "${vault:kv/eudiplo/acme/kms#token}";

const fileWith = (clientSecret: string) =>
    ({
        defaultProvider: "csc",
        providers: [
            {
                id: "csc",
                type: "csc",
                baseUrl: "https://csc.example.eu",
                tokenUrl: "https://csc.example.eu/token",
                clientId: "eudiplo",
                clientSecret,
            },
        ],
    }) as unknown as KmsConfig;

const file = fileWith(KMS_TOKEN);

const webhook = "WebhookEndpoint:auth.config.value";
const acme = {
    scope: { type: "tenant", tenantId: "acme" },
    field: webhook,
} as const;

/**
 * Reservations over a KmsConfigService whose stored configuration of each
 * tenant `read` gives, loaded for `acme` and `other` as a check would
 * (prepare).
 */
const reservationsOf = async (read: (tenantId: string) => KmsConfig | null) => {
    const loaded = new Map<string, KmsConfig | null>();
    const reservations = new KmsSecretReservations(
        {
            getTenantFile: async (tenantId: string) => {
                const file = read(tenantId);
                loaded.set(tenantId, file);
                return file;
            },
            loadedTenantFile: (tenantId: string) => loaded.get(tenantId),
        } as unknown as KmsConfigService,
        { reserve: () => {} } as never,
    );
    await reservations.prepare("acme");
    await reservations.prepare("other");
    return reservations;
};

describe("KmsSecretReservations", () => {
    it("reserves the references a tenant's kms.json names for KmsConfig", async () => {
        const reservations = await reservationsOf((tenantId) =>
            tenantId === "acme" ? file : null,
        );

        expect(reservations.reservedFor(reference(KMS_TOKEN), acme)).toBe(
            "KmsConfig",
        );
        // Another version of the same secret is the same secret.
        expect(
            reservations.reservedFor(
                reference("${vault:kv/eudiplo/acme/kms#token@3}"),
                acme,
            ),
        ).toBe("KmsConfig");
    });

    it("reserves the variable of a ${VAR} placeholder as ${env:VAR}", async () => {
        const reservations = await reservationsOf(() =>
            fileWith("${ACME_CSC_SECRET}"),
        );

        expect(
            reservations.reservedFor(reference("${env:ACME_CSC_SECRET}"), acme),
        ).toBe("KmsConfig");
        expect(
            reservations.reservedFor(reference("${env:ACME_OTHER}"), acme),
        ).toBeUndefined();
        expect(
            (
                await reservationsOf(() =>
                    fileWith("${ACME_CSC_SECRET:fallback}"),
                )
            ).reservedFor(reference("${env:ACME_CSC_SECRET}"), acme),
        ).toBe("KmsConfig");
    });

    it("reserves nothing else, nor for another tenant or the instance", async () => {
        const reservations = await reservationsOf((tenantId) =>
            tenantId === "acme" ? file : null,
        );

        expect(
            reservations.reservedFor(
                reference("${vault:kv/eudiplo/acme/webhook#token}"),
                acme,
            ),
        ).toBeUndefined();
        expect(
            reservations.reservedFor(reference(KMS_TOKEN), {
                scope: { type: "tenant", tenantId: "other" },
                field: webhook,
            }),
        ).toBeUndefined();
        expect(
            reservations.reservedFor(reference(KMS_TOKEN), {
                scope: { type: "instance" },
                field: webhook,
            }),
        ).toBeUndefined();
    });

    it("does not look up the configuration for a use in KmsConfig itself", async () => {
        const reservations = new KmsSecretReservations(
            {
                loadedTenantFile: () => {
                    throw new Error("looked up");
                },
            } as unknown as KmsConfigService,
            { reserve: () => {} } as never,
        );

        expect(
            reservations.reservedFor(reference(KMS_TOKEN), {
                ...acme,
                field: "KmsConfig:providers.*.clientSecret",
            }),
        ).toBeUndefined();
    });

    it("keeps every reference to KmsConfig while the tenant's kms.json cannot be read", async () => {
        const reservations = await reservationsOf(() => {
            throw new Error("invalid kms.json");
        });

        for (const text of [
            KMS_TOKEN,
            "${vault:kv/eudiplo/acme/webhook#token}",
        ])
            expect(reservations.reservedFor(reference(text), acme)).toBe(
                "KmsConfig",
            );
    });

    it("keeps every reference to KmsConfig for a tenant whose configuration was not loaded", () => {
        const reservations = new KmsSecretReservations(
            {
                loadedTenantFile: () => undefined,
            } as unknown as KmsConfigService,
            { reserve: () => {} } as never,
        );

        expect(
            reservations.reservedFor(
                reference("${vault:kv/eudiplo/acme/webhook#token}"),
                acme,
            ),
        ).toBe("KmsConfig");
    });

    it("sees what another process stored since the last check", async () => {
        let stored: KmsConfig | null = null;
        const reservations = await reservationsOf(() => stored);
        expect(
            reservations.reservedFor(reference(KMS_TOKEN), acme),
        ).toBeUndefined();

        stored = file;
        await reservations.prepare("acme");

        expect(reservations.reservedFor(reference(KMS_TOKEN), acme)).toBe(
            "KmsConfig",
        );
    });

    it("registers itself with the secret references on module init", () => {
        const registered: SecretReservations[] = [];
        const reservations = new KmsSecretReservations(
            { getTenantFile: () => null } as unknown as KmsConfigService,
            { reserve: (r: SecretReservations) => registered.push(r) } as never,
        );

        reservations.onModuleInit();

        expect(registered).toEqual([reservations]);
    });
});
