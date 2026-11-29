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

const reservationsOf = (
    getTenantFile: (tenantId: string) => KmsConfig | null,
) =>
    new KmsSecretReservations(
        { getTenantFile } as unknown as KmsConfigService,
        { reserve: () => {} } as never,
    );

describe("KmsSecretReservations", () => {
    it("reserves the references a tenant's kms.json names for KmsConfig", () => {
        const reservations = reservationsOf((tenantId) =>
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

    it("reserves the variable of a ${VAR} placeholder as ${env:VAR}", () => {
        const reservations = reservationsOf(() =>
            fileWith("${ACME_CSC_SECRET}"),
        );

        expect(
            reservations.reservedFor(reference("${env:ACME_CSC_SECRET}"), acme),
        ).toBe("KmsConfig");
        expect(
            reservations.reservedFor(reference("${env:ACME_OTHER}"), acme),
        ).toBeUndefined();
        expect(
            reservationsOf(() =>
                fileWith("${ACME_CSC_SECRET:fallback}"),
            ).reservedFor(reference("${env:ACME_CSC_SECRET}"), acme),
        ).toBe("KmsConfig");
    });

    it("reserves nothing else, nor for another tenant or the instance", () => {
        const reservations = reservationsOf((tenantId) =>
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

    it("does not read the file for a use in KmsConfig itself", () => {
        let reads = 0;
        const reservations = reservationsOf(() => {
            reads++;
            return file;
        });

        expect(
            reservations.reservedFor(reference(KMS_TOKEN), {
                ...acme,
                field: "KmsConfig:providers.*.clientSecret",
            }),
        ).toBeUndefined();
        expect(reads).toBe(0);
    });

    it("keeps every reference to KmsConfig while the tenant's kms.json cannot be read", () => {
        const reservations = reservationsOf(() => {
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
