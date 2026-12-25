import { CommonModule } from '@angular/common';
import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule } from '@angular/router';
import { KmsConfigDto, KmsProviderInfoDto } from '@eudiplo/sdk-core';
import {
  JsonViewDialogComponent,
  type JsonViewDialogData,
} from '../../issuance/credential-config/credential-config-create/json-view-dialog/json-view-dialog.component';
import { tenantKmsConfigKeepingSchema, tenantKmsConfigSchema } from '../../utils/schemas';
import { hostBoundProviderIds, hostBoundRefusal } from '../tenant-kms-config.schema';
import {
  KMS_ADMIN_FORBIDDEN_MESSAGE,
  KMS_ADMIN_ROLE,
  KEY_ADMIN_ROLE,
  KEY_CREATE_LOCKED_MESSAGE,
  KeyChainService,
  isForbidden,
} from '../key-chain.service';
import { JwtService } from '../../services/jwt.service';
import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../config-portability/config-ownership-notice.component';
import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { loadSource, reportSourceFailures, type SourceLoadState } from '../../common/load-source';
import { apiErrorDetail, getApiErrorMessage, hasHttpStatus } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { SECRET_ROLES } from '../../secrets/secret.service';
import { secretFieldLabel } from '../../secrets/secret-form';
import { kmsSecretRefs, type KmsNamedSecret } from '../kms-named-secrets';
import { DocsLinkComponent } from '../../docs/docs-link.component';

interface ProviderHealthItem {
  providerId: string;
  type: string;
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

interface ProviderRow {
  name: string;
  type: string;
  isDefault: boolean;
  canCreate: boolean;
  canImport: boolean;
  canDelete: boolean;
  supportedAlgs: string[];
  /** Algorithm of new key chains that name none. */
  defaultAlg: string;
  healthOk?: boolean;
  latencyMs?: number;
  healthError?: string;
}

@Component({
  selector: 'app-key-management-providers',
  standalone: true,
  imports: [
    CommonModule,
    MatButtonModule,
    MatCardModule,
    MatDialogModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatTooltipModule,
    RouterModule,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    DocsLinkComponent,
  ],
  templateUrl: './key-management-providers.component.html',
  styleUrl: './key-management-providers.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class KeyManagementProvidersComponent implements OnInit {
  /** Only keys:manage creates key chains, so only it gets Create key. */
  get canCreateKeyChains(): boolean {
    return this.jwtService.hasRole(KEY_ADMIN_ROLE);
  }

  readonly keyCreateLockedMessage = KEY_CREATE_LOCKED_MESSAGE;

  isLoading = false;
  isSavingConfig = false;
  defaultProvider = 'db';
  rows: ProviderRow[] = [];
  tenantConfig: KmsConfigDto = { providers: [] };
  hasTenantConfig = false;
  /**
   * IDs of the tenant's stored providers that use the backend's host or cloud account (stored
   * before 11.0): the backend keeps them but they cannot be used until the operator moves them
   * into the global configuration.
   */
  get hostBoundProviders(): string[] {
    return hostBoundProviderIds(this.tenantConfig);
  }
  /**
   * Whether `tenantConfig` holds the stored tenant configuration of the last load. Until then it
   * is an empty placeholder, or what an earlier load showed, and applying it in the editor would
   * replace the stored providers.
   */
  get tenantConfigLoaded(): boolean {
    return this.sources.tenantConfig === 'loaded';
  }
  /**
   * Why the backend does not load the tenant's providers, for example because a variable they
   * name is unset, or '' when they load or there are none. While it is set, the tenant's key
   * operations and the provider list fail, the stored configuration cannot be shown, and the
   * editor (which starts empty and replaces it) and Reset are the way to correct or remove it.
   * It and the other refusal fields keep the answer of the last load while the page reloads, so
   * the notice does not disappear and come back on every refresh.
   */
  tenantConfigRefusal = '';
  /**
   * Whether a configuration bundle manages the refused configuration (`KmsConfig/kms` is
   * file-managed): the editor and Reset are locked, so it is corrected in its file or after a
   * detach.
   */
  tenantConfigFileManaged = false;
  /** Where the file-managed configuration comes from, as the ownership notice names it. */
  tenantConfigSource = '';
  /** Why the provider list did not load, or '' when it did. Shown in the empty state. */
  providerLoadError = '';
  /**
   * Whether the backend answered the provider list with 400, as for a refused tenant
   * configuration: only then can someone with `kms:manage` help on this page.
   */
  providerLoadRefused = false;
  /**
   * Load state of the two requests of the page, which `loadSource` keeps; `tenantConfigLoaded`
   * is read from it.
   */
  private readonly sources: Record<'providers' | 'tenantConfig', SourceLoadState> = {
    providers: 'loading',
    tenantConfig: 'loading',
  };

  constructor(
    private readonly keyChainService: KeyChainService,
    private readonly snackBar: MatSnackBar,
    private readonly dialog: MatDialog,
    private readonly jwtService: JwtService,
    private readonly ownershipService: ConfigOwnershipService
  ) {}

  /**
   * The tenant KMS configuration contains provider credentials and needs
   * `kms:manage`.
   */
  get canManageTenantConfig(): boolean {
    return this.jwtService.hasRole(KMS_ADMIN_ROLE);
  }

  /** The name the Secrets pages show for a credential's field. */
  readonly fieldLabel = secretFieldLabel;

  /** Whether the caller may open the page of a secret a credential names. */
  get canOpenSecrets(): boolean {
    return this.jwtService.hasRole(SECRET_ROLES);
  }

  /**
   * The credentials of a tenant provider that name a secret of the tenant. Only the tenant
   * configuration, which needs `kms:manage`, shows them; global providers name none.
   */
  namedSecrets(row: ProviderRow): KmsNamedSecret[] {
    return this.tenantConfigLoaded ? kmsSecretRefs(this.tenantConfig, row.name) : [];
  }

  /** Detach and reattach happen under Config Portability, which needs `tenant:admin`. */
  get canUseConfigPortability(): boolean {
    return this.jwtService.canUseConfigPortability();
  }

  ngOnInit(): void {
    void this.loadProviders();
  }

  async refresh(): Promise<void> {
    await this.loadProviders();
  }

  /**
   * Why the tenant configuration editor cannot be opened right now, or '' when it can. The
   * button stays focusable with `disabledInteractive` and shows this as its tooltip. Unlike
   * `jsonViewUnavailableReason` in `common/json-view`, a running save comes first, since a save
   * reloads the providers. The tenant configuration loads independently of the provider list,
   * which fails while the stored configuration is refused.
   */
  get tenantConfigUnavailableReason(): string {
    if (this.isSavingConfig) return 'Wait until the tenant KMS configuration has been saved';
    if (this.isLoading) return 'Wait until the tenant KMS configuration has loaded';
    if (!this.tenantConfigLoaded) {
      return 'The tenant KMS configuration could not be loaded. Refresh the providers to try again';
    }
    return '';
  }

  /**
   * Loads the provider list and, for a caller who may manage it, the stored tenant configuration
   * side by side: a stored configuration the backend refuses makes the provider list fail, and the
   * editor must still open to correct it. One snackbar names every request that failed, except
   * a provider list that fails while the card already shows why the stored configuration is
   * refused.
   */
  private async loadProviders(): Promise<void> {
    this.isLoading = true;
    try {
      const [providers, tenantConfig] = await Promise.all([
        loadSource(this.sources, 'providers', 'KMS providers', () => this.loadProviderRows()),
        this.canManageTenantConfig
          ? loadSource(this.sources, 'tenantConfig', 'the tenant KMS configuration', () =>
              this.loadTenantConfigEditor()
            )
          : undefined,
      ]);
      this.providerLoadError = providers
        ? getApiErrorMessage(providers.error, 'Failed to load KMS providers')
        : '';
      this.providerLoadRefused = !!providers && hasHttpStatus(providers.error, 400);
      // Without an answer, whether the tenant's providers load is unknown.
      if (tenantConfig) this.setRefusal('', undefined);
      reportSourceFailures(this.snackBar, [
        this.tenantConfigRefusal ? undefined : providers,
        tenantConfig,
      ]);
    } finally {
      this.isLoading = false;
    }
  }

  private async loadProviderRows(): Promise<void> {
    try {
      const [providersRes, healthRes] = await Promise.all([
        this.keyChainService.getProviders(),
        this.keyChainService.getProvidersHealth(),
      ]);

      this.defaultProvider = providersRes.default;
      const healthByProvider = new Map<string, ProviderHealthItem>();
      for (const h of healthRes) {
        healthByProvider.set(h.providerId, h);
      }

      this.rows = providersRes.providers.map((provider) =>
        this.toRow(provider, healthByProvider.get(provider.name))
      );
    } catch (error) {
      // Providers of an earlier load may no longer be the tenant's.
      this.rows = [];
      throw error;
    }
  }

  async openTenantConfigEditor(): Promise<void> {
    // `disabledInteractive` keeps the button clickable while it cannot be used.
    if (this.tenantConfigUnavailableReason) return;
    // The dialog saves before it closes, so a rejected configuration stays in the editor.
    const stored = this.tenantConfig;
    this.dialog.open(JsonViewDialogComponent, {
      data: {
        title: this.tenantConfigRefusal
          ? 'Tenant KMS Configuration JSON (the stored configuration cannot be shown; saving replaces it)'
          : 'Tenant KMS Configuration JSON',
        jsonData: this.tenantConfig,
        readonly: false,
        // A stored provider from before 11.0 may be sent back unchanged; the backend refuses a
        // new or changed one with the reason, which the editor shows.
        schema:
          this.hostBoundProviders.length > 0 ? tenantKmsConfigKeepingSchema : tenantKmsConfigSchema,
        check: (json: unknown) => hostBoundRefusal(json, stored),
        save: (json: unknown) => this.saveTenantConfig(json as KmsConfigDto),
      } satisfies JsonViewDialogData,
      disableClose: true,
      minWidth: '60vw',
      maxWidth: '95vw',
      maxHeight: '95vh',
    });
  }

  /**
   * Saves the tenant configuration and resolves to whether it was saved. A configuration the
   * backend refuses (400), for example a provider only the global kms.json may hold, resolves to
   * the backend's reason, which the editor shows under the JSON; on other failures a snackbar
   * says why. The providers reload afterwards without being awaited, so the editor closes once
   * the configuration is stored.
   */
  async saveTenantConfig(config: KmsConfigDto): Promise<boolean | string> {
    // The editor could not show the stored providers, so a save replaces providers the user
    // never saw.
    if (
      this.tenantConfigRefusal &&
      !confirm(
        'Replace the stored tenant KMS providers, which cannot be shown, with this configuration?' +
          ' Every stored provider and credential that it does not hold is removed. This cannot' +
          ' be undone.'
      )
    ) {
      return false;
    }
    this.isSavingConfig = true;
    try {
      const result = await this.keyChainService.updateTenantKmsConfig(config);
      this.hasTenantConfig = !!result.tenantConfig;
      this.tenantConfig = this.editableConfig(result.tenantConfig);
      // The refusal is kept while the page reloads, but the backend stores only a configuration
      // it can load.
      this.setRefusal('', undefined);
      this.snackBar.open('Tenant KMS configuration saved', 'Dismiss', { duration: 3000 });
      // Sets isLoading before it returns, so the editor stays locked until the reload is done.
      void this.loadProviders();
      return true;
    } catch (error) {
      console.error('Failed to save tenant KMS config:', error);
      if (hasHttpStatus(error, 400)) {
        // The backend's message names the provider and the setting; its issues repeat it.
        return (
          apiErrorDetail(error) ??
          getApiErrorMessage(error, 'The backend refused the tenant KMS configuration')
        );
      }
      openErrorSnackBar(
        this.snackBar,
        isForbidden(error)
          ? KMS_ADMIN_FORBIDDEN_MESSAGE
          : getApiErrorMessage(error, 'Failed to save tenant KMS configuration'),
        'Dismiss'
      );
      return false;
    } finally {
      this.isSavingConfig = false;
    }
  }

  /** Deletes the tenant configuration after asking, so the global configuration applies again. */
  async resetTenantConfig(): Promise<void> {
    if (this.tenantConfigUnavailableReason || !this.hasTenantConfig) return;
    if (
      !confirm(
        'Delete the tenant KMS configuration and use the global configuration?' +
          " The tenant's providers and their stored credentials are removed. Key chains on a" +
          ' provider that only the tenant configuration defines cannot be used until that' +
          ' provider is configured again. This cannot be undone.'
      )
    ) {
      return;
    }
    this.isSavingConfig = true;
    try {
      await this.keyChainService.deleteTenantKmsConfig();
      // The refused configuration is gone; the reload need not show it meanwhile.
      this.setRefusal('', undefined);
      this.snackBar.open('Tenant KMS configuration reset to global defaults', 'Dismiss', {
        duration: 3000,
      });
      await this.loadProviders();
    } catch (error) {
      console.error('Failed to reset tenant KMS config:', error);
      openErrorSnackBar(
        this.snackBar,
        isForbidden(error)
          ? KMS_ADMIN_FORBIDDEN_MESSAGE
          : getApiErrorMessage(error, 'Failed to reset tenant KMS configuration'),
        'Dismiss'
      );
    } finally {
      this.isSavingConfig = false;
    }
  }

  /**
   * The tenant's stored configuration for the editor. While its providers do not load, the
   * backend answers 400 with the reason and shows nothing of it; the editor then starts empty and
   * saving replaces it.
   */
  private async loadTenantConfigEditor(): Promise<void> {
    let tenantConfig: unknown;
    let refusal = '';
    try {
      tenantConfig = (await this.keyChainService.getTenantKmsConfig()).tenantConfig;
    } catch (error) {
      if (!hasHttpStatus(error, 400)) throw error;
      // The notice says that it does not load; the reason is the backend's.
      refusal = apiErrorDetail(error) ?? getApiErrorMessage(error, 'No reason was given');
    }
    // A lookup that fails leaves the actions to the backend, as appConfigManaged does.
    const ownership = refusal
      ? await this.ownershipService.get('KmsConfig', 'kms').catch(() => undefined)
      : undefined;
    // Together, so the notice never shows one wording before the other.
    this.hasTenantConfig = !!refusal || !!tenantConfig;
    this.tenantConfig = this.editableConfig(tenantConfig);
    this.setRefusal(refusal, ownership);
  }

  private setRefusal(
    refusal: string,
    ownership: { ownership?: string; source?: string } | undefined
  ): void {
    this.tenantConfigRefusal = refusal;
    this.tenantConfigFileManaged = !!refusal && ownership?.ownership === 'file-managed';
    this.tenantConfigSource = (refusal && ownership?.source) || '';
  }

  /**
   * The editor holds only the tenant's own providers. Credentials arrive as
   * `<redacted>`; sent back unchanged, the backend keeps the stored value. A
   * credential that names a secret arrives as written (`{ "secretRef": … }`).
   * Global providers are not copied in: their credentials are not stored for
   * the tenant, so saving them would be rejected.
   */
  private editableConfig(tenantConfig: unknown): KmsConfigDto {
    return (tenantConfig as KmsConfigDto | null | undefined) ?? { providers: [] };
  }

  /** What a provider can do with keys, in the order the card lists it. */
  capabilities(row: ProviderRow): { label: string; enabled: boolean }[] {
    return [
      { label: 'Create keys', enabled: row.canCreate },
      { label: 'Import keys', enabled: row.canImport },
      { label: 'Delete keys', enabled: row.canDelete },
    ];
  }

  private toRow(provider: KmsProviderInfoDto, health?: ProviderHealthItem): ProviderRow {
    return {
      name: provider.name,
      type: provider.type,
      isDefault: provider.name === this.defaultProvider,
      canCreate: provider.capabilities.canCreate,
      canImport: provider.capabilities.canImport,
      canDelete: provider.capabilities.canDelete,
      supportedAlgs: provider.capabilities.supportedAlgs,
      defaultAlg: provider.capabilities.defaultAlg,
      healthOk: health?.ok,
      latencyMs: health?.latencyMs,
      healthError: health?.error,
    };
  }
}
