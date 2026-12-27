import { Inject, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { SessionStorageConfig } from "../auth/tenant/entities/session-storage-config.js";
import { TenantEntity } from "../auth/tenant/entities/tenant.entity.js";
import {
    retentionForTenant,
    SessionCleanupMode,
    type SessionRetentionChange,
    type SessionRetentionSettings,
} from "./domain/session-retention.js";
import { UpdateSessionConfigDto } from "./dto/update-session-config.dto.js";
import {
    retentionDefaults,
    SESSION_SETTINGS,
    type SessionSettings,
} from "./session-settings.js";

/** A change of a tenant's settings that is not stored yet. */
export interface SessionConfigChange extends SessionRetentionChange {
    /** The overrides stored now and those the change stores; null for none. */
    stored: SessionStorageConfig | null;
    next: SessionStorageConfig | null;
}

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
     * What an update of the settings would store and change. Nothing is
     * written, so the caller can check the change before it stores it with
     * {@link applyChange}.
     */
    async planUpdate(
        tenantId: string,
        config: UpdateSessionConfigDto,
    ): Promise<SessionConfigChange> {
        const stored = await this.getConfig(tenantId);
        const next: SessionStorageConfig = { ...stored };

        // Handle cleanupMode
        if (config.cleanupMode !== undefined) {
            next.cleanupMode = config.cleanupMode;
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
                delete next[field];
            } else if (value !== undefined) {
                (next as Record<typeof field, unknown>)[field] = value;
            }
        }
        return this.changeOf(tenantId, stored, next);
    }

    /** What a reset to the global defaults would change; see {@link planUpdate}. */
    async planReset(tenantId: string): Promise<SessionConfigChange> {
        return this.changeOf(tenantId, await this.getConfig(tenantId), null);
    }

    /**
     * Store a planned change. Nothing else writes the settings since they
     * were read for the plan: requests that change the tenant hold its
     * configuration lock (ConfigGenerationInterceptor), and a second one
     * answers 409.
     */
    async applyChange(
        tenantId: string,
        change: SessionConfigChange,
    ): Promise<void> {
        await this.tenantRepository.update(
            { id: tenantId },
            { sessionConfig: change.next },
        );
    }

    private changeOf(
        tenantId: string,
        stored: SessionStorageConfig | null,
        next: SessionStorageConfig | null,
    ): SessionConfigChange {
        const defaults = retentionDefaults(this.settings);
        return {
            stored,
            next,
            before: retentionForTenant({ tenantId, ...stored }, defaults),
            after: retentionForTenant({ tenantId, ...next }, defaults),
        };
    }
}
