import {
  KMS_CONFIG_KIND,
  kmsSecretRefCredentials,
  pathText,
} from '@eudiplo/config-format/secret-fields.js';
import type { KmsConfigDto } from '@eudiplo/sdk-core';

/** A credential of a KMS provider that names a secret of the tenant. */
export interface KmsNamedSecret {
  /**
   * Where the credential is in the provider, such as `auth.token` or
   * `authorizeAuthData[0].value`, written as the backend's messages write it.
   */
  path: string;
  /**
   * The field a secret's `uses` list for it, such as `KmsConfig:providers.*.auth.token`, for
   * the label the Secrets pages show.
   */
  field: string;
  /** The ID of the secret. */
  id: string;
}

/**
 * The credentials of the tenant's own provider `providerId` that name a secret
 * (`{ "secretRef": "<id>" }`), in the order the provider holds them. Global providers are not in
 * the tenant configuration and name none.
 */
export function kmsSecretRefs(
  config: KmsConfigDto | undefined,
  providerId: string
): KmsNamedSecret[] {
  const provider = config?.providers.find((candidate) => candidate.id === providerId);
  return kmsSecretRefCredentials(provider).map(({ path, secretRef }) => ({
    path: pathText(path),
    field: `${KMS_CONFIG_KIND}:providers.*.${path
      .map((part) => (typeof part === 'number' ? '*' : part))
      .join('.')}`,
    id: secretRef,
  }));
}
