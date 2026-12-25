import { Inject, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { SessionStorageConfig } from "../auth/tenant/entities/session-storage-config.js";
import { TenantEntity } from "../auth/tenant/entities/tenant.entity.js";
import {
    type RetentionPeriodSetting,
    retentionForTenant,
    retentionShortenedBy,
    SessionCleanupMode,
    type SessionRetentionSettings,
} from "./domain/session-retention.js";
import { UpdateSessionConfigDto } from "./dto/update-session-config.dto.js";
import {
    retentionDefaults,
    SESSION_SETTINGS,
    type SessionSettings,
} from "./session-settings.js";

/**
 * Service for managing session storage configuration per tenant.
 */
@Injectable()
export class SessionConfigService {
    constructor(
        @InjectRepository(TenantEntity)
        private readonly tenantRepository: Repository<TenantEntity>,
        @Inject(SESSION_SETTINGS)
        private readonly settings: SessionSettings,
    ) {}

    /**
     * Get the default TTL from environment configuration.
     */
    getDefaultTtlSeconds(): number {
        return this.settings.defaultTtlSeconds;
    }

    /**
     * Get the default cleanup mode from environment configuration.
     */
    getDefaultCleanupMode(): SessionCleanupMode {
        return this.settings.defaultCleanupMode;
    }

    /**
     * Get the session storage configuration for a tenant.
     * @param tenantId The tenant ID
     * @returns The session storage configuration or null if not set (uses global defaults)
     */
    async getConfig(tenantId: string): Promise<SessionStorageConfig | null> {
        const tenant = await this.tenantRepository.findOneByOrFail({
            id: tenantId,
        });
        return tenant.sessionConfig ?? null;
    }

    /**
     * Get the effective session storage configuration for a tenant,
     * with defaults applied if no custom config exists.
     * @param tenantId The tenant ID
     * @returns The effective session storage configuration with defaults applied
     */
    async getEffectiveConfig(
        tenantId: string,
    ): Promise<SessionRetentionSettings> {
        // A tenant without a row follows the defaults, as the cleanup job
        // treats sessions of unknown tenants.
        const tenant = await this.tenantRepository.findOneBy({ id: tenantId });
        // The rule of the cleanup job, so callers see what it will do.
        return retentionForTenant(
            { tenantId, ...tenant?.sessionConfig },
            retentionDefaults(this.settings),
        );
    }

    /**
     * Effective session time-to-live of a tenant in seconds: the tenant
     * override if set, otherwise the global SESSION_TTL default.
     */
    async getEffectiveTtlSeconds(tenantId: string): Promise<number> {
        const config = await this.getConfig(tenantId);
        return config?.ttlSeconds ?? this.getDefaultTtlSeconds();
    }

    /**
     * Makes an update, or a reset when `config` is null, that `allow`
     * accepts. The change is judged and stored from one read of the stored
     * configuration: judged on an earlier read, two requests that each
     * remove nothing sooner could together store a configuration that does.
     *
     * @param allow throws to refuse the change; nothing is stored then
     * @returns the change as it was made
     */
    async applyChange(
        tenantId: string,
        config: UpdateSessionConfigDto | null,
        allow: (change: SessionConfigChange) => void,
    ): Promise<SessionConfigChange> {
        const tenant = await this.tenantRepository.findOneByOrFail({
            id: tenantId,
        });
        const change = this.changeOf(
            tenantId,
            tenant.sessionConfig ?? null,
            config,
        );
        allow(change);
        await this.tenantRepository.update(
            { id: tenantId },
            { sessionConfig: change.after },
        );
        return change;
    }

    /**
     * What an update of `before` would do, or a reset when `config` is
     * null: the stored configuration before and after it, and the settings
     * by which the tenant's data would be removed sooner than now.
     */
    private changeOf(
        tenantId: string,
        before: SessionStorageConfig | null,
        config: UpdateSessionConfigDto | null,
    ): SessionConfigChange {
        const after = config ? withUpdate(before, config) : null;
        const defaults = retentionDefaults(this.settings);
        return {
            before,
            after,
            removesSooner: retentionShortenedBy(
                retentionForTenant({ tenantId, ...before }, defaults),
                retentionForTenant({ tenantId, ...after }, defaults),
            ),
        };
    }
}

/** A change of a tenant's session storage configuration. */
export interface SessionConfigChange {
    /** The stored configuration; null when the tenant follows the defaults. */
    before: SessionStorageConfig | null;
    /** The configuration the change stores; null for a reset. */
    after: SessionStorageConfig | null;
    /** The settings in effect by which data would be removed sooner. */
    removesSooner: RetentionPeriodSetting[];
}

/** The stored configuration with an update applied. */
function withUpdate(
    stored: SessionStorageConfig | null | undefined,
    config: UpdateSessionConfigDto,
): SessionStorageConfig {
    const updated: SessionStorageConfig = { ...stored };
    if (config.cleanupMode !== undefined) {
        updated.cleanupMode = config.cleanupMode;
    }
    // null resets to the default, a value sets it.
    for (const field of [
        "ttlSeconds",
        "evidenceRetentionSeconds",
        "logRetentionSeconds",
        "keepIssuanceRecords",
    ] as const) {
        const value = config[field];
        if (value === null) {
            delete updated[field];
        } else if (value !== undefined) {
            (updated as Record<typeof field, unknown>)[field] = value;
        }
    }
    return updated;
}
