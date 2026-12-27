import { ApiProperty } from "@nestjs/swagger";

/**
 * How long the audit log is kept. Set by the operator with
 * `AUDIT_LOG_RETENTION_DAYS` and `AUDIT_LOG_MAX_ENTRIES_PER_TENANT`; tenants
 * cannot change or bypass it.
 */
export class AuditLogRetentionResponseDto {
    @ApiProperty({
        description:
            "Entries older than this many days are deleted daily. 0 means no age limit.",
        minimum: 0,
    })
    retentionDays!: number;

    @ApiProperty({
        description:
            "Only this many of a tenant's newest entries are kept in each of six groups: access entries, exports of the event register and the tenant, exports of configuration, exports of key chains, actions on sessions, credentials and webhook deliveries, and all other entries. The records of pruning runs (`audit_log_pruned`) are kept apart from them, up to the same number. 0 means no count limit.",
        minimum: 0,
    })
    maxEntriesPerTenant!: number;
}
