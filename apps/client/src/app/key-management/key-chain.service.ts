import { Injectable } from '@angular/core';
import {
  type DefaultAccessKeyChainDto,
  type KmsConfigDto,
  type KmsProvidersResponseDto,
  type KmsTenantConfigResponseDto,
  type KeyChainCreateDto,
  type KeyChainImportDto,
  type KeyChainResponseDto,
  type KeyChainUpdateDto,
  keyChainControllerCreate,
  keyChainControllerCreateCsr,
  keyChainControllerDelete,
  keyChainControllerDeleteTenantKmsConfig,
  keyChainControllerGetAll,
  keyChainControllerGetById,
  keyChainControllerGetProviders,
  keyChainControllerGetProvidersHealth,
  keyChainControllerGetTenantKmsConfig,
  keyChainControllerImport,
  keyChainControllerRotate,
  keyChainControllerUpdate,
  keyChainControllerUpdateTenantKmsConfig,
  defaultAccessKeyChainControllerGet,
  defaultAccessKeyChainControllerSet,
} from '@eudiplo/sdk-core';
import type { Role } from '../services/jwt.service';
import { hasHttpStatus } from '../utils/error-message';

/**
 * Roles that list key chains and read the KMS providers. Creating, rotating
 * and deleting key chains needs `keys:manage`.
 */
export const KEY_CHAIN_ROLES: Role[] = ['issuance:read', 'presentation:read', 'keys:manage'];

/**
 * The role that reads and changes the tenant's own KMS provider settings. It includes
 * `keys:manage`, and `keys:export` and `tenant:admin` include it.
 */
export const KMS_ADMIN_ROLE: Role = 'kms:manage';

/**
 * The role that creates, imports, changes, rotates and deletes key chains,
 * requests their certificates and sets the default access key chain.
 */
export const KEY_ADMIN_ROLE: Role = 'keys:manage';

/** Says where a caller without `keys:manage` would be offered to create a key chain. */
export const KEY_CREATE_LOCKED_MESSAGE = 'Creating key chains needs the keys:manage role.';

/** Message shown when the backend rejects a change of the tenant's KMS provider settings. */
export const KMS_ADMIN_FORBIDDEN_MESSAGE =
  'This action requires the kms:manage role, which keys:export and tenant:admin include';

/** True when the SDK error is the backend's 403 response. */
export function isForbidden(error: unknown): boolean {
  return hasHttpStatus(error, 403);
}

/**
 * Service for managing unified key chains.
 *
 * A key chain encapsulates:
 * - An optional root CA key (for internal certificate chains)
 * - An active signing key with its certificate
 * - Rotation policy and previous keys (for grace period)
 */
@Injectable({
  providedIn: 'root',
})
export class KeyChainService {
  /**
   * Get available KMS providers and configured default provider.
   */
  async getProviders(): Promise<KmsProvidersResponseDto> {
    const response = await keyChainControllerGetProviders();
    return response.data as KmsProvidersResponseDto;
  }

  /**
   * Get runtime health for all configured KMS providers.
   */
  async getProvidersHealth(): Promise<
    {
      providerId: string;
      type: string;
      ok: boolean;
      latencyMs?: number;
      error?: string;
    }[]
  > {
    const response = await keyChainControllerGetProvidersHealth();
    return (
      (response.data as
        | {
            providerId: string;
            type: string;
            ok: boolean;
            latencyMs?: number;
            error?: string;
          }[]
        | undefined) || []
    );
  }

  /**
   * The tenant's own configuration and the effective one. Answers 400 with the reason while the
   * tenant's providers do not load. Requires kms:manage.
   */
  async getTenantKmsConfig(): Promise<KmsTenantConfigResponseDto> {
    const response = await keyChainControllerGetTenantKmsConfig();
    return response.data as KmsTenantConfigResponseDto;
  }

  /** Requires kms:manage. */
  async updateTenantKmsConfig(config: KmsConfigDto): Promise<KmsTenantConfigResponseDto> {
    const response = await keyChainControllerUpdateTenantKmsConfig({
      body: config,
    });
    return response.data as KmsTenantConfigResponseDto;
  }

  /** Requires kms:manage. */
  async deleteTenantKmsConfig(): Promise<void> {
    await keyChainControllerDeleteTenantKmsConfig();
  }

  /**
   * Get all key chains for the current tenant.
   */
  async getAll(): Promise<KeyChainResponseDto[]> {
    const response = await keyChainControllerGetAll();
    return (response.data as KeyChainResponseDto[]) || [];
  }

  /**
   * Get a specific key chain by ID.
   */
  async getById(id: string): Promise<KeyChainResponseDto> {
    const response = await keyChainControllerGetById({ path: { id } });
    return response.data as KeyChainResponseDto;
  }

  /**
   * Create a new key chain.
   */
  async create(data: KeyChainCreateDto): Promise<{ id: string }> {
    const response = await keyChainControllerCreate({ body: data });
    return response.data as { id: string };
  }

  /** Import key material and an externally issued certificate chain. */
  async import(data: KeyChainImportDto): Promise<{ id: string }> {
    const response = await keyChainControllerImport({ body: data });
    return response.data as { id: string };
  }

  /**
   * Update a key chain.
   */
  async update(id: string, data: KeyChainUpdateDto): Promise<void> {
    await keyChainControllerUpdate({ path: { id }, body: data });
  }

  /**
   * A certificate signing request for the active key of the key chain, for a
   * CA outside EUDIPLO. Without a subject, the backend uses `CN=<id>`.
   */
  async createCsr(id: string, subject?: string): Promise<string> {
    const response = await keyChainControllerCreateCsr({
      path: { id },
      query: subject ? { subject } : undefined,
    });
    return response.data!.csr;
  }

  /**
   * Delete a key chain.
   */
  async delete(id: string): Promise<void> {
    await keyChainControllerDelete({ path: { id } });
  }

  /**
   * Manually trigger key rotation for a key chain.
   */
  async rotate(id: string): Promise<void> {
    await keyChainControllerRotate({ path: { id } });
  }

  /**
   * The tenant's default access key chain setting and the access key chain
   * used where no configuration names one.
   */
  async getDefaultAccess(): Promise<DefaultAccessKeyChainDto> {
    const response = await defaultAccessKeyChainControllerGet();
    return response.data as DefaultAccessKeyChainDto;
  }

  /**
   * Names the tenant's default access key chain, or with null lets the
   * backend pick one by rule again.
   */
  async setDefaultAccess(keyChainId: string | null): Promise<DefaultAccessKeyChainDto> {
    const response = await defaultAccessKeyChainControllerSet({
      body: { defaultAccessKeyChainId: keyChainId },
    });
    return response.data as DefaultAccessKeyChainDto;
  }
}
