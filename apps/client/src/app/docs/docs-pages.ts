/**
 * The documentation pages the Web Client links to, as paths below DOCS_BASE_URL, optionally
 * with a heading anchor. A route names its page with `data: { docs: DOCS_PAGES.… }`; child routes
 * inherit it and may name another. scripts/check-docs-links.mts checks that every path and anchor
 * exists in apps/docs, so keep this file free of imports: the check loads it with plain Node.
 */
export const DOCS_BASE_URL = 'https://docs.eudiplo.dev/';

export const DOCS_PAGES = {
  overview: 'concepts',
  connection: 'operate/tenants-and-access#api-authentication',
  configurationAsCode: 'operate/configuration-as-code',
  tenants: 'operate/tenants-and-access#tenants',
  apiClients: 'operate/tenants-and-access#api-clients-with-least-privilege',
  users: 'operate/keycloak#4-give-people-access',
  secrets: 'operate/secrets',
  activityLogs: 'operate/logging#reading-and-exporting-the-audit-log',
  issuanceOffers: 'issuance/credential-offers',
  presentationRequests: 'presentation/requests',
  deferredIssuance: 'issuance/deferred-issuance',
  issuanceConfiguration: 'issuance/issuance-configuration',
  credentialConfiguration: 'issuance/credential-configuration',
  issuancePolicies: 'issuance/issuance-policies',
  attributeProviders: 'issuance/attribute-provider',
  webhooks: 'reference/webhooks',
  keys: 'trust/keys-and-certificates',
  kms: 'operate/kms',
  statusLists: 'issuance/revocation#manage-status-lists',
  statusListPublication: 'issuance/revocation#publish-status-lists-outside-eudiplo',
  sessions: 'concepts/sessions',
  sessionLogs: 'operate/logging#session-logs',
  sessionSettings: 'operate/data-retention#change-the-settings',
  verificationConfigs: 'presentation/configure-verification',
  oidcClients: 'presentation/openid-connect',
  trustLists: 'trust/trust-lists',
  federation: 'trust/federation',
} as const;

/** The route data key that names a page's documentation. */
export const DOCS_ROUTE_DATA_KEY = 'docs';

/** The full address of a documentation page. */
export function docsUrl(page: string): string {
  return DOCS_BASE_URL + page;
}
