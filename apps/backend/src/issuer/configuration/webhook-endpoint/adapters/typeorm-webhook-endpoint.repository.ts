import type { Repository } from "typeorm";
import { insertNew } from "../../../../database/insert-new.js";
import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import { ResourceIdTaken } from "../../../../shared/domain/conflict-error.js";
import type { WebhookEndpointData } from "../domain/webhook-endpoint-data.js";
import type { WebhookEndpointEntity } from "../entities/webhook-endpoint.entity.js";
import {
    sidesOfStored,
    storedSides,
} from "../entities/webhook-endpoint-sides.transformer.js";
import type { WebhookEndpointRepository } from "../ports/webhook-endpoint.repository.js";

export class TypeOrmWebhookEndpointRepository
    implements WebhookEndpointRepository
{
    constructor(
        private readonly repository: Repository<WebhookEndpointEntity>,
    ) {}

    async listForTenant(tenantId: string): Promise<WebhookEndpointData[]> {
        return (await this.repository.find({ where: { tenantId } })).map(
            (config) => this.toData(config),
        );
    }

    async findForTenant(
        tenantId: string,
        id: string,
    ): Promise<WebhookEndpointData | null> {
        const config = await this.repository.findOneBy({ id, tenantId });
        return config ? this.toData(config) : null;
    }

    existsForTenant(tenantId: string, id: string): Promise<boolean> {
        return this.repository.existsBy({ id, tenantId });
    }

    async create(config: WebhookEndpointData): Promise<WebhookEndpointData> {
        return this.toData(
            await insertNew<WebhookEndpointEntity>(
                this.repository,
                config,
                { id: config.id, tenantId: config.tenantId },
                () => new ResourceIdTaken("Webhook endpoint", config.id),
            ),
        );
    }

    async save(config: WebhookEndpointData): Promise<WebhookEndpointData> {
        // Without the sides: a column that is left out keeps its value, so
        // a side recorded since `config` was read is not lost.
        const { sides: _sides, ...fields } = config;
        await this.repository.save(fields);
        return this.toData(
            await this.repository.findOneByOrFail({
                id: config.id,
                tenantId: config.tenantId,
            }),
        );
    }

    async addSide(
        tenantId: string,
        id: string,
        side: ConfigurationSide,
        onto: readonly ConfigurationSide[],
    ): Promise<ConfigurationSide[] | undefined> {
        // The column as it is stored, which the update compares: a value
        // another writer stored in another order still matches itself.
        const row = await this.repository
            .createQueryBuilder("endpoint")
            .select("endpoint.sides", "sides")
            .where("endpoint.id = :id AND endpoint.tenantId = :tenantId", {
                id,
                tenantId,
            })
            .getRawOne<{ sides: string | null }>();
        if (!row) return undefined;
        const recorded = sidesOfStored(row.sides);
        if (
            recorded.length !== onto.length ||
            recorded.some((one) => !onto.includes(one))
        )
            return undefined;
        if (recorded.includes(side)) return recorded;
        const next = sidesOfStored(storedSides([...recorded, side]));
        // Compare and set: the update applies only to the value that was
        // read, so a side added or an endpoint created anew under the ID
        // in between is not written over.
        const update = this.repository
            .createQueryBuilder()
            .update()
            .set({ sides: next })
            .where(`"id" = :id AND "tenantId" = :tenantId`, { id, tenantId });
        const result = await (row.sides === null
            ? update.andWhere(`"sides" IS NULL`)
            : update.andWhere(`"sides" = :stored`, { stored: row.sides })
        ).execute();
        return result.affected ? next : undefined;
    }

    async deleteForTenant(tenantId: string, id: string): Promise<void> {
        await this.repository.delete({ id, tenantId });
    }

    private toData(config: WebhookEndpointEntity): WebhookEndpointData {
        return {
            id: config.id,
            tenantId: config.tenantId,
            name: config.name,
            description: config.description,
            url: config.url,
            auth: config.auth,
            events: config.events ?? null,
            sides: config.sides ?? [],
        };
    }
}
