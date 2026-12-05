import { Injectable } from '@angular/core';
import {
  type CreateSecretDto,
  type SecretResponseDto,
  type UpdateSecretDto,
  tenantSecretControllerCreate,
  tenantSecretControllerDelete,
  tenantSecretControllerGetAll,
  tenantSecretControllerGetById,
  tenantSecretControllerReplace,
} from '@eudiplo/sdk-core';
import type { Role } from '../services/role-grants';

/** Every secrets endpoint needs secrets:manage, which tenant:admin includes. */
export const SECRET_ROLES: Role[] = ['secrets:manage'];

/** The tenant's secrets. The API never returns a value. */
@Injectable({
  providedIn: 'root',
})
export class SecretService {
  async getAll(): Promise<SecretResponseDto[]> {
    const response = await tenantSecretControllerGetAll();
    return response.data ?? [];
  }

  async getById(id: string): Promise<SecretResponseDto> {
    const response = await tenantSecretControllerGetById({ path: { id } });
    return response.data;
  }

  async create(body: CreateSecretDto): Promise<SecretResponseDto> {
    const response = await tenantSecretControllerCreate({ body });
    return response.data;
  }

  /** Replaces the whole secret; a stored source without a value keeps the stored value. */
  async replace(id: string, body: UpdateSecretDto): Promise<SecretResponseDto> {
    const response = await tenantSecretControllerReplace({ path: { id }, body });
    return response.data;
  }

  async delete(id: string): Promise<void> {
    await tenantSecretControllerDelete({ path: { id } });
  }
}
