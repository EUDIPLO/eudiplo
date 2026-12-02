import { ApiProperty } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";

/** Exported status changes per request; the CLI sends more in several. */
const MAX_EXPORTED_CHANGES = 20_000;

const ExportedStatusChangeSchema = z
    .object({
        statusListId: z.string().min(1).max(255),
        index: z.number().int().min(0),
        status: z.number().int().min(0).max(255),
        sequence: z.number().int().min(1),
        timestamp: z.iso.datetime({ offset: true }),
        reason: z.string().min(1).max(64).optional(),
    })
    .strict();

const ExportedIssuedEntrySchema = z
    .object({
        uri: z.string().min(1).max(2048),
        index: z.number().int().min(0),
        timestamp: z.iso.datetime({ offset: true }),
    })
    .strict();

const ReconcileStatusListsSchema = z
    .object({
        dryRun: z
            .boolean()
            .optional()
            .describe(
                "Report what would be re-applied without changing a status list.",
            ),
        expectedHead: z
            .object({
                sequence: z.number().int().min(1),
                hash: z.string().regex(/^[0-9a-f]{64}$/),
            })
            .strict()
            .optional()
            .describe(
                "`lastSequence` and `headHash` from the manifest of an event register export taken before the restore (`eudiplo events export`). When the register no longer holds that event with that hash, it was restored as well and `registerBehind` says so. Requires `tenant:admin`.",
            ),
        exportTenantId: z
            .string()
            .min(1)
            .optional()
            .describe(
                "`tenantId` from the manifest of the export `exportedChanges` and `exportedIssued` come from; must be the caller's tenant.",
            ),
        exportedChanges: z
            .array(ExportedStatusChangeSchema)
            .max(MAX_EXPORTED_CHANGES)
            .optional()
            .describe(
                "The latest `credential.status_changed` event per entry from an export of the register taken before the restore, for a register that was restored as well. Merged with the stored register by `timestamp`; the later event of an entry wins. Like the register's own events, they are only re-applied toward a final state. A `reason` not in `STATUS_CHANGE_REASONS` is dropped. Requires `tenant:admin`: EUDIPLO cannot verify an export.",
            ),
        exportedIssued: z
            .array(ExportedIssuedEntrySchema)
            .max(MAX_EXPORTED_CHANGES)
            .optional()
            .describe(
                "The status list entries (`statusList` `uri` and `index`, and the event's `timestamp`) of the `credential.prepared` events of that export: indexes of credentials issued after the backup, taken off the free entries. Requires `tenant:admin`.",
            ),
    })
    .strict()
    .refine(
        (value) =>
            (value.exportedChanges === undefined &&
                value.exportedIssued === undefined) ||
            value.exportTenantId !== undefined,
        {
            message:
                "exportedChanges and exportedIssued require exportTenantId.",
            path: ["exportTenantId"],
        },
    )
    .describe(
        "Reconcile the tenant's status lists with the event register, for example after a database restore.",
    );

export class ReconcileStatusListsDto extends createZodDto(
    ReconcileStatusListsSchema,
) {}

/** An entry set to the status of its latest register event. */
export class ReapplyEntryDto {
    @ApiProperty()
    index!: number;

    @ApiProperty({ description: "The status the list held." })
    previousStatus!: number;

    @ApiProperty({ description: "The status re-applied from the register." })
    status!: number;

    @ApiProperty({
        description:
            "Sequence of the `credential.status_changed` event in the register.",
    })
    sequence!: number;

    @ApiProperty({
        enum: ["register", "export"],
        description:
            "`register` for an event of the stored register, `export` for one of `exportedChanges`.",
    })
    source!: "register" | "export";
}

/** A difference between list and register that is not re-applied. */
export class KeptDifferenceDto {
    @ApiProperty()
    index!: number;

    @ApiProperty()
    listStatus!: number;

    @ApiProperty()
    registerStatus!: number;

    @ApiProperty()
    sequence!: number;

    @ApiProperty({ enum: ["register", "export"] })
    source!: "register" | "export";
}

/** What reconciling did, or would do, to one status list. */
export class ListReconcileReportDto {
    @ApiProperty()
    statusListId!: string;

    @ApiProperty()
    uri!: string;

    @ApiProperty({
        type: [ReapplyEntryDto],
        description:
            "Revocations and suspensions re-applied (with `dryRun`: that would be).",
    })
    reapplied!: ReapplyEntryDto[];

    @ApiProperty({
        type: [KeptDifferenceDto],
        description:
            "Differences left as they are because they would not move the entry toward a final state, such as a reinstatement or a change of a revoked entry.",
    })
    kept!: KeptDifferenceDto[];

    @ApiProperty({
        description:
            "Free indexes of credentials issued after the backup, taken off the list's free entries so they are not handed out again.",
    })
    reserved!: number;

    @ApiProperty({
        type: [Number],
        description:
            "Indexes the register names that the stored list does not have.",
    })
    outOfRange!: number[];

    @ApiProperty({
        description: "Whether the list's tokens were signed again.",
    })
    published!: boolean;
}

/** A sign that the register lacks status changes. */
export class RegisterBehindFindingDto {
    @ApiProperty({
        enum: [
            "expected_head_missing",
            "expected_head_mismatch",
            "status_changes_not_in_register",
            "published_token_not_in_register",
        ],
    })
    reason!:
        | "expected_head_missing"
        | "expected_head_mismatch"
        | "status_changes_not_in_register"
        | "published_token_not_in_register";

    @ApiProperty()
    message!: string;
}

/** The result of reconciling the tenant's status lists. */
export class ReconcileStatusListsResponseDto {
    @ApiProperty()
    dryRun!: boolean;

    @ApiProperty({
        type: [RegisterBehindFindingDto],
        description:
            "Empty unless the register looks older than the status lists. Then it cannot re-apply the changes it lacks: re-apply them from an export taken before the restore (`exportedChanges`, `exportedIssued`).",
    })
    registerBehind!: RegisterBehindFindingDto[];

    @ApiProperty({
        type: [ListReconcileReportDto],
        description: "The lists that differ from the register.",
    })
    lists!: ListReconcileReportDto[];

    @ApiProperty({
        type: [String],
        description: "Status lists the register names that are not stored.",
    })
    missingLists!: string[];

    @ApiProperty({ description: "Entries re-applied in all lists." })
    reapplied!: number;
}
