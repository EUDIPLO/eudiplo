import { vi } from 'vitest';
import { IssuanceConfigService, IssuerMetadataUnanswered } from './issuance-config.service';

/**
 * Lets the real `IssuanceConfigService` take the tenant's issuer metadata to say that an
 * issuance configuration is stored (true) or that none is (false), or lets a proxy answer in
 * place of the backend ('unknown'), without a request. Call it again to change the answer.
 * Returns the spy on that lookup, to check whether the service asked at all. The `JwtService`
 * of the test needs `getTenantId`.
 */
export function answerIssuerMetadata(service: IssuanceConfigService, stored: boolean | 'unknown') {
  const spy = vi.spyOn(
    service as unknown as { hasStoredConfig: (tenantId: string) => Promise<boolean> },
    'hasStoredConfig'
  );
  return stored === 'unknown'
    ? spy.mockRejectedValue(new IssuerMetadataUnanswered(502))
    : spy.mockResolvedValue(stored);
}
