import { Injectable } from '@angular/core';
import {
  statusListConfigControllerGetConfig,
  statusListConfigControllerUpdateConfig,
  statusListConfigControllerResetConfig,
  statusListPublicationControllerGetTarget,
  statusListPublicationControllerRemoveTarget,
  statusListPublicationControllerSetTarget,
  StatusListConfig,
  StatusListPublicationTargetDto,
  UpdateStatusListConfigDto,
} from '@eudiplo/sdk-core';

export const bitsOptions = [
  { value: 1, label: '1 bit', description: 'Valid/Revoked only (2 states)' },
  { value: 2, label: '2 bits', description: 'Valid/Revoked/Suspended (4 states)' },
  { value: 4, label: '4 bits', description: 'Extended status values (16 states)' },
  { value: 8, label: '8 bits', description: 'Full byte (256 states)' },
];

@Injectable({
  providedIn: 'root',
})
export class StatusListConfigService {
  /**
   * Get the settings the tenant stores; `{}` when it stores none.
   */
  async getConfig(): Promise<StatusListConfig | null> {
    // Without settings the backend answers an empty body without a
    // Content-Type, which the SDK would otherwise return as a raw stream.
    const response = await statusListConfigControllerGetConfig<true>({ parseAs: 'json' });
    return response.data ?? null;
  }

  /**
   * Replace the stored settings; omitted settings follow the instance defaults.
   */
  async updateConfig(config: UpdateStatusListConfigDto): Promise<StatusListConfig> {
    const response = await statusListConfigControllerUpdateConfig<true>({
      body: config,
    });
    return response.data;
  }

  /**
   * Reset the status list configuration to defaults.
   */
  async resetConfig(): Promise<void> {
    await statusListConfigControllerResetConfig<true>({});
  }

  /**
   * The tenant's status list publication target, or null without one. A
   * literal secret access key comes back as `<redacted>`.
   */
  async getPublicationTarget(): Promise<StatusListPublicationTargetDto | null> {
    // Without a target the backend answers an empty body without a Content-Type,
    // which the SDK parses as `{}`.
    const response = await statusListPublicationControllerGetTarget<true>({ parseAs: 'json' });
    return response.data?.type ? response.data : null;
  }

  /** Replaces the publication target; returns it as stored, the secret redacted. */
  async setPublicationTarget(
    target: StatusListPublicationTargetDto
  ): Promise<StatusListPublicationTargetDto> {
    const response = await statusListPublicationControllerSetTarget<true>({ body: target });
    return response.data;
  }

  /** Removes the publication target; refused (409) while status lists are served from it. */
  async removePublicationTarget(): Promise<void> {
    await statusListPublicationControllerRemoveTarget<true>({});
  }
}
