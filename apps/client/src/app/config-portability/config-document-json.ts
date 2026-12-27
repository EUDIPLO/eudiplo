import {
  CONFIG_FORMATS,
  resolveConfigIdentity,
  type ConfigResourceKind,
} from '@eudiplo/config-format/config-format.js';
import { readConfigFileValues } from '@eudiplo/config-format/config-values.js';
import { isConfigDocument } from './config-document-bundle';

/** What JSON View edits, so that it can take a configuration document of it. */
export interface JsonViewResource {
  kind: ConfigResourceKind;
  /** The ID the edited resource keeps, whatever ID the document has; unset while creating one. */
  id?: string;
}

/** A configuration document read for JSON View: its settings, or why they cannot be used. */
export type ConfigDocumentReading =
  | {
      spec: Record<string, unknown>;
      /** What happened to the document. */
      notes: string[];
      /** The placeholders in `spec`, as written, which only the config folder fills in. */
      placeholders: string[];
      problem?: undefined;
    }
  | { problem: string };

/** Each kind as the Web Client names it, for example in "This file configures …". */
const KIND_NAMES: Record<ConfigResourceKind, string> = {
  Tenant: 'a tenant',
  Client: 'an API client',
  KmsConfig: 'the KMS providers',
  KeyChain: 'a key chain',
  KeyChainDefaults: 'the default key chains',
  IssuanceConfig: 'the issuer settings',
  CredentialConfig: 'a credential config',
  PresentationConfig: 'a verification config',
  AttributeProvider: 'an attribute provider',
  WebhookEndpoint: 'a webhook endpoint',
  TrustList: 'a trust list',
  FederationTrustAnchor: 'a federation trust anchor',
  IssuancePolicy: 'an issuance policy',
  StatusList: 'a status list',
  Secret: 'a secret',
};

/**
 * How the caller gets a file imported. Config Portability is only for tenant administrators
 * (`JwtService.canUseConfigPortability`), while more roles may edit in JSON View.
 */
export const importAdvice = (file: string, canImport: boolean): string =>
  canImport
    ? `import ${file} under Settings > Config Portability`
    : `ask a tenant administrator to import ${file} under Settings > Config Portability`;

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Reads a configuration document (`$schema` and `spec`), the file "Download configuration" saves,
 * as the JSON that JSON View edits: its `spec`, with the escaped form `$${` as the text it stands
 * for. Undefined when `json` is no such document. A document of another kind or format version is
 * refused: only an import upgrades an older one.
 */
export function readConfigDocument(
  json: unknown,
  resource: JsonViewResource,
  canImport = true
): ConfigDocumentReading | undefined {
  if (!isConfigDocument(json)) return undefined;
  let identity: ReturnType<typeof resolveConfigIdentity>;
  try {
    identity = resolveConfigIdentity(json);
  } catch (error) {
    // An unknown schema, or a version of a newer release.
    const reason = error instanceof Error ? error.message : String(error);
    return {
      problem: reason.includes('is newer than')
        ? `This file comes from a newer EUDIPLO release: ${reason}. Update this instance first.`
        : `This file cannot be used here: ${reason}.`,
    };
  }
  const { kind, version } = identity;
  if (kind !== resource.kind) {
    return {
      problem: `This file configures ${KIND_NAMES[kind]}, but this page edits ${KIND_NAMES[resource.kind]}.`,
    };
  }
  const current = CONFIG_FORMATS[kind].version;
  if (version < current) {
    return {
      problem: `This file has the older format version ${version}; JSON View takes version ${current}. ${capitalized(importAdvice('the file', canImport))}, which upgrades it, or upgrade it with "eudiplo config upgrade".`,
    };
  }

  const { value: spec, placeholders } = readConfigFileValues(json.spec);
  const notes = ['Configuration file recognized: the editor shows its settings (spec).'];
  if (resource.id !== undefined && spec['id'] !== resource.id) {
    if (typeof spec['id'] === 'string') {
      notes.push(`Its ID ${spec['id']} is not used: the ID stays ${resource.id}.`);
    }
    spec['id'] = resource.id;
  }
  return {
    spec,
    notes,
    placeholders: [...new Set(placeholders.map(({ placeholder }) => placeholder))],
  };
}

/**
 * The images the display entries of a credential config or the issuer settings name by file name
 * instead of a URL, as an export writes stored ones. The backend looks them up in the tenant.
 */
export function imageFileNames(settings: Record<string, any>): string[] {
  const entries = [settings['display'], settings['config']?.display].flatMap((display) =>
    Array.isArray(display) ? display : []
  );
  const uris = entries
    .flatMap((entry) => [entry?.logo?.uri, entry?.background_image?.uri])
    .filter((uri) => typeof uri === 'string' && uri && !uri.startsWith('http'))
    // The backend finds no such file either; the data itself is too long to name.
    .map((uri) => (uri.startsWith('data:') ? 'an embedded data: image' : uri));
  return [...new Set<string>(uris)];
}
