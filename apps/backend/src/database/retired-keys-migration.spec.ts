import { DataSource } from "typeorm";
import { afterEach, describe, expect, test } from "vitest";
import { ClientEntity } from "../auth/client/entities/client.entity.js";
import { TenantEntity } from "../auth/tenant/entities/tenant.entity.js";
import { KeyChainEntity } from "../crypto/key/entities/key-chain.entity.js";
import { WebhookEndpointEntity } from "../issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { AddRetiredKeysToKeyChain1787100000000 } from "./migrations/1787100000000-AddRetiredKeysToKeyChain.js";

describe("AddRetiredKeysToKeyChain1787100000000", () => {
    let dataSource: DataSource | undefined;

    afterEach(async () => {
        await dataSource?.destroy();
        dataSource = undefined;
    });

    test("keeps key chains and their previous key as they are and adds the column idempotently", async () => {
        dataSource = new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [
                TenantEntity,
                ClientEntity,
                WebhookEndpointEntity,
                KeyChainEntity,
            ],
        });
        await dataSource.initialize();
        await dataSource.synchronize();
        const queryRunner = dataSource.createQueryRunner();
        const migration = new AddRetiredKeysToKeyChain1787100000000();
        // The schema of 10.x, with a key chain rotated then.
        await migration.down(queryRunner);
        await queryRunner.query("PRAGMA foreign_keys = OFF");
        await queryRunner.query(
            `INSERT INTO "key_chain" ("id", "tenantId", "usageType", "activeJwk", "activeCertificate", "previousJwk", "previousCertificate") VALUES ('k', 't', 'attestation', 'active-ciphertext', 'active-pem', 'previous-ciphertext', 'previous-pem')`,
        );

        await migration.up(queryRunner);
        await migration.up(queryRunner);

        const rows = await queryRunner.query(
            `SELECT "id", "previousJwk", "previousCertificate", "retiredKeys" FROM "key_chain"`,
        );
        expect(rows).toEqual([
            {
                id: "k",
                previousJwk: "previous-ciphertext",
                previousCertificate: "previous-pem",
                retiredKeys: null,
            },
        ]);

        await migration.down(queryRunner);
        expect(
            (await queryRunner.getTable("key_chain"))?.findColumnByName(
                "retiredKeys",
            ),
        ).toBeUndefined();
    });
});
