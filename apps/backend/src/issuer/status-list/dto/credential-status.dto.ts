import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
    STATUS_CHANGE_CAUSES,
    type StatusChangeCause,
} from "../domain/status-change.js";

/** Who made a status change. */
export class StatusChangedByDto {
    @ApiProperty({ enum: ["user", "client", "system"] })
    type!: "user" | "client" | "system";

    @ApiPropertyOptional({ description: "The user or client ID." })
    id?: string;

    @ApiPropertyOptional({
        description: "The client a user made the change with.",
    })
    display?: string;
}

/**
 * The current status of one credential issued in a session, as published in
 * its status list.
 */
export class CredentialStatusDto {
    @ApiProperty({
        description: "Credential configuration the credential was issued for.",
    })
    credentialConfigurationId!: string;

    @ApiProperty({ description: "ID of the status list holding the entry." })
    statusListId!: string;

    @ApiProperty({ description: "Index of the entry in the status list." })
    index!: number;

    @ApiProperty({
        description:
            "Current status: 0 = valid, 1 = revoked, 2 = suspended. Lists with more bits per entry can hold higher values.",
    })
    status!: number;

    @ApiProperty({
        description:
            "Bits per entry of the status list. Suspension (2) needs at least 2.",
        enum: [1, 2, 4, 8],
    })
    bits!: number;

    @ApiPropertyOptional({
        description:
            "When the status value last changed, through POST /api/session/revoke, when activeCredentials revokes a previous credential, when revokeWithWalletUnit revokes it, or when a change of the embedded disclosure policy revokes it (ISO 8601). Absent if it has not changed since issuance, or only changed before this field was recorded.",
        format: "date-time",
    })
    statusUpdatedAt?: string;

    @ApiPropertyOptional({
        description:
            "What caused the last status change: `api` (POST /api/session/revoke or /api/session/revoke-by-reference), `active_credentials` (a newer credential replaced it), `wallet_unit_revoked` (revokeWithWalletUnit), `disclosure_policy_changed` (revokeOnDisclosurePolicyChange), `bulk_revocation` or `reconcile` (re-applied from the event register after a database restore). Absent if the status has not changed since issuance, or only changed before this was recorded.",
        enum: STATUS_CHANGE_CAUSES,
    })
    cause?: StatusChangeCause;

    @ApiPropertyOptional({
        description:
            "Reason code of the last status change, one of `STATUS_CHANGE_REASONS`. Automatic changes set `wallet_revoked` (wallet unit), `policy_non_compliance` (disclosure policy) or `other` (replaced by a newer credential). Never published in the status list.",
    })
    reason?: string;

    @ApiPropertyOptional({
        description: "Comment the requester gave with the last status change.",
    })
    comment?: string;

    @ApiPropertyOptional({
        description:
            "Who made the last status change: a `user` (with the client in `display`), a `client`, or `system` for automatic changes.",
        type: () => StatusChangedByDto,
    })
    changedBy?: StatusChangedByDto;

    @ApiPropertyOptional({
        description:
            "ID of the bulk revocation job that made the last status change.",
    })
    bulkRevocationId?: string;
}
