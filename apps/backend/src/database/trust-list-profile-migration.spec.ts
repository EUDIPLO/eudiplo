import { DataSource } from "typeorm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AddTrustListProfile1787250000000 } from "./migrations/1787250000000-AddTrustListProfile.js";

describe("AddTrustListProfile1787250000000", () => {
    let dataSource: DataSource;

    beforeEach(async () => {
        dataSource = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
        }).initialize();
        await dataSource.query(
            `CREATE TABLE "trust_list" ("id" varchar NOT NULL, "tenantId" varchar NOT NULL, "entityConfig" text, "data" text, "jwt" varchar NOT NULL, PRIMARY KEY ("id", "tenantId"))`,
        );
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(async () => {
        await dataSource.destroy();
        vi.restoreAllMocks();
    });

    const insert = (id: string, entities: unknown) =>
        dataSource.query(
            `INSERT INTO "trust_list" ("id", "tenantId", "entityConfig", "data", "jwt") VALUES (?, 't', ?, '{"LoTE":{}}', 'published')`,
            [id, entities === null ? null : JSON.stringify(entities)],
        );
    const stored = async (id: string) => {
        const [row] = await dataSource.query(
            `SELECT * FROM "trust_list" WHERE "id" = ?`,
            [id],
        );
        const json = (value: string | null) =>
            value === null ? null : JSON.parse(value);
        return {
            profile: row.profile,
            entityConfig: json(row.entityConfig),
            upgradeIssues: json(row.upgradeIssues)?.map(
                ({ path, code }: { path: string; code: string }) =>
                    `${path} ${code}`,
            ),
            scheme: json(row.scheme),
            data: json(row.data),
            jwt: row.jwt,
        };
    };
    const entity = (providerType?: string, info = {}) => ({
        type: "internal",
        issuerKeyChainId: "issuer",
        revocationKeyChainId: "status",
        ...(providerType ? { providerType } : {}),
        info: {
            name: "Example",
            contactUri: "info@example.com",
            website: "https://example.com/",
            ...info,
        },
    });
    const run = async () => {
        const queryRunner = dataSource.createQueryRunner();
        const migration = new AddTrustListProfile1787250000000();
        await migration.up(queryRunner);
        // Idempotent: a second run changes nothing.
        await migration.up(queryRunner);
        await queryRunner.release();
    };

    test("derives the profile, drops providerType and keeps the published list", async () => {
        await insert("eaa", [entity(), entity("attestation-provider")]);
        await insert("wallet", [
            entity("wallet-provider", {
                memberState: "DE",
                country: "DE",
                phone: "+49-30-1",
                uri: "https://example.com/terms",
            }),
        ]);

        await run();

        await expect(stored("eaa")).resolves.toEqual({
            profile: "eaa-providers",
            entityConfig: [entity(), entity()],
            upgradeIssues: ["scheme TRUST_LIST_SCHEME_MISSING"],
            scheme: null,
            data: { LoTE: {} },
            jwt: "published",
        });
        await expect(stored("wallet")).resolves.toMatchObject({
            profile: "wallet-providers",
            entityConfig: [
                entity(undefined, {
                    country: "DE",
                    phone: "+49-30-1",
                    uri: "https://example.com/terms",
                }),
            ],
            upgradeIssues: [
                "scheme TRUST_LIST_SCHEME_MISSING",
                "entities.0.walletSolution TRUST_LIST_WALLET_SOLUTION_MISSING",
                "entities.0.info.streetAddress TRUST_LIST_ENTITY_STREET_ADDRESS_MISSING",
            ],
            jwt: "published",
        });
    });

    test("names the Annex E fields a wallet provider lacks", async () => {
        await insert("wallet", [entity("wallet-provider")]);

        await run();

        expect((await stored("wallet")).upgradeIssues).toEqual([
            "scheme TRUST_LIST_SCHEME_MISSING",
            "entities.0.walletSolution TRUST_LIST_WALLET_SOLUTION_MISSING",
            "entities.0.info.memberState TRUST_LIST_ENTITY_MEMBER_STATE_MISSING",
            "entities.0.info.country TRUST_LIST_ENTITY_COUNTRY_MISSING",
            "entities.0.info.phone TRUST_LIST_ENTITY_PHONE_MISSING",
            "entities.0.info.streetAddress TRUST_LIST_ENTITY_STREET_ADDRESS_MISSING",
            "entities.0.info.uri TRUST_LIST_ENTITY_URI_MISSING",
        ]);
    });

    test("stores exactly the issues it stored when it was written", async () => {
        // The derivation is frozen in the migration; this pins its output,
        // messages included, against later changes of the TrustList rules.
        await insert("wallet", [
            entity("wallet-provider", {
                memberState: "DE",
                country: "DE",
                phone: "+49-30-1",
                uri: "https://example.com/terms",
            }),
        ]);
        await insert("mixed", [entity("wallet-provider"), entity()]);

        await run();

        const issues = async (id: string) => {
            const [row] = await dataSource.query(
                `SELECT "upgradeIssues" FROM "trust_list" WHERE "id" = ?`,
                [id],
            );
            return JSON.parse(row.upgradeIssues);
        };
        const scheme = {
            path: "scheme",
            code: "TRUST_LIST_SCHEME_MISSING",
            message:
                "Add the scheme information: the scheme name, the address of the scheme operator, the scheme information URI and a policy URI or legal notice (ETSI TS 119 602 clause 6.3.0). Until then the list stays published as before.",
        };
        await expect(issues("wallet")).resolves.toEqual([
            scheme,
            {
                path: "entities.0.walletSolution",
                code: "TRUST_LIST_WALLET_SOLUTION_MISSING",
                message:
                    "Add walletSolution with the name and reference number of the wallet solution: a wallet providers list publishes them as ServiceName and ServiceUniqueIdentifier (ETSI TS 119 602 Table E.3).",
            },
            {
                path: "entities.0.info.streetAddress",
                code: "TRUST_LIST_ENTITY_STREET_ADDRESS_MISSING",
                message:
                    "Add streetAddress: TEAddress needs the postal address of the provider (ETSI TS 119 602 Table E.2 a).",
            },
        ]);
        await expect(issues("mixed")).resolves.toEqual([
            scheme,
            {
                path: "entities",
                code: "TRUST_LIST_PROFILE_MIXED",
                message:
                    "The list mixes wallet providers and attestation providers, which this release refuses. Split it into one list per profile; until then it stays published as before.",
            },
        ]);
    });

    test("keeps the provider types of a mixed list and flags it", async () => {
        const entities = [entity("wallet-provider"), entity()];
        await insert("mixed", entities);

        await run();

        await expect(stored("mixed")).resolves.toMatchObject({
            profile: "eaa-providers",
            entityConfig: entities,
            upgradeIssues: [
                "scheme TRUST_LIST_SCHEME_MISSING",
                "entities TRUST_LIST_PROFILE_MIXED",
            ],
            jwt: "published",
        });
    });

    test("restores providerType for wallet providers lists on down", async () => {
        await insert("wallet", [entity("wallet-provider")]);
        await insert("eaa", [entity()]);
        await run();

        const queryRunner = dataSource.createQueryRunner();
        await new AddTrustListProfile1787250000000().down(queryRunner);
        await queryRunner.release();

        const [wallet] = await dataSource.query(
            `SELECT * FROM "trust_list" WHERE "id" = 'wallet'`,
        );
        expect(JSON.parse(wallet.entityConfig)).toEqual([
            entity("wallet-provider"),
        ]);
        expect(wallet).not.toHaveProperty("profile");
        const [eaa] = await dataSource.query(
            `SELECT * FROM "trust_list" WHERE "id" = 'eaa'`,
        );
        expect(JSON.parse(eaa.entityConfig)).toEqual([entity()]);
    });
});
