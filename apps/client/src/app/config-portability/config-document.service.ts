import { exportedSecretPrefix } from '@eudiplo/config-format/tenant-placeholders.js';
import { Injectable, signal } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { configPortabilityControllerExportDocument } from '@eudiplo/sdk-core';
import { ApiService } from '../core';
import { downloadJsonFile } from '../common/download-json.util';
import { JwtService, TENANT_ADMIN_ROLES, type Role } from '../services/jwt.service';
import {
  apiErrorDetail,
  asSentence,
  getApiErrorMessage,
  hasHttpStatus,
} from '../utils/error-message';
import { openErrorSnackBar } from '../utils/error-snackbar';
import type { ConfigResourceKind } from './config-ownership.service';

/**
 * Roles that may download a resource of each kind as a configuration
 * document, mirroring `mayExportConfigDocument` in the backend. A key chain
 * document carries the private keys of keys held in the database, so it needs
 * `keys:export`. The caller's roles from `GET /api/auth/me` include the roles
 * its roles imply, so `tenant:admin` passes every check.
 */
const CONFIG_DOCUMENT_ROLES: Record<ConfigResourceKind, Role[]> = {
  Tenant: [...TENANT_ADMIN_ROLES, 'issuance:manage', 'presentation:manage'],
  Client: [...TENANT_ADMIN_ROLES, 'clients:manage'],
  KmsConfig: ['keys:export'],
  KeyChain: ['keys:export'],
  KeyChainDefaults: ['keys:manage'],
  IssuanceConfig: [...TENANT_ADMIN_ROLES, 'issuance:manage'],
  CredentialConfig: [...TENANT_ADMIN_ROLES, 'issuance:manage'],
  PresentationConfig: [...TENANT_ADMIN_ROLES, 'presentation:manage'],
  AttributeProvider: [...TENANT_ADMIN_ROLES, 'issuance:manage'],
  WebhookEndpoint: [...TENANT_ADMIN_ROLES, 'issuance:manage', 'presentation:manage'],
  TrustList: [...TENANT_ADMIN_ROLES, 'issuance:manage', 'presentation:manage'],
  FederationTrustAnchor: [...TENANT_ADMIN_ROLES, 'issuance:manage', 'presentation:manage'],
  IssuancePolicy: [...TENANT_ADMIN_ROLES, 'issuance:manage'],
  StatusList: [...TENANT_ADMIN_ROLES, 'issuance:manage'],
};

/** True for the backend role guard's `403`, whose reason names no roles. */
function isRoleRefusal(error: unknown): boolean {
  return hasHttpStatus(error, 403) && apiErrorDetail(error) === 'Forbidden resource';
}

/**
 * Downloads one resource as a configuration document (`$schema` and `spec`),
 * the file format of the config folder, so the file can be imported again.
 */
@Injectable({ providedIn: 'root' })
export class ConfigDocumentService {
  /** `<kind>/<id>` of each document whose download is running. */
  private readonly running = signal<ReadonlySet<string>>(new Set());

  constructor(
    private readonly api: ApiService,
    private readonly jwt: JwtService,
    private readonly snackBar: MatSnackBar
  ) {}

  canDownload(kind: ConfigResourceKind): boolean {
    return this.jwt.hasRole(CONFIG_DOCUMENT_ROLES[kind]);
  }

  /** True while the document of the resource is being downloaded, to disable its button. */
  isDownloading(kind: ConfigResourceKind, id: string): boolean {
    return this.running().has(`${kind}/${id}`);
  }

  /**
   * Downloads the document and says in a snackbar that it was saved or why it
   * was not. A second call for the same resource while the first runs does
   * nothing, so a double click saves one file and writes one audit entry.
   */
  async downloadWithFeedback(kind: ConfigResourceKind, id: string): Promise<void> {
    const key = `${kind}/${id}`;
    if (this.running().has(key)) return;
    this.running.update((running) => new Set(running).add(key));
    try {
      const placeholders = await this.download(kind, id);
      // Secrets are `${env:…}` references in the tenant's namespace.
      if (placeholders.length) {
        // The prefix the backend names the tenant's exported secrets with.
        const tenantId = this.jwt.getTenantId();
        const grants = tenantId
          ? `${exportedSecretPrefix(tenantId)}*`
          : 'the prefix of this tenant';
        const message = `Configuration downloaded. Its secrets are secret references to environment variables (${placeholders.join(', ')}). For a config folder, set them in the backend's environment and grant ${grants} to this tenant in the secret policy (tenants.<id>.env); templates.tenant is not needed. To import the file under Config Portability without a secret policy, replace them with the values.`;
        // Open until closed, whatever its length: this is the only place that names the variables.
        this.snackBar.open(message, 'Close', { duration: 0 });
      } else {
        this.snackBar.open('Configuration downloaded', 'Close', { duration: 3000 });
      }
    } catch (error) {
      const message = getApiErrorMessage(error, 'Failed to download configuration');
      // A stale token can still show the button. The role guard's refusal names
      // no roles, unlike the document check's own reason, so add them.
      openErrorSnackBar(
        this.snackBar,
        isRoleRefusal(error)
          ? `${asSentence(message)} It requires one of the roles ${CONFIG_DOCUMENT_ROLES[kind].join(', ')}.`
          : message
      );
    } finally {
      this.running.update((running) => {
        const next = new Set(running);
        next.delete(key);
        return next;
      });
    }
  }

  /**
   * Saves the document as `<id>.json`, the file name the config folder uses,
   * and returns the names of the `${…}` placeholders it has for secrets.
   */
  async download(kind: ConfigResourceKind, id: string): Promise<string[]> {
    const result = await configPortabilityControllerExportDocument<true>({
      client: this.api.client,
      path: { kind, id },
    });
    downloadJsonFile(result.data, `${id}.json`);
    // `$${` is the escaped form of stored text that contains `${`, no reference.
    return [
      ...new Set(
        Array.from(
          JSON.stringify(result.data).matchAll(/(?<!\$)\$\{env:([A-Z0-9_]+)\}/g),
          ([, name]) => name
        )
      ),
    ];
  }
}
