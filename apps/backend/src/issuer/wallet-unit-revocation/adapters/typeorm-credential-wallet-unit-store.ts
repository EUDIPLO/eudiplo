import { Brackets, LessThanOrEqual, type Repository } from "typeorm";
import { CredentialWalletUnit } from "../../status-list/entities/credential-wallet-unit.entity.js";
import type {
    CredentialBoundToWalletUnit,
    CredentialStatusEntry,
    CredentialWalletUnitStore,
    WalletUnitList,
    WalletUnitListMechanism,
    WalletUnitRecordKey,
} from "../ports/wallet-unit-revocation.ports.js";

/** The column that names the list of each mechanism. */
const LIST_URI_COLUMN = {
    statusList: "walletUnitStatusUri",
    identifierList: "walletUnitIdentifierListUri",
} as const satisfies Record<WalletUnitListMechanism, string>;

/** Records per delete statement, below the parameter limits of both drivers. */
const DELETE_CHUNK_SIZE = 200;

export class TypeOrmCredentialWalletUnitStore
    implements CredentialWalletUnitStore
{
    constructor(
        private readonly repository: Repository<CredentialWalletUnit>,
    ) {}

    async deleteExpired(now: Date): Promise<void> {
        await this.repository.delete({
            credentialExpiresAt: LessThanOrEqual(now),
        });
    }

    async listLists(now: Date): Promise<WalletUnitList[]> {
        const lists: WalletUnitList[] = [];
        for (const mechanism of ["statusList", "identifierList"] as const) {
            const rows = await this.repository
                .createQueryBuilder("record")
                .select("record.tenantId", "tenantId")
                .addSelect(`record.${LIST_URI_COLUMN[mechanism]}`, "uri")
                .where(`record.${LIST_URI_COLUMN[mechanism]} IS NOT NULL`)
                .andWhere(this.notExpired(now))
                .distinct(true)
                .getRawMany<{ tenantId: string; uri: string }>();
            lists.push(
                ...rows.map((row) => ({
                    tenantId: row.tenantId,
                    mechanism,
                    uri: row.uri,
                })),
            );
        }
        return lists;
    }

    async findByList(
        list: WalletUnitList,
        now: Date,
        page: { after?: WalletUnitRecordKey; limit: number },
    ): Promise<CredentialBoundToWalletUnit[]> {
        const query = this.repository
            .createQueryBuilder("record")
            .where("record.tenantId = :tenantId", { tenantId: list.tenantId })
            .andWhere(`record.${LIST_URI_COLUMN[list.mechanism]} = :uri`, {
                uri: list.uri,
            })
            .andWhere(this.notExpired(now));
        const { after } = page;
        if (after) {
            // After (statusListId, index, attestationKind) in that order:
            // both attestations of a credential can name the same list.
            query.andWhere(
                new Brackets((q) => {
                    q.where("record.statusListId > :afterList", {
                        afterList: after.statusListId,
                    })
                        .orWhere(
                            new Brackets((same) => {
                                same.where("record.statusListId = :afterList", {
                                    afterList: after.statusListId,
                                }).andWhere("record.index > :afterIndex", {
                                    afterIndex: after.index,
                                });
                            }),
                        )
                        .orWhere(
                            new Brackets((same) => {
                                same.where("record.statusListId = :afterList", {
                                    afterList: after.statusListId,
                                })
                                    .andWhere("record.index = :afterIndex", {
                                        afterIndex: after.index,
                                    })
                                    .andWhere(
                                        "record.attestationKind > :afterKind",
                                        { afterKind: after.attestationKind },
                                    );
                            }),
                        );
                }),
            );
        }
        const records = await query
            .orderBy("record.statusListId", "ASC")
            .addOrderBy("record.index", "ASC")
            .addOrderBy("record.attestationKind", "ASC")
            .take(page.limit)
            .getMany();
        return records.map((record) => ({
            tenantId: record.tenantId,
            statusListId: record.statusListId,
            index: record.index,
            attestationKind: record.attestationKind,
            sessionId: record.sessionId,
            credentialConfigurationId: record.credentialConfigurationId,
            walletUnit: {
                ...(record.walletUnitStatusUri !== null &&
                    record.walletUnitStatusIdx !== null && {
                        statusUri: record.walletUnitStatusUri,
                        statusIdx: record.walletUnitStatusIdx,
                    }),
                ...(record.walletUnitIdentifierListUri !== null &&
                    record.walletUnitIdentifierListId !== null && {
                        identifierList: {
                            uri: record.walletUnitIdentifierListUri,
                            id: record.walletUnitIdentifierListId,
                        },
                    }),
                certificates: record.walletUnitCertificates,
            },
        }));
    }

    async delete(
        tenantId: string,
        entries: readonly CredentialStatusEntry[],
    ): Promise<void> {
        for (let i = 0; i < entries.length; i += DELETE_CHUNK_SIZE) {
            const chunk = entries.slice(i, i + DELETE_CHUNK_SIZE);
            // Every attestation kind of each entry. An array passed to
            // `repository.delete` would be read as primary keys, which
            // include the attestation kind.
            await this.repository
                .createQueryBuilder()
                .delete()
                .where(`"tenantId" = :tenantId`, { tenantId })
                .andWhere(
                    new Brackets((q) => {
                        chunk.forEach((entry, n) => {
                            q.orWhere(
                                `("statusListId" = :list${n} AND "index" = :index${n})`,
                                {
                                    [`list${n}`]: entry.statusListId,
                                    [`index${n}`]: entry.index,
                                },
                            );
                        });
                    }),
                )
                .execute();
        }
    }

    private notExpired(now: Date): Brackets {
        return new Brackets((query) => {
            query
                .where("record.credentialExpiresAt IS NULL")
                .orWhere("record.credentialExpiresAt > :now", {
                    now: now.getTime(),
                });
        });
    }
}
