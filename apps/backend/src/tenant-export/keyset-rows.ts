import type { ObjectLiteral, Repository, SelectQueryBuilder } from "typeorm";

/** Rows read per query; one batch is the most the export holds at a time. */
const BATCH_SIZE = 200;

/** How to read one table in batches. */
export interface TableSource<T extends ObjectLiteral> {
    repository: Repository<T>;
    /** Columns unique within the tenant, in the order of the part. */
    keys: string[];
    /** Columns to read; all when absent. */
    select?: string[];
    /** Limits the rows to the tenant; by default on the row's `tenantId`. */
    scope?: (
        query: SelectQueryBuilder<T>,
        tenantId: string,
    ) => SelectQueryBuilder<T>;
}

/**
 * The tenant's rows of one table in batches, ordered by `keys`, each batch
 * starting after the last row of the one before (keyset paging), so a batch
 * costs the same however far into the table it is.
 */
export async function* keysetRows<T extends ObjectLiteral>(
    tenantId: string,
    source: TableSource<T>,
): AsyncGenerator<T[]> {
    const { repository, keys } = source;
    let after: unknown[] | undefined;
    for (;;) {
        let query = repository.createQueryBuilder("t");
        if (source.select)
            query = query.select(
                [...new Set([...keys, ...source.select])].map(
                    (column) => `t.${column}`,
                ),
            );
        query = source.scope
            ? source.scope(query, tenantId)
            : query.where("t.tenantId = :tenantId", { tenantId });
        if (after) {
            const parameters = Object.fromEntries(
                after.map((value, i) => [`after${i}`, value]),
            );
            // (k0 > a0) OR (k0 = a0 AND k1 > a1) OR …
            const alternatives = keys.map((key, i) => {
                const equal = keys
                    .slice(0, i)
                    .map((earlier, j) => `t.${earlier} = :after${j}`);
                return [...equal, `t.${key} > :after${i}`].join(" AND ");
            });
            const condition = alternatives
                .map((alternative) => "(" + alternative + ")")
                .join(" OR ");
            query = query.andWhere("(" + condition + ")", parameters);
        }
        for (const key of keys) query = query.addOrderBy(`t.${key}`, "ASC");
        const rows = await query.limit(BATCH_SIZE).getMany();
        if (rows.length === 0) return;
        yield rows;
        if (rows.length < BATCH_SIZE) return;
        const last = rows.at(-1) as Record<string, unknown>;
        after = keys.map((key) => last[key]);
    }
}
