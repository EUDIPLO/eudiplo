import { describe, expect, test } from "vitest";
import type { OidcClient } from "./domain/oidc-client.js";
import type { SubjectClaim } from "./domain/presented-claims.js";
import { OidcClientService } from "./oidc-client.service.js";

function service(options: {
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
        listWithSubjectAndNoKey: async () => [],
        setSubjectKeyIfMissing: async () => false,
        setSubjectKey: async (
            _tenantId: string,
            id: string,
            subjectKey: OidcClient["subjectKey"],
        ) => {
            const client = stored.get(id);
            if (client) stored.set(id, { ...client, subjectKey });
        },
    };
    const ensured: string[] = [];
    const subjectKeys = {
        ensure: async (client: OidcClient) => {
            if (client.subjectKey) return client.subjectKey;
            if (!client.subject) return null;
            ensured.push(client.id);
            return { value: "carried-over", createdAt: new Date(0) };
        },
    };
    const records: { actionType: string; after?: unknown }[] = [];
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
        stored,
        service: new OidcClientService(
            clients,
            presentations,
            {
                record: async (entry: {
                    actionType: string;
                    after?: unknown;
                }) => {
                    records.push(entry);
                },
            } as never,
            subjectKeys as never,
        ),
        records,
        ensured,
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
    test("gives a client a subject key of its own with its subject", async () => {
        const { service: clients } = service({});
        const { client: plain } = await clients.create("t", input);
        expect(plain.subjectKey).toBeNull();
        const { client: first } = await clients.create("t", {
            ...input,
            subject,
        });
        const { client: second } = await clients.create("t", {
            ...input,
            subject,
        });
        expect(first.subjectKey?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(first.subjectKey?.value).not.toBe(second.subjectKey?.value);
        // A subject added later brings a key along.
        const updated = await clients.update("t", plain.id, { subject });
        expect(updated.subjectKey?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    test("an update carries over the key of a client that has a subject but none yet", async () => {
        const { service: clients, stored, ensured } = service({});
        const { client } = await clients.create("t", { ...input, subject });
        stored.set(client.id, { ...client, subjectKey: null });
        const updated = await clients.update("t", client.id, { name: "New" });
        expect(ensured).toEqual([client.id]);
        expect(updated.subjectKey?.value).toBe("carried-over");
    });

    test("keeps the subject key when the subject changes or is removed", async () => {
        const { service: clients } = service({});
        const { client } = await clients.create("t", { ...input, subject });
        const key = client.subjectKey;
        const changed = await clients.update("t", client.id, {
            subject: { credentialId: "pid", claims: ["a", "b"] },
        });
        expect(changed.subjectKey).toEqual(key);
        const removed = await clients.update("t", client.id, {
            subject: null,
        });
        expect(removed.subjectKey).toEqual(key);
        const restored = await clients.update("t", client.id, { subject });
        expect(restored.subjectKey).toEqual(key);
    });

    test("rotates the subject key and logs only when it was created", async () => {
        const { service: clients, records } = service({});
        const { client } = await clients.create("t", { ...input, subject });
        const rotated = await clients.rotateSubjectKey("t", client.id, {
            token: { sub: "admin" } as never,
        });
        expect(rotated.subjectKey?.value).not.toBe(client.subjectKey?.value);
        expect(rotated.subject).toEqual(subject);
        expect(records.map((record) => record.actionType)).toEqual([
            "oidc_client_subject_key_rotated",
        ]);
        expect(JSON.stringify(records)).not.toContain(
            rotated.subjectKey!.value,
        );
        expect(records[0].after).toMatchObject({
            subjectKeyCreatedAt: rotated.subjectKey!.createdAt.toISOString(),
        });
    });

    test("refuses to rotate the key of a client without subject", async () => {
        const { service: clients } = service({});
        const { client } = await clients.create("t", input);
        await expect(clients.rotateSubjectKey("t", client.id)).rejects.toThrow(
            "no subject",
        );
        await expect(clients.rotateSubjectKey("t", "missing")).rejects.toThrow(
            "not found",
        );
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
