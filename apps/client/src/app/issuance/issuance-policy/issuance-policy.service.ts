import { Injectable } from '@angular/core';
import {
  type CreateIssuancePolicyDto,
  type IssuancePolicyResponseDto,
  type IssuancePolicyVersionResponseDto,
  type UpdateIssuancePolicyDto,
  issuancePolicyControllerCreate,
  issuancePolicyControllerDelete,
  issuancePolicyControllerGetAll,
  issuancePolicyControllerGetById,
  issuancePolicyControllerGetVersion,
  issuancePolicyControllerGetVersions,
  issuancePolicyControllerUpdate,
} from '@eudiplo/sdk-core';

export type IssuancePolicy = IssuancePolicyResponseDto;
export type IssuancePolicyVersion = IssuancePolicyVersionResponseDto;

/**
 * The tenant's issuance policies. A credential configuration names one by ID;
 * the backend increases its version on every change of the OID or the rules.
 */
@Injectable({ providedIn: 'root' })
export class IssuancePolicyService {
  async getAll(): Promise<IssuancePolicy[]> {
    const response = await issuancePolicyControllerGetAll();
    return response.data ?? [];
  }

  async getById(id: string): Promise<IssuancePolicy> {
    const response = await issuancePolicyControllerGetById({ path: { id } });
    return response.data;
  }

  /** Every stored version of the policy, newest first. */
  async getVersions(id: string): Promise<IssuancePolicyVersion[]> {
    const response = await issuancePolicyControllerGetVersions({ path: { id } });
    return [...(response.data ?? [])].sort((a, b) => b.version - a.version);
  }

  async getVersion(id: string, version: number): Promise<IssuancePolicyVersion> {
    const response = await issuancePolicyControllerGetVersion({ path: { id, version } });
    return response.data;
  }

  async create(body: CreateIssuancePolicyDto): Promise<IssuancePolicy> {
    const response = await issuancePolicyControllerCreate({ body });
    return response.data;
  }

  async update(id: string, body: UpdateIssuancePolicyDto): Promise<IssuancePolicy> {
    const response = await issuancePolicyControllerUpdate({ path: { id }, body });
    return response.data;
  }

  async delete(id: string): Promise<void> {
    await issuancePolicyControllerDelete({ path: { id } });
  }
}
