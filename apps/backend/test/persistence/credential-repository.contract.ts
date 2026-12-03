import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { expect, it } from "vitest";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { KeyChainEntity } from "../../src/crypto/key/entities/key-chain.entity.js";
import { TypeOrmCredentialConfigurationRepository } from "../../src/issuer/configuration/credentials/adapters/typeorm-credential-configuration.repository.js";
import { CredentialConfigVersionTaken } from "../../src/issuer/configuration/credentials/domain/credential-config-version.js";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import { CredentialConfigVersionEntity } from "../../src/issuer/configuration/credentials/entities/credential-config-version.entity.js";
import { ResourceIdTaken } from "../../src/shared/domain/conflict-error.js";
import { endpointEntities } from "./endpoint-repository.contract.js";

export const credentialEntities = [
    ...endpointEntities,
    CredentialConfig,
    CredentialConfigVersionEntity,
    KeyChainEntity,
];
export function credentialRepositoryContract(database: () => DataSource) {
    it("stores, reads and deletes configurations within the tenant scope", async () => {
        const db = database();
        const tenantId = randomUUID();
        const other = randomUUID();
        const id = randomUUID();
        await db
            .getRepository(TenantEntity)
            .save([{ id: tenantId }, { id: other }]);
        const repository = new TypeOrmCredentialConfigurationRepository(
            db.getRepository(CredentialConfig),
            db.getRepository(CredentialConfigVersionEntity),
        );
        const saved = await repository.save({
            tenantId,
            id,
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
            description: "original",
            vct: "urn:pid",
            embeddedDisclosurePolicy: { policy: "none" },
        });
        await repository.save({
            tenantId: other,
            id,
            config: { format: "mso_mdoc", display: [], docType: "pid" },
            fields: [],
        });
        const config = await repository.getForTenant(tenantId, id);
        expect(config.constructor).toBe(Object);
        for (const relation of [
            "tenant",
            "keyChain",
            "attributeProvider",
            "webhookEndpoint",
        ]) {
            expect(config).not.toHaveProperty(relation);
            expect(saved).not.toHaveProperty(relation);
        }
        expect(config).toMatchObject({
            vct: "urn:pid",
            embeddedDisclosurePolicy: { policy: "none" },
        });
        expect(await repository.findForTenant(tenantId, id)).toEqual(config);
        expect(await repository.listForTenant(tenantId)).toEqual([config]);
        expect(
            await repository.listForTenant(tenantId, [id, "missing"]),
        ).toEqual([config]);
        expect(await repository.listForTenant(tenantId, [])).toEqual([]);
        await repository.save({ ...config, description: null });
        expect(await repository.getForTenant(tenantId, id)).toMatchObject({
            description: null,
            vct: "urn:pid",
        });
        expect(await repository.getForTenant(other, id)).toMatchObject({
            config: { format: "mso_mdoc" },
        });
        await repository.deleteForTenant(tenantId, id);
        await repository.deleteForTenant(tenantId, id);
        expect(await repository.findForTenant(tenantId, id)).toBeNull();
        expect(await repository.listForTenant(tenantId)).toEqual([]);
        await expect(
            repository.getForTenant(tenantId, id),
        ).rejects.toMatchObject({ name: "CredentialConfigurationNotFound" });
        expect(await repository.findForTenant(other, id)).not.toBeNull();
        await db
            .getRepository(TenantEntity)
            .delete([{ id: tenantId }, { id: other }]);
    });

    it("creates a configuration once and refuses a second create of the same ID", async () => {
        const db = database();
        const tenantId = randomUUID();
        const other = randomUUID();
        const id = randomUUID();
        await db
            .getRepository(TenantEntity)
            .save([{ id: tenantId }, { id: other }]);
        const repository = new TypeOrmCredentialConfigurationRepository(
            db.getRepository(CredentialConfig),
            db.getRepository(CredentialConfigVersionEntity),
        );
        const config = {
            id,
            config: { format: "dc+sd-jwt" as const, display: [] },
            fields: [],
        };
        expect(await repository.existsForTenant(tenantId, id)).toBe(false);
        const created = await repository.create({
            ...config,
            tenantId,
            description: "first",
        });
        expect(created.constructor).toBe(Object);
        expect(created).not.toHaveProperty("tenant");
        expect(await repository.existsForTenant(tenantId, id)).toBe(true);

        await expect(
            repository.create({ ...config, tenantId, description: "second" }),
        ).rejects.toThrow(new ResourceIdTaken("Credential configuration", id));
        expect(await repository.getForTenant(tenantId, id)).toMatchObject({
            description: "first",
        });
        // The same ID in another tenant is free.
        await repository.create({ ...config, tenantId: other });
        expect(await repository.existsForTenant(other, id)).toBe(true);
        await db
            .getRepository(TenantEntity)
            .delete([{ id: tenantId }, { id: other }]);
    });

    it("keeps every version, also after the configuration was deleted", async () => {
        const db = database();
        const tenantId = randomUUID();
        const id = randomUUID();
        await db.getRepository(TenantEntity).save({ id: tenantId });
        const repository = new TypeOrmCredentialConfigurationRepository(
            db.getRepository(CredentialConfig),
            db.getRepository(CredentialConfigVersionEntity),
        );
        const config = {
            tenantId,
            id,
            config: { format: "dc+sd-jwt" as const, display: [] },
            fields: [],
        };
        expect(await repository.latestVersion(tenantId, id)).toBe(0);
        const created = await repository.create({
            ...config,
            version: 1,
            description: "not versioned",
        });
        expect(created.version).toBe(1);
        await repository.save({ ...created, version: 2, lifeTime: 60 }, true);
        // Without newVersion, no version row is stored.
        await repository.save({ ...created, version: 2, lifeTime: 60 });
        await expect(
            repository.save({ ...created, version: 2, lifeTime: 90 }, true),
        ).rejects.toThrow(CredentialConfigVersionTaken);
        // The failed save stored nothing.
        expect(await repository.getForTenant(tenantId, id)).toMatchObject({
            version: 2,
            lifeTime: 60,
        });
        const versions = await repository.listVersions(tenantId, id);
        expect(versions.map((entry) => entry.version)).toEqual([1, 2]);
        // Column defaults (keyBinding false, ...) count as unset.
        expect(versions[0].content).toEqual({
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
        });
        expect(versions[1].content).toMatchObject({ lifeTime: 60 });
        expect(versions[0].createdAt).toBeInstanceOf(Date);

        // Versions are scoped to the tenant.
        const other = randomUUID();
        await db.getRepository(TenantEntity).save({ id: other });
        expect(await repository.listVersions(other, id)).toEqual([]);
        expect(await repository.findVersion(other, id, 1)).toBeNull();
        expect(await repository.latestVersion(other, id)).toBe(0);
        await db.getRepository(TenantEntity).delete({ id: other });

        await repository.deleteForTenant(tenantId, id);
        expect(await repository.latestVersion(tenantId, id)).toBe(2);
        expect(await repository.findVersion(tenantId, id, 1)).toMatchObject({
            version: 1,
        });
        expect(await repository.findVersion(tenantId, id, 3)).toBeNull();

        // A configuration without a version row gets one on demand, once.
        const legacy = randomUUID();
        const stored = await repository.save({
            ...config,
            id: legacy,
            version: 1,
        });
        expect(await repository.listVersions(tenantId, legacy)).toEqual([]);
        await repository.ensureVersionStored(stored);
        await repository.ensureVersionStored(stored);
        expect(
            (await repository.listVersions(tenantId, legacy)).map(
                (entry) => entry.version,
            ),
        ).toEqual([1]);
        await db.getRepository(TenantEntity).delete({ id: tenantId });
    });
}
