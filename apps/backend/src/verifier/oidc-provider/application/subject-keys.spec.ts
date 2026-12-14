import { hkdfSync } from "node:crypto";
import { describe, expect, test } from "vitest";
import type { OidcClient } from "../domain/oidc-client.js";
import type { OidcSubjectKey } from "../domain/subject-key.js";
import { SubjectKeys } from "./subject-keys.js";

function client(id: string, createdAt?: Date): OidcClient {
    return {
        id,
        tenantId: "t",
        name: id,
        redirectUris: [],
        profile: "basic",
        scopes: [],
        secrets: [],
        subject: { credentialId: "pid", claim: "id" },
        subjectKey: null,
        createdAt,
    };
}

function repository(clients: OidcClient[], alreadyKeyed: string[] = []) {
    const stored = new Map<string, OidcSubjectKey>();
    return {
        stored,
        findForTenant: async (_tenantId: string, id: string) => {
            const found = clients.find((entry) => entry.id === id);
            return found
                ? { ...found, subjectKey: stored.get(id) ?? found.subjectKey }
                : null;
        },
        listWithSubjectAndNoKey: async () => clients,
        setSubjectKeyIfMissing: async (
            _tenantId: string,
            id: string,
            key: OidcSubjectKey,
        ) => {
            if (alreadyKeyed.includes(id) || stored.has(id)) return false;
            stored.set(id, key);
            return true;
        },
    };
}

const logger = { log: () => undefined };
const now = new Date("2026-12-14T10:00:00Z");

describe("SubjectKeys", () => {
    test("keeps the key derived from MASTER_SECRET, dated with the client", async () => {
        const created = new Date("2026-03-01T00:00:00Z");
        const clients = repository([client("a", created), client("b")]);
        const stored = await new SubjectKeys(
            clients,
            "master",
            logger,
            () => now,
        ).backfill();
        const legacy = Buffer.from(
            hkdfSync(
                "sha256",
                "master",
                "",
                "eudiplo-oidc-pairwise-subject",
                32,
            ),
        ).toString("base64url");
        expect(stored).toBe(2);
        expect(clients.stored.get("a")).toEqual({
            value: legacy,
            createdAt: created,
        });
        // Without a creation date, the time of the backfill.
        expect(clients.stored.get("b")).toEqual({
            value: legacy,
            createdAt: now,
        });
    });

    test("gives each client a random key without MASTER_SECRET", async () => {
        const clients = repository([client("a"), client("b")]);
        await new SubjectKeys(clients, undefined, logger).backfill();
        const a = clients.stored.get("a")?.value;
        expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(clients.stored.get("b")?.value).not.toBe(a);
    });

    test("counts only the keys it stored", async () => {
        const messages: string[] = [];
        const clients = repository([client("a"), client("b")], ["a"]);
        const stored = await new SubjectKeys(clients, "master", {
            log: (message: string) => messages.push(message),
        }).backfill();
        expect(stored).toBe(1);
        expect(messages).toEqual([expect.stringContaining("1 OpenID")]);
        expect(
            await new SubjectKeys(repository([]), "master", logger).backfill(),
        ).toBe(0);
    });

    test("ensure stores a missing key once and returns the stored one", async () => {
        const clients = repository([client("a")]);
        const keys = new SubjectKeys(clients, "master", logger, () => now);
        const first = await keys.ensure(client("a"));
        expect(first?.value).toBe(clients.stored.get("a")?.value);
        // Another writer was first: its key is the one returned.
        const other = repository([client("a")], ["a"]);
        other.stored.set("a", { value: "theirs", createdAt: now });
        expect(
            (await new SubjectKeys(other, "master", logger).ensure(client("a")))
                ?.value,
        ).toBe("theirs");
    });

    test("ensure keeps a stored key and gives none without a subject", async () => {
        const clients = repository([]);
        const keys = new SubjectKeys(clients, "master", logger);
        const keyed = {
            ...client("a"),
            subjectKey: { value: "kept", createdAt: now },
        };
        expect(await keys.ensure(keyed)).toBe(keyed.subjectKey);
        expect(await keys.ensure({ ...client("b"), subject: null })).toBeNull();
        expect(clients.stored.size).toBe(0);
    });
});
