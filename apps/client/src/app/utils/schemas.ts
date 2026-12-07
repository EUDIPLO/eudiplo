import embeddedDisclosurePolicySchemaObj from '../../../../../schemas/EmbeddedDisclosurePolicy.schema.json';
import vctSchemaObj from '../../../../../schemas/VCT.schema.json';
import webhookEndpointSchemaObj from '../../../../../schemas/CreateWebhookEndpointDto.schema.json';
import attributeProviderSchemaObj from '../../../../../schemas/CreateAttributeProviderDto.schema.json';
import credentialConfigSchemaObj from '../../../../../schemas/CredentialConfigCreate.schema.json';
import issuanceConfigSchemaObj from '../../../../../schemas/IssuanceConfig.schema.json';
import DCQLObj from '../../../../../schemas/DCQL.schema.json';
import presnetationConfigCreateSchemaObj from '../../../../../schemas/PresentationConfigCreateDto.schema.json';
import transactionDataSchemaObj from '../../../../../schemas/TransactionData.schema.json';
import {
  tenantKmsConfigKeepingSchemaObj,
  tenantKmsConfigSchemaObj,
} from '../key-management/tenant-kms-config.schema';
import { federationTrustAnchorJwksSchemaObj } from '../federation-trust-anchor/federation-trust-anchor-jwks.schema';

// Create an array schema for TransactionData (URI-based matching allows arrays as root)
const transactionDataArraySchemaObj = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://raw.githubusercontent.com/EUDIPLO/eudiplo/refs/heads/main/schemas/TransactionDataArray.schema.json',
  title: 'TransactionDataArray',
  type: 'array',
  items: transactionDataSchemaObj,
};

export class SchemaValidation {
  constructor(private schema: any) {}

  getSchema() {
    return this.schema;
  }

  getSchemaUrl() {
    return this.schema['$id'];
  }

  /**
   * Get the fileMatch URI pattern for Monaco editor model.
   * This allows Monaco to auto-apply the schema without needing $schema in the content.
   * Uses format: a://b/{SchemaName}-{instanceId}-{version}.schema.json to match schemas.json fileMatch patterns.
   * The instanceId and version ensure each editor instance gets a unique model URI,
   * preventing Monaco from reusing cached models with stale values.
   */
  getFileMatchUri(instanceId?: number, version?: number): string {
    const schemaId = this.schema['$id'] || '';
    const fileName = schemaId.split('/').pop() || 'unknown.schema.json';
    // Include instanceId and version in the URI to ensure unique models
    const baseName = fileName.replace('.schema.json', '');
    const suffix = instanceId != null && version != null ? `-${instanceId}-${version}` : '';
    return `a://b/${baseName}${suffix}.schema.json`;
  }
}

export const vctSchema = new SchemaValidation(vctSchemaObj);
export const embeddedDisclosurePolicySchema = new SchemaValidation(
  embeddedDisclosurePolicySchemaObj
);
/** A webhook endpoint as created through the API, for its JSON View. */
export const webhookEndpointSchema = new SchemaValidation(webhookEndpointSchemaObj);
/** An attribute provider as created through the API, for its JSON View. */
export const attributeProviderSchema = new SchemaValidation(attributeProviderSchemaObj);
export const credentialConfigSchema = new SchemaValidation(credentialConfigSchemaObj);
export const issuanceConfigSchema = new SchemaValidation(issuanceConfigSchemaObj);

/**
 * The `constraints` of one claim field, cut out of the credential configuration schema so the
 * form accepts the keys the published schema accepts. The shared `$defs` resolve its references.
 */
const credentialConfigDefs: Record<string, any> = (credentialConfigSchemaObj as any).$defs ?? {};
const claimFieldSchema = Object.values(credentialConfigDefs).find(
  (definition) => definition?.properties?.constraints
);
if (!claimFieldSchema) {
  throw new Error('CredentialConfigCreate.schema.json has no claim field with constraints');
}
export const claimConstraintsSchema = new SchemaValidation({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://raw.githubusercontent.com/EUDIPLO/eudiplo/refs/heads/main/schemas/ClaimConstraints.schema.json',
  ...claimFieldSchema.properties.constraints,
  $defs: credentialConfigDefs,
});

export const presentationConfigSchema = new SchemaValidation(presnetationConfigCreateSchemaObj);

export const DCQLSchema = new SchemaValidation(DCQLObj);

export const transactionDataArraySchema = new SchemaValidation(transactionDataArraySchemaObj);

/**
 * A tenant's own KMS configuration that still holds a provider only the global kms.json may hold,
 * from before 11.0, which the backend keeps unchanged.
 */
export const tenantKmsConfigKeepingSchema = new SchemaValidation(tenantKmsConfigKeepingSchemaObj);
/** A tenant's own KMS configuration, without what only the global kms.json may hold. */
export const tenantKmsConfigSchema = new SchemaValidation(tenantKmsConfigSchemaObj);

export const federationTrustAnchorJwksSchema = new SchemaValidation(
  federationTrustAnchorJwksSchemaObj
);
