import { describe, expect, test } from "vitest";
import type { OidcClient } from "./domain/oidc-client.js";
import type { SubjectClaim } from "./domain/presented-claims.js";
import { InvalidOidcClient, OidcClientService } from "./oidc-client.service.js";

function service(options: {
    subjectKey?: Uint8Array;
    unusable?: (configId: string, subjectId?: string) => string | undefined;
    missingClaims?: (
        configId: string,
        subject: SubjectClaim,
    ) => string | undefined;
}) {
    const stored = new Map<string, OidcClient>();
    const saves: OidcClient[] = [];
    const clients = {
        listForTenant: async () => [...stored.values()],
        findForTenant: async (_tenantId: string, id: string) =>
            stored.get(id) ?? null,
        existsForTenant: async () => stored.size > 0,
        save: async (client: OidcClient) => {
            saves.push(client);
            stored.set(client.id, client);
            return client;
        },
        deleteForTenant: async () => undefined,
        recordSecretUse: async () => undefined,
    };
    const presentations = {
        unusableReason: async (
            _tenantId: string,
            configId: string,
            subjectId?: string,
        ) => options.unusable?.(configId, subjectId),
        subjectClaimsReason: async (
            _tenantId: string,
            configId: string,
            subject: SubjectClaim,
        ) => options.missingClaims?.(configId, subject),
    };
    return {
        saves,
        service: new OidcClientService(
            clients,
            presentations,
            { record: async () => undefined } as never,
            { subjectKey: options.subjectKey },
        ),
    };
}

const input = {
    name: "Portal",
    redirectUris: ["https://rp.example.com/cb"],
    profile: "secure" as const,
    scopes: [{ scope: "pid", presentationConfigId: "trusted" }],
};
const subject = {
    credentialId: "pid",
    claim: "personal_administrative_number",
};

describe("OidcClientService", () => {
    test("refuses a subject without MASTER_SECRET before saving", async () => {
        const { service: clients, saves } = service({});
        await expect(
            clients.create("t", { ...input, subject }),
        ).rejects.toThrow(InvalidOidcClient);
        await expect(
            clients.create("t", { ...input, subject }),
        ).rejects.toThrow("MASTER_SECRET");
        expect(saves).toHaveLength(0);
    });

    test("an update without requireSameDevice keeps the stored value", async () => {
        const { service: clients } = service({});
        const { client } = await clients.create("t", {
            ...input,
            requireSameDevice: true,
        });
        await expect(
            clients.update("t", client.id, { name: "Renamed" }),
        ).resolves.toMatchObject({ requireSameDevice: true });
        await expect(
            clients.update("t", client.id, { requireSameDevice: false }),
        ).resolves.toMatchObject({ requireSameDevice: false });
    });

    test("checks every scope against the subject, also when only the scopes change", async () => {
        const { service: clients } = service({
            subjectKey: new Uint8Array(32),
            unusable: (configId, subjectId) =>
                subjectId && configId === "open"
                    ? "no trusted_authorities"
                    : undefined,
        });
        const { client } = await clients.create("t", { ...input, subject });
        const scopes = [
            { scope: "pid", presentationConfigId: "trusted" },
            { scope: "other", presentationConfigId: "open" },
        ];
        await expect(
            clients.update("t", client.id, { scopes }),
        ).rejects.toThrow("no trusted_authorities");
        // Without the subject, the same scopes are fine.
        await expect(
            clients.update("t", client.id, { scopes, subject: null }),
        ).resolves.toMatchObject({ subject: null });
    });

    test("stores several subject claims and refuses claims the query does not request", async () => {
        const checked: SubjectClaim[] = [];
        const { service: clients } = service({
            subjectKey: new Uint8Array(32),
            missingClaims: (_configId, claims) => {
                checked.push(claims);
                return claims.claims?.includes("place_of_birth")
                    ? "does not request the subject claim 'place_of_birth'"
                    : undefined;
            },
        });
        const several = {
            credentialId: "pid",
            claims: ["given_name", "family_name", "birthdate"],
        };
        const { client } = await clients.create("t", {
            ...input,
            subject: several,
        });
        expect(client.subject).toEqual(several);
        expect(checked).toEqual([several]);
        await expect(
            clients.update("t", client.id, {
                subject: {
                    credentialId: "pid",
                    claims: ["family_name", "place_of_birth"],
                },
            }),
        ).rejects.toThrow("place_of_birth");
        // A single claim is stored without `claims`.
        await expect(
            clients.update("t", client.id, { subject }),
        ).resolves.toMatchObject({ subject });
        expect(checked).toHaveLength(2);
    });

    test("checks the claims only of a subject with several", async () => {
        const { service: clients } = service({
            subjectKey: new Uint8Array(32),
            missingClaims: () => "does not request the subject claim",
        });
        // A single claim may rest on a claim the credential always
        // discloses, as before.
        await expect(
            clients.create("t", { ...input, subject }),
        ).resolves.toBeDefined();
        await expect(
            clients.create("t", {
                ...input,
                subject: { credentialId: "pid", claims: ["a", "b"] },
            }),
        ).rejects.toThrow("does not request");
    });

    test("a scopes-only update checks the stored claims against the new configs", async () => {
        const checked: string[] = [];
        const { service: clients } = service({
            subjectKey: new Uint8Array(32),
            missingClaims: (configId) => {
                checked.push(configId);
                return configId === "other"
                    ? "does not request the subject claim 'b'"
                    : undefined;
            },
        });
        const { client } = await clients.create("t", {
            ...input,
            subject: { credentialId: "pid", claims: ["a", "b"] },
        });
        await expect(
            clients.update("t", client.id, {
                scopes: [{ scope: "x", presentationConfigId: "other" }],
            }),
        ).rejects.toThrow("'b'");
        expect(checked).toEqual(["trusted", "other"]);
    });
});
