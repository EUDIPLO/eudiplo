import {
    type MigrationInterface,
    type QueryRunner,
    TableColumn,
} from "typeorm";

const TABLE = "trust_list";

// What this migration derives and reports is frozen here, so that a later
// change of the TrustList rules does not change what it did.

/**
 * The profile 10.x published for these `providerType` values:
 * `wallet-providers` when every entity is a wallet provider, `eaa-providers`
 * when none is, `undefined` for a mixed list.
 */
function profileOfProviderTypes(
    providerTypes: readonly unknown[],
): "eaa-providers" | "wallet-providers" | undefined {
    const wallet = providerTypes.filter((type) => type === "wallet-provider");
    if (wallet.length === 0) return "eaa-providers";
    return wallet.length === providerTypes.length
        ? "wallet-providers"
        : undefined;
}

/** The fields of Annex E each entity of a wallet providers list lacks. */
function walletProviderIssues(entities: readonly unknown[]): UpgradeIssue[] {
    const issues: UpgradeIssue[] = [];
    entities.forEach((entity, index) => {
        if (!entity || typeof entity !== "object") return;
        const { info, walletSolution } = entity as {
            info?: Record<string, unknown>;
            walletSolution?: unknown;
        };
        if (walletSolution === undefined) {
            issues.push({
                path: `entities.${index}.walletSolution`,
                code: "TRUST_LIST_WALLET_SOLUTION_MISSING",
                message:
                    "Add walletSolution with the name and reference number of the wallet solution: a wallet providers list publishes them as ServiceName and ServiceUniqueIdentifier (ETSI TS 119 602 Table E.3).",
            });
        }
        if (!info || typeof info !== "object") return;
        for (const [field, code, message] of [
            [
                "memberState",
                "TRUST_LIST_ENTITY_MEMBER_STATE_MISSING",
                "Add memberState: the list publishes the ISO 3166-1 alpha-2 code of the EU Member State responsible for the provider in TEInformationURI (ETSI TS 119 602 Table E.2 c).",
            ],
            [
                "country",
                "TRUST_LIST_ENTITY_COUNTRY_MISSING",
                "Add country: TEAddress needs the postal address of the provider, its country included (ETSI TS 119 602 Table E.2 a).",
            ],
            [
                "phone",
                "TRUST_LIST_ENTITY_PHONE_MISSING",
                "Add phone: TEAddress needs the contact telephone number of the provider (ETSI TS 119 602 Table E.2 b).",
            ],
            [
                "streetAddress",
                "TRUST_LIST_ENTITY_STREET_ADDRESS_MISSING",
                "Add streetAddress: TEAddress needs the postal address of the provider (ETSI TS 119 602 Table E.2 a).",
            ],
            [
                "uri",
                "TRUST_LIST_ENTITY_URI_MISSING",
                "Add uri: TEInformationURI needs the web page with the policies, terms and conditions of the provider (ETSI TS 119 602 Table E.2 a).",
            ],
        ] as const) {
            if (info[field] === undefined) {
                issues.push({
                    path: `entities.${index}.info.${field}`,
                    code,
                    message,
                });
            }
        }
    });
    return issues;
}

/** An upgrade issue as `TrustList.upgradeIssues` stores it. */
interface UpgradeIssue {
    path: string;
    code: string;
    message: string;
}

/**
 * Gives every managed trust list one profile and the scheme information of
 * ETSI TS 119 602 (TrustList config format v3, issues #1445 and #1446):
 *
 * - `profile`: derived from the `providerType` of the stored entities, as the
 *   v2 -> v3 config-file migration does: `wallet-providers` when every entity
 *   is a wallet provider, else `eaa-providers`. `providerType` is removed
 *   from the stored entities.
 * - `scheme`, `identifiers`: new and empty. No stored value supplies the
 *   scheme name, the scheme operator's address or the policy or legal notice.
 * - `upgradeIssues`: what each list lacks for this release, among them
 *   always the scheme information, for wallet providers lists the wallet
 *   solution and the entity's country, telephone number, street address and
 *   information URI,
 *   and for a list mixing wallet and attestation providers the split into
 *   two lists (its `providerType` values stay, so that the operator sees
 *   which entity was which).
 *
 * The signed list (`data`, `jwt`) is not touched: every list stays published
 * with its previous content, and renewals keep re-issuing it, until an update
 * supplies the missing fields and clears `upgradeIssues`. Nothing invalid is
 * published in between, and no list disappears for wallets and verifiers.
 */
export class AddTrustListProfile1787250000000 implements MigrationInterface {
    name = "AddTrustListProfile1787250000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(TABLE);
        if (!table) {
            console.log(`[Migration] ${TABLE} table not found — skipping.`);
            return;
        }
        if (!table.findColumnByName("profile")) {
            await queryRunner.addColumn(
                TABLE,
                new TableColumn({
                    name: "profile",
                    type: "varchar",
                    default: "'eaa-providers'",
                    isNullable: false,
                }),
            );
        }
        for (const name of ["scheme", "identifiers", "upgradeIssues"]) {
            if (!table.findColumnByName(name)) {
                await queryRunner.addColumn(
                    TABLE,
                    new TableColumn({ name, type: "json", isNullable: true }),
                );
            }
        }
        if (!table.findColumnByName("entityConfig")) return;

        const escape = (identifier: string) =>
            queryRunner.connection.driver.escape(identifier);
        const param = (n: number) =>
            queryRunner.connection.options.type === "postgres" ? `$${n}` : "?";

        const rows: Array<{
            id: string;
            tenantId: string;
            entityConfig: unknown;
            scheme: unknown;
            upgradeIssues: unknown;
        }> = await queryRunner.query(
            `SELECT ${escape("id")}, ${escape("tenantId")}, ${escape("entityConfig")}, ${escape("scheme")}, ${escape("upgradeIssues")} FROM ${escape(TABLE)}`,
        );

        const flagged: string[] = [];
        for (const row of rows) {
            // Running the migration again leaves migrated lists alone: each
            // has upgrade issues, or a scheme once it was updated.
            if (row.scheme != null || row.upgradeIssues != null) continue;
            const parsed =
                typeof row.entityConfig === "string"
                    ? JSON.parse(row.entityConfig)
                    : row.entityConfig;
            const entities: unknown[] = Array.isArray(parsed) ? parsed : [];
            const providerTypes = entities.map(
                (entity) =>
                    (entity as { providerType?: unknown } | null)?.providerType,
            );
            const derived = profileOfProviderTypes(providerTypes);
            const issues: UpgradeIssue[] = [
                {
                    path: "scheme",
                    code: "TRUST_LIST_SCHEME_MISSING",
                    message:
                        "Add the scheme information: the scheme name, the address of the scheme operator, the scheme information URI and a policy URI or legal notice (ETSI TS 119 602 clause 6.3.0). Until then the list stays published as before.",
                },
            ];
            let stored = entities;
            if (derived) {
                stored = entities.map((entity) => {
                    if (!entity || typeof entity !== "object") return entity;
                    const { providerType: _, ...rest } = entity as Record<
                        string,
                        unknown
                    >;
                    return rest;
                });
                if (derived === "wallet-providers") {
                    issues.push(...walletProviderIssues(stored));
                }
            } else {
                issues.push({
                    path: "entities",
                    code: "TRUST_LIST_PROFILE_MIXED",
                    message:
                        "The list mixes wallet providers and attestation providers, which this release refuses. Split it into one list per profile; until then it stays published as before.",
                });
            }
            await queryRunner.query(
                `UPDATE ${escape(TABLE)} SET ${escape("profile")} = ${param(1)}, ${escape("entityConfig")} = ${param(2)}, ${escape("upgradeIssues")} = ${param(3)} WHERE ${escape("id")} = ${param(4)} AND ${escape("tenantId")} = ${param(5)}`,
                [
                    derived ?? "eaa-providers",
                    JSON.stringify(stored),
                    JSON.stringify(issues),
                    row.id,
                    row.tenantId,
                ],
            );
            flagged.push(`${row.tenantId}/${row.id}`);
        }
        if (flagged.length > 0) {
            console.warn(
                `[Migration] Trust lists that keep their published content until an update adds the scheme information and the fields of their profile (see upgradeIssues): ${flagged.join(", ")}`,
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        const table = await queryRunner.getTable(TABLE);
        if (!table) return;
        if (
            table.findColumnByName("profile") &&
            table.findColumnByName("entityConfig")
        ) {
            // 10.x reads an entity without providerType as an attestation
            // provider: give the entities of wallet providers lists theirs
            // back. PID providers lists become attestation provider lists.
            const escape = (identifier: string) =>
                queryRunner.connection.driver.escape(identifier);
            const param = (n: number) =>
                queryRunner.connection.options.type === "postgres"
                    ? `$${n}`
                    : "?";
            const rows: Array<{
                id: string;
                tenantId: string;
                entityConfig: unknown;
            }> = await queryRunner.query(
                `SELECT ${escape("id")}, ${escape("tenantId")}, ${escape("entityConfig")} FROM ${escape(TABLE)} WHERE ${escape("profile")} = ${param(1)}`,
                ["wallet-providers"],
            );
            for (const row of rows) {
                const parsed =
                    typeof row.entityConfig === "string"
                        ? JSON.parse(row.entityConfig)
                        : row.entityConfig;
                if (!Array.isArray(parsed)) continue;
                await queryRunner.query(
                    `UPDATE ${escape(TABLE)} SET ${escape("entityConfig")} = ${param(1)} WHERE ${escape("id")} = ${param(2)} AND ${escape("tenantId")} = ${param(3)}`,
                    [
                        JSON.stringify(
                            parsed.map((entity: Record<string, unknown>) => ({
                                ...entity,
                                providerType: "wallet-provider",
                            })),
                        ),
                        row.id,
                        row.tenantId,
                    ],
                );
            }
        }
        for (const name of [
            "profile",
            "scheme",
            "identifiers",
            "upgradeIssues",
        ]) {
            if (table.findColumnByName(name)) {
                await queryRunner.dropColumn(TABLE, name);
            }
        }
    }
}
