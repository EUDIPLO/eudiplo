import { IsNull, Not, type Repository } from "typeorm";
import type { OidcClient, OidcClientSecret } from "../domain/oidc-client.js";
import type { OidcSubjectKey } from "../domain/subject-key.js";
import type {
    OidcClientEntity,
    StoredOidcClientSecret,
} from "../entities/oidc-client.entity.js";
import type { OidcClientRepository } from "../ports/oidc-client.repository.js";

const toDate = (value?: string | null) => (value ? new Date(value) : null);

export class TypeOrmOidcClientRepository implements OidcClientRepository {
    constructor(private readonly clients: Repository<OidcClientEntity>) {}

    async listForTenant(tenantId: string): Promise<OidcClient[]> {
        const entities = await this.clients.find({
            where: { tenantId },
            order: { createdAt: "ASC" },
        });
        return entities.map(toDomain);
    }

    async findForTenant(
        tenantId: string,
        id: string,
    ): Promise<OidcClient | null> {
        const entity = await this.clients.findOneBy({ tenantId, id });
        return entity ? toDomain(entity) : null;
    }

    async existsForTenant(tenantId: string): Promise<boolean> {
        return this.clients.existsBy({ tenantId });
    }

    async save(client: OidcClient): Promise<OidcClient> {
        const saved = await this.clients.save(
            this.clients.create({
                id: client.id,
                tenantId: client.tenantId,
                name: client.name,
                redirectUris: client.redirectUris,
                profile: client.profile,
                scopes: client.scopes,
                secrets: client.secrets.map(toStored),
                subject: client.subject ?? null,
                // The subject key is left out: a save from a client read
                // earlier must not undo a rotation or a key stored meanwhile.
                claimsFrom: client.claimsFrom ?? null,
                requireSameDevice: client.requireSameDevice ?? false,
            }),
        );
        // A key the client did not have yet (new client, subject added) is
        // stored only where none is.
        if (client.subjectKey) {
            await this.setSubjectKeyIfMissing(
                client.tenantId,
                client.id,
                client.subjectKey,
            );
        }
        // Read back, so the result carries the last use of each secret,
        // which save leaves to its own column.
        return (
            (await this.findForTenant(client.tenantId, client.id)) ??
            toDomain(saved)
        );
    }

    async listWithSubjectAndNoKey(): Promise<OidcClient[]> {
        const entities = await this.clients.find({
            where: { subject: Not(IsNull()), subjectKey: IsNull() },
        });
        return entities.map(toDomain);
    }

    async setSubjectKey(
        tenantId: string,
        id: string,
        key: OidcSubjectKey,
    ): Promise<void> {
        await this.clients.update(
            { tenantId, id },
            { subjectKey: key.value, subjectKeyCreatedAt: key.createdAt },
        );
    }

    async setSubjectKeyIfMissing(
        tenantId: string,
        id: string,
        key: OidcSubjectKey,
    ): Promise<boolean> {
        // Only where no key is set: a second instance starting at the same
        // time, or a rotation in between, keeps the key it wrote.
        const result = await this.clients.update(
            { tenantId, id, subjectKey: IsNull() },
            { subjectKey: key.value, subjectKeyCreatedAt: key.createdAt },
        );
        return (result.affected ?? 0) > 0;
    }

    async deleteForTenant(tenantId: string, id: string): Promise<void> {
        await this.clients.delete({ tenantId, id });
    }

    async recordSecretUse(
        tenantId: string,
        clientId: string,
        secretId: string,
        at: Date,
    ): Promise<void> {
        const entity = await this.clients.findOne({
            where: { tenantId, id: clientId },
            select: { id: true, tenantId: true, secretLastUsed: true },
        });
        if (!entity) return;
        // Only this column: a concurrent change of the secrets survives, and
        // a lost update here only loses a timestamp.
        await this.clients.update(
            { tenantId, id: clientId },
            {
                secretLastUsed: {
                    ...(entity.secretLastUsed ?? {}),
                    [secretId]: at.toISOString(),
                },
            },
        );
    }
}

function toStored(secret: OidcClientSecret): StoredOidcClientSecret {
    return {
        id: secret.id,
        hash: secret.hash,
        createdAt: secret.createdAt.toISOString(),
        expiresAt: secret.expiresAt?.toISOString() ?? null,
    };
}

function toDomain(entity: OidcClientEntity): OidcClient {
    return {
        id: entity.id,
        tenantId: entity.tenantId,
        name: entity.name,
        redirectUris: entity.redirectUris ?? [],
        profile: entity.profile,
        scopes: entity.scopes ?? [],
        secrets: (entity.secrets ?? []).map((secret) => ({
            id: secret.id,
            hash: secret.hash,
            createdAt: new Date(secret.createdAt),
            expiresAt: toDate(secret.expiresAt),
            lastUsedAt: toDate(entity.secretLastUsed?.[secret.id]),
        })),
        subject: entity.subject ?? null,
        subjectKey: entity.subjectKey
            ? {
                  value: entity.subjectKey,
                  createdAt: entity.subjectKeyCreatedAt ?? entity.createdAt,
              }
            : null,
        claimsFrom: entity.claimsFrom ?? null,
        requireSameDevice: entity.requireSameDevice ?? false,
        createdAt: entity.createdAt,
        updatedAt: entity.updatedAt,
    };
}
