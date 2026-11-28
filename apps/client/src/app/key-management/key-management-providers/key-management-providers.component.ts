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
import { kmsConfigSchema } from '../../utils/schemas';
import {
  KEY_ADMIN_FORBIDDEN_MESSAGE,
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
import { getApiErrorMessage, hasHttpStatus } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';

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
   * Whether `tenantConfig` holds the stored tenant configuration of the last load. Until then it
   * is an empty placeholder, or what an earlier load showed, and applying it in the editor would
   * replace the stored providers.
   */
  get tenantConfigLoaded(): boolean {
    return this.sources.tenantConfig === 'loaded';
  }
  /**
   * Why the backend does not load the stored tenant configuration, or '' when it loads or there
   * is none. While it is set, the tenant's key operations and the provider list fail, and the
   * editor and Reset are the way to correct or remove the stored file. It and the other refusal
   * fields keep the answer of the last load while the page reloads, so the notice does not
   * disappear and come back on every refresh.
   */
  tenantConfigRefusal = '';
  /**
   * Whether the refused stored file has no content to show: it is not JSON or no valid KMS
   * configuration. The editor then starts with an empty provider list.
   */
  tenantConfigUnreadable = false;
  /**
   * Whether a configuration bundle manages the refused stored file (`KmsConfig/kms` is
   * file-managed): the editor and Reset are locked, so it is corrected in its file or after a
   * detach, and the stored file can only be viewed here.
   */
  tenantConfigFileManaged = false;
  /** Where the file-managed configuration comes from, as the ownership notice names it. */
  tenantConfigSource = '';
  /** Why the provider list did not load, or '' when it did. Shown in the empty state. */
  providerLoadError = '';
  /**
   * Whether the backend answered the provider list with 400, as for a refused tenant
   * configuration: only then can someone with `keys:export` help on this page.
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
   * `keys:export`.
   */
  get canManageTenantConfig(): boolean {
    return this.jwtService.hasRole('keys:export');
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
      // Without an answer, whether the stored configuration is refused is unknown.
      if (tenantConfig) this.setRefusal('', false, undefined);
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
    this.dialog.open(JsonViewDialogComponent, {
      data: {
        title: this.tenantConfigUnreadable
          ? 'Tenant KMS Configuration JSON (the stored file cannot be shown; saving replaces it)'
          : 'Tenant KMS Configuration JSON',
        jsonData: this.tenantConfig,
        readonly: false,
        schema: kmsConfigSchema,
        save: (json: unknown) => this.saveTenantConfig(json as KmsConfigDto),
      } satisfies JsonViewDialogData,
      disableClose: true,
      minWidth: '60vw',
      maxWidth: '95vw',
      maxHeight: '95vh',
    });
  }

  /**
   * Shows the refused stored file of a file-managed configuration read-only: its editor and Reset
   * are locked, and the file is corrected where the bundle comes from.
   */
  viewStoredTenantConfig(): void {
    this.dialog.open(JsonViewDialogComponent, {
      data: {
        title: 'Stored Tenant KMS Configuration JSON',
        jsonData: this.tenantConfig,
        readonly: true,
        schema: kmsConfigSchema,
      } satisfies JsonViewDialogData,
      minWidth: '60vw',
      maxWidth: '95vw',
      maxHeight: '95vh',
    });
  }

  /**
   * Saves the tenant configuration and resolves to whether it was saved; on failure it says why.
   * The providers reload afterwards without being awaited, so the editor closes once the
   * configuration is stored.
   */
  async saveTenantConfig(config: KmsConfigDto): Promise<boolean> {
    this.isSavingConfig = true;
    try {
      const result = await this.keyChainService.updateTenantKmsConfig(config);
      this.hasTenantConfig = !!result.tenantConfig;
      this.tenantConfig = this.editableConfig(result.tenantConfig);
      // The refusal is kept while the page reloads, but the backend stores only a configuration
      // it can load.
      this.setRefusal('', false, undefined);
      this.snackBar.open('Tenant KMS configuration saved', 'Dismiss', { duration: 3000 });
      // Sets isLoading before it returns, so the editor stays locked until the reload is done.
      void this.loadProviders();
      return true;
    } catch (error) {
      console.error('Failed to save tenant KMS config:', error);
      openErrorSnackBar(
        this.snackBar,
        isForbidden(error)
          ? KEY_ADMIN_FORBIDDEN_MESSAGE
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
      // The refused file is gone; the reload need not show it meanwhile.
      this.setRefusal('', false, undefined);
      this.snackBar.open('Tenant KMS configuration reset to global defaults', 'Dismiss', {
        duration: 3000,
      });
      await this.loadProviders();
    } catch (error) {
      console.error('Failed to reset tenant KMS config:', error);
      openErrorSnackBar(
        this.snackBar,
        isForbidden(error)
          ? KEY_ADMIN_FORBIDDEN_MESSAGE
          : getApiErrorMessage(error, 'Failed to reset tenant KMS configuration'),
        'Dismiss'
      );
    } finally {
      this.isSavingConfig = false;
    }
  }

  /**
   * The stored configuration, also one the backend refuses to load, so that it can be corrected
   * in the editor or reset. A stored file that is not JSON or no valid KMS configuration has no
   * content to show; the editor then starts empty and saving replaces the file.
   */
  private async loadTenantConfigEditor(): Promise<void> {
    const stored = await this.keyChainService.getStoredTenantKmsConfig();
    const refusal = stored.refusedReason ?? '';
    // A lookup that fails leaves the actions to the backend, as appConfigManaged does.
    const ownership = refusal
      ? await this.ownershipService.get('KmsConfig', 'kms').catch(() => undefined)
      : undefined;
    // Together, so the notice never shows one wording before the other.
    this.hasTenantConfig = stored.stored;
    this.tenantConfig = this.editableConfig(stored.tenantConfig);
    this.setRefusal(refusal, !!refusal && !stored.tenantConfig, ownership);
  }

  private setRefusal(
    refusal: string,
    unreadable: boolean,
    ownership: { ownership?: string; source?: string } | undefined
  ): void {
    this.tenantConfigRefusal = refusal;
    this.tenantConfigUnreadable = unreadable;
    this.tenantConfigFileManaged = !!refusal && ownership?.ownership === 'file-managed';
    this.tenantConfigSource = (refusal && ownership?.source) || '';
  }

  /**
   * The editor holds only the tenant's own providers. Credentials arrive as
   * `<redacted>`; sent back unchanged, the backend keeps the stored value.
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
