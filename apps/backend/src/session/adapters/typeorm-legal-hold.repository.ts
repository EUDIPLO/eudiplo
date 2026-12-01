import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type { LegalHoldData, NewLegalHold } from "../domain/legal-hold.js";
import { LegalHold } from "../entities/legal-hold.entity.js";
import type { LegalHoldRepository } from "../ports/legal-hold.repository.js";

function toData(hold: LegalHold): LegalHoldData {
    return {
        id: hold.id,
        tenantId: hold.tenantId,
        sessionId: hold.sessionId ?? null,
        reference: hold.reference ?? null,
        reason: hold.reason,
        createdAt: hold.createdAt,
        createdBy: hold.createdBy,
    };
}

@Injectable()
export class TypeOrmLegalHoldRepository implements LegalHoldRepository {
    constructor(
        @InjectRepository(LegalHold)
        private readonly holds: Repository<LegalHold>,
    ) {}

    async listForTenant(tenantId: string): Promise<LegalHoldData[]> {
        const holds = await this.holds.find({
            where: { tenantId },
            order: { createdAt: "DESC", id: "ASC" },
        });
        return holds.map(toData);
    }

    async findForTenant(
        tenantId: string,
        id: string,
    ): Promise<LegalHoldData | null> {
        const hold = await this.holds.findOneBy({ tenantId, id });
        return hold ? toData(hold) : null;
    }

    async create(hold: NewLegalHold): Promise<LegalHoldData> {
        // A new random id: an insert, never a replacing save.
        await this.holds.insert(this.holds.create(hold));
        // Read back for the timestamp the database set.
        return toData(
            await this.holds.findOneByOrFail({
                tenantId: hold.tenantId,
                id: hold.id,
            }),
        );
    }

    async deleteForTenant(tenantId: string, id: string): Promise<boolean> {
        const result = await this.holds.delete({ tenantId, id });
        return (result.affected ?? 0) > 0;
    }
}
