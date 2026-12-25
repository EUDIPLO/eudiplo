import { Injectable } from '@angular/core';
import {
  sessionConfigControllerGetConfig,
  sessionConfigControllerUpdateConfig,
  sessionConfigControllerResetConfig,
  sessionControllerGetSessionStats,
  type SessionRetentionDto,
  SessionStorageConfig,
  UpdateSessionConfigDto,
} from '@eudiplo/sdk-core';

export type SessionCleanupMode = NonNullable<SessionStorageConfig['cleanupMode']>;

export const cleanupModes: { value: SessionCleanupMode; label: string; description: string }[] = [
  { value: 'full', label: 'Full Delete', description: 'Delete entire session record' },
  {
    value: 'anonymize',
    label: 'Anonymize',
    description: 'Keep metadata but remove personal data (credentials, etc.)',
  },
];

/** How long the form waits for the settings in effect before it shows without them. */
const LOOKUP_TIMEOUT_MS = 10_000;

@Injectable({
  providedIn: 'root',
})
export class SessionConfigService {
  /**
   * Get the current session storage configuration.
   */
  async getConfig(): Promise<SessionStorageConfig | null> {
    const response = await sessionConfigControllerGetConfig<true>({});
    return response.data;
  }

  /**
   * The settings in effect: the tenant's values, else the global defaults of
   * the instance. `GET /api/session/stats` reports them with its counts, which
   * the time range keeps empty.
   */
  async getRetentionInEffect(): Promise<SessionRetentionDto> {
    const response = await sessionControllerGetSessionStats<true>({
      query: { createdFrom: new Date().toISOString() },
      // The form waits for the answer; a stalled request must not keep it from showing.
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    return response.data.retention;
  }

  /**
   * Update the session storage configuration. Omitted fields keep their stored
   * value; `ttlSeconds: null` removes the TTL override.
   */
  async updateConfig(config: UpdateSessionConfigDto): Promise<SessionStorageConfig> {
    const response = await sessionConfigControllerUpdateConfig<true>({
      body: config,
    });
    return response.data;
  }

  /**
   * Reset the session storage configuration to defaults.
   */
  async resetConfig(): Promise<void> {
    await sessionConfigControllerResetConfig<true>({});
  }
}
