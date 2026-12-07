import { kmsHostBoundMessage, kmsHostBoundSetting } from '@eudiplo/config-format/kms-catalogue.js';
import kmsConfigSchemaObj from '../../../../../schemas/KmsConfigDto.schema.json';

/**
 * The KMS configuration schema as a tenant's own configuration may use it, for the editor of the
 * KMS Providers page. The backend refuses in a tenant configuration what uses its own host or
 * cloud account, which only the global kms.json may hold: a `pkcs11` provider, mTLS
 * authentication of an `http` provider, and an `aws-kms` provider without both `accessKeyId` and
 * `secretAccessKey`. `tenants` assigns providers of the global kms.json and is refused too. So the
 * editor neither suggests nor accepts them.
 *
 * With `keepHostBound`, for a stored configuration that still holds such a provider from before
 * 11.0, which the backend keeps unchanged: only `tenants` is left out, and `hostBoundRefusal`
 * names a new or changed one.
 */
function tenantKmsConfigSchemaOf(
  schema: unknown,
  { keepHostBound = false }: { keepHostBound?: boolean } = {}
): Record<string, unknown> {
  const tenant = structuredClone(schema) as any;
  const name = keepHostBound ? 'TenantKmsConfigKeeping' : 'TenantKmsConfig';
  tenant.$id = String(tenant.$id).replace('KmsConfigDto.schema.json', `${name}.schema.json`);
  tenant.title = name;
  const branches: any[] = tenant.properties?.providers?.items?.oneOf ?? [];
  tenant.properties.providers.items.oneOf = branches
    .filter((branch) => keepHostBound || branch.properties?.type?.const !== 'pkcs11')
    .map((branch) => {
      delete branch.properties.tenants;
      if (keepHostBound) return branch;
      const type = branch.properties.type?.const;
      if (type === 'aws-kms') {
        branch.required = [
          ...new Set([...(branch.required ?? []), 'accessKeyId', 'secretAccessKey']),
        ];
      }
      if (type === 'http' && Array.isArray(branch.properties.auth?.oneOf)) {
        branch.properties.auth.oneOf = branch.properties.auth.oneOf.filter(
          (auth: any) => auth.properties?.type?.const !== 'mtls'
        );
      }
      return branch;
    });
  return tenant;
}

export const tenantKmsConfigSchemaObj = tenantKmsConfigSchemaOf(kmsConfigSchemaObj);
export const tenantKmsConfigKeepingSchemaObj = tenantKmsConfigSchemaOf(kmsConfigSchemaObj, {
  keepHostBound: true,
});

/**
 * Why the editor cannot save `config` as a tenant configuration, in the backend's words (the same
 * rule as the backend and the CLI, from `@eudiplo/config-format`), or
 * undefined: a provider that uses the backend's host or cloud account and that `stored` does not
 * hold unchanged. Checked before the schema, whose errors for such a provider name every other
 * provider type instead of the reason.
 */
export function hostBoundRefusal(config: unknown, stored: unknown): string | undefined {
  const providers = (config as { providers?: unknown } | null | undefined)?.providers;
  if (!Array.isArray(providers)) return undefined;
  const storedProviders = (stored as { providers?: unknown[] } | null | undefined)?.providers ?? [];
  const reasons = providers.flatMap((provider: any, index) => {
    const setting = kmsHostBoundSetting(provider);
    if (!setting) return [];
    const kept = storedProviders.find((candidate: any) => candidate?.id === provider?.id);
    if (kept && JSON.stringify(kept) === JSON.stringify(provider)) return [];
    return [kmsHostBoundMessage(index, provider?.id, setting)];
  });
  return reasons.length > 0 ? reasons.join('; ') : undefined;
}

/**
 * IDs of the providers of a stored tenant configuration that use the backend's host or cloud
 * account, as the backend tells them apart: stored before 11.0 or imported from a 10.x kms.json,
 * kept but not usable until the operator moves them into the global kms.json.
 */
export function hostBoundProviderIds(config: unknown): string[] {
  const providers = (config as { providers?: unknown } | null | undefined)?.providers;
  if (!Array.isArray(providers)) return [];
  return providers
    .filter((provider) => kmsHostBoundSetting(provider))
    .map((provider: any) => String(provider.id));
}
