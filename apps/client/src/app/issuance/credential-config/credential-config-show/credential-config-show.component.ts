import { Component, type OnInit, ChangeDetectionStrategy, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatAccordion, MatExpansionModule } from '@angular/material/expansion';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import {
  type ClaimFieldDefinition,
  CredentialConfig,
  deriveRuntimeArtifacts,
  flattenFields,
  mdocDefaultNamespace,
} from '@eudiplo/sdk-core';
import { CredentialConfigService } from '../credential-config.service';
import {
  IAE_ACTION_TYPES,
  KEY_ATTESTATION_LEVELS,
  REUSE_POLICY_METHODS,
  SD_JWT_TRUST_FORMATS,
} from '../credential-config.types';
import { formatLifetime, formatTimeGranularity } from '../../../utils/duration';
import { StatusListManagementService } from '../../../status-list-management/status-list-management.service';
import { ConfigDocumentService } from '../../../config-portability/config-document.service';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../../config-portability/config-ownership-notice.component';
import { getApiErrorMessage, hasHttpStatus } from '../../../utils/error-message';
import { openErrorSnackBar } from '../../../utils/error-snackbar';
import { LoadErrorComponent } from '../../../common/load-error.component';
import { walletDisplayEntries } from '../../../utils/display-entries';
import { CLAIM_FORMAT_LABELS, claimFormatOf } from '../../../utils/claim-formats';
import { confirmAndDelete } from '../../../common/confirm-delete';
import { RoleLockDirective } from '../../../common/role-lock.directive';
import { ISSUANCE_WRITE_ROLES } from '../../../services/resource-roles';
import { CredentialConfigVersionsComponent } from '../credential-config-versions/credential-config-versions.component';
import { DocsLinkComponent } from '../../../docs/docs-link.component';

interface ClaimFieldRow {
  key: string;
  hasDefaultValue: boolean;
  defaultValue?: unknown;
  disclosableLabel: 'Yes' | 'No' | 'N/A' | 'Not configured';
  mandatory: boolean | null;
  typeLabel: string | null;
  /** The value format of a string claim, as the edit page names it. */
  formatLabel?: string;
  /** mDOC namespace the field, or its parent, names; the issuer resolves the others. */
  namespace?: string;
  displayLabels: string[];
  /** JSON Schema keywords the field adds on top of its type; only fields define them. */
  constraints?: Record<string, unknown>;
}

/** The credential reuse policy wallets receive, in the words of the edit page. */
interface ReusePolicySummary {
  methods: string;
  batchSize?: number;
  reissueTriggerUnused?: number;
  reissueTriggerLifetimeLeft?: number;
  /** Options after the first, which only the full configuration shows. */
  furtherOptions: number;
}

interface SchemaPathInfo {
  required: Set<string>;
  known: Set<string>;
  types: Map<string, string>;
}

@Component({
  selector: 'app-credential-config-show',
  imports: [
    CommonModule,
    MatIconModule,
    MatCardModule,
    MatButtonModule,
    MatTooltipModule,
    MatExpansionModule,
    MatListModule,
    MatTabsModule,
    MatProgressSpinnerModule,
    RouterModule,
    ConfigOwnershipDirective,
    RoleLockDirective,
    ConfigOwnershipNoticeComponent,
    LoadErrorComponent,
    CredentialConfigVersionsComponent,
    DocsLinkComponent,
  ],
  templateUrl: './credential-config-show.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './credential-config-show.component.scss',
})
export class CredentialConfigShowComponent implements OnInit {
  /** Creating, changing and deleting it needs issuance:manage; reading needs less. */
  readonly writeRoles = ISSUANCE_WRITE_ROLES;

  config: CredentialConfig | undefined;
  /** Set when the page's data could not be loaded, so the page is not left blank. */
  loadError = '';
  statusListId: string | undefined;
  /** True while the configuration is deleted; Delete waits for it. */
  deleting = false;
  /** Index of the Versions tab, which `?tab=versions` opens, such as from a session. */
  static readonly VERSIONS_TAB = 4;
  /** The tab the page opens with. */
  initialTab = 0;
  /** The version `?version=` asks to open in the Versions tab. */
  requestedVersion: number | undefined;
  /** Set when the configuration does not exist (any more); its stored versions still show. */
  deletedId = '';
  /** True while the configuration is disabled or enabled; the action waits for it. */
  togglingDisabled = false;

  /** The claims of the Claims tab, for Expand all and Collapse all. */
  @ViewChild(MatAccordion) private readonly claimsAccordion?: MatAccordion;

  constructor(
    private readonly credentialConfigService: CredentialConfigService,
    private readonly statusListService: StatusListManagementService,
    private readonly route: ActivatedRoute,
    private readonly snackBar: MatSnackBar,
    private readonly router: Router,
    private readonly configDocuments: ConfigDocumentService
  ) {}

  get isMdocFormat(): boolean {
    return this.config?.config?.format === 'mso_mdoc';
  }

  get keyAttestationsRequired():
    { key_storage?: string[]; user_authentication?: string[] } | undefined {
    return (this.config?.config as { keyAttestationsRequired?: any } | undefined)
      ?.keyAttestationsRequired;
  }

  /** Whether wallets must send a key attestation, and the levels it must attest. */
  get keyAttestationSummary(): string {
    const required = this.keyAttestationsRequired;
    if (!required) return 'Not required';
    const label = (values: string[]) =>
      values
        .map(
          (value) => KEY_ATTESTATION_LEVELS.find((level) => level.value === value)?.label ?? value
        )
        .join(', ');
    const levels = [
      required.key_storage?.length && `key storage ${label(required.key_storage)}`,
      required.user_authentication?.length &&
        `user authentication ${label(required.user_authentication)}`,
    ].filter(Boolean);
    return levels.length ? `Required: ${levels.join('; ')}` : 'Required, no level constraints';
  }

  /** The key chain that signs the credentials, or that the tenant's default one does. */
  get keyChainLabel(): string {
    const keyChain = this.config?.keyChain;
    if (!keyChain) return 'Default key chain';
    const detail = keyChain.description || keyChain.usageType;
    return detail ? `${keyChain.id} (${detail})` : keyChain.id;
  }

  /** How SD-JWT VCs name their issuer for trust; x5c unless the configuration says otherwise. */
  get trustFormatLabel(): string {
    const value = (this.config as { sdJwtTrustFormat?: string } | undefined)?.sdJwtTrustFormat;
    const format = value || 'x5c';
    return SD_JWT_TRUST_FORMATS.find((option) => option.value === format)?.label ?? format;
  }

  /** The proof types wallets may send; both when the configuration names none, as on the edit page. */
  get proofTypesLabel(): string {
    const configured = (this.config?.config as { proofTypesSupported?: unknown } | undefined)
      ?.proofTypesSupported;
    const types =
      Array.isArray(configured) && configured.length > 0 ? configured : ['attestation', 'jwt'];
    const labels = new Map([
      ['jwt', 'JWT'],
      ['attestation', 'Attestation'],
    ]);
    return types.map((type) => labels.get(String(type)) ?? String(type)).join(', ');
  }

  /** The first option of the published reuse policy, the one the edit page edits; null without a policy. */
  get reusePolicy(): ReusePolicySummary | null {
    const policy = (this.config?.config as { credentialReusePolicy?: any } | undefined)
      ?.credentialReusePolicy;
    if (!policy) return null;
    const option = policy.options?.[0] ?? {};
    const details: string[] = Array.isArray(option.details) ? option.details : [];
    return {
      methods:
        details
          .map((detail) => REUSE_POLICY_METHODS.find((m) => m.value === detail)?.label ?? detail)
          .join(', ') || 'None named',
      batchSize: option.batch_size,
      reissueTriggerUnused: option.reissue_trigger_unused,
      reissueTriggerLifetimeLeft: option.reissue_trigger_lifetime_left,
      furtherOptions: Math.max((policy.options?.length ?? 0) - 1, 0),
    };
  }

  /** The steps a person completes before issuance, in order. */
  get iaeActions(): any[] {
    return this.config?.iaeActions ?? [];
  }

  iaeActionLabel(type: string): string {
    return IAE_ACTION_TYPES.find((option) => option.value === type)?.label ?? type;
  }

  /** Number of claim source rules; neither page lists them, the JSON does. */
  get claimSourceRuleCount(): number {
    return (
      (this.config?.claimSources as { claims?: unknown[] } | null | undefined)?.claims?.length ?? 0
    );
  }

  get isVctString(): boolean {
    return typeof this.config?.vct === 'string';
  }

  get vctAsString(): string | null {
    return typeof this.config?.vct === 'string' ? this.config.vct : null;
  }

  get vctAsObject(): any {
    return typeof this.config?.vct === 'object' ? this.config.vct : null;
  }

  /** `name` of the hosted type metadata, else the name of its first display entry. */
  get vctName(): string | null {
    const vct = this.vctAsObject;
    return vct?.name || vct?.display?.[0]?.name || null;
  }

  /** `description` of the hosted type metadata, else that of its first display entry. */
  get vctDescription(): string | null {
    const vct = this.vctAsObject;
    return vct?.description || vct?.display?.[0]?.description || null;
  }

  /** Transaction data types the hosted type metadata permits (TS12). */
  get vctTransactionDataTypes(): string[] {
    const types = this.vctAsObject?.transaction_data_types;
    return types && typeof types === 'object' ? Object.keys(types) : [];
  }

  get formatLabel(): string {
    if (this.config?.config?.format === 'mso_mdoc') {
      return 'mDOC (mso_mdoc)';
    }
    return 'SD-JWT VC (dc+sd-jwt)';
  }

  /** The display entries as wallets receive them, see {@link walletDisplayEntries}. */
  get walletDisplay(): any[] {
    return walletDisplayEntries(this.config?.config?.display ?? []);
  }

  get primaryDisplay(): any {
    return this.walletDisplay[0];
  }

  /** Whether an entry leaves a color to the wallet, which the preview cannot show. */
  get displayUsesWalletColors(): boolean {
    return this.walletDisplay.some((display) => !display.background_color || !display.text_color);
  }

  /** Whether the stored entries hold colors or repeated locales wallets do not receive. */
  get displayDropsStoredValues(): boolean {
    return (
      JSON.stringify(this.walletDisplay) !== JSON.stringify(this.config?.config?.display ?? [])
    );
  }

  get schemaMetadataId(): string | null {
    const id = (this.config as any)?.schemaMeta?.id;
    return typeof id === 'string' && id.trim().length > 0 ? id : null;
  }

  get fields(): Record<string, unknown>[] {
    const value = (this.config as any)?.fields;
    return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  }

  /**
   * Every field, nested children included, with child paths resolved to full
   * claim paths. Unlike the derived claims metadata, each entry keeps the
   * field's type, default value and constraints.
   */
  private get flattenedFields(): ClaimFieldDefinition[] {
    return flattenFields(this.fields as unknown as ClaimFieldDefinition[]).filter(
      (field) => Array.isArray(field.path) && field.path.length > 0
    );
  }

  get runtimeArtifacts(): {
    claims: Record<string, unknown>;
    disclosureFrame?: Record<string, unknown>;
    claimsMetadata: Record<string, unknown>[];
    schema: Record<string, unknown>;
    claimsByNamespace: Record<string, Record<string, unknown>>;
  } {
    // mDOC fields that name no namespace are issued in the docType's one.
    return deriveRuntimeArtifacts(
      this.fields as any,
      this.defaultNamespaceValue ?? undefined
    ) as any;
  }

  /**
   * What `claimFieldRows` starts from: the flattened field definitions when
   * the configuration has `fields` (so type, default value and constraints
   * show), otherwise the configured `claimsMetadata`.
   */
  get claimsMetadataEntries(): Record<string, unknown>[] {
    if (this.fields.length > 0) {
      return this.flattenedFields as unknown as Record<string, unknown>[];
    }

    const value = (this.config?.config as any)?.claimsMetadata;
    return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  }

  get claimsByNamespaceValue(): Record<string, unknown> | null {
    if (this.fields.length > 0) {
      const value = this.runtimeArtifacts.claimsByNamespace;
      return Object.keys(value).length > 0 ? value : null;
    }

    const value = (this.config?.config as any)?.claimsByNamespace;
    return value && typeof value === 'object' ? value : null;
  }

  get schemaValue(): Record<string, unknown> | null {
    if (this.fields.length > 0) {
      return this.runtimeArtifacts.schema;
    }

    const value = (this.config as any)?.schema;
    return value && typeof value === 'object' ? value : null;
  }

  /** The namespace the issuer puts fields in that name none. */
  get defaultNamespaceValue(): string | null {
    const docType = this.isMdocFormat ? this.config?.config?.docType : undefined;
    return docType ? mdocDefaultNamespace(docType) : null;
  }

  get showJsonSchemaSection(): boolean {
    if (!this.schemaValue) {
      return false;
    }

    if (this.claimFieldRows.length === 0) {
      return true;
    }

    return !this.claimFieldRows.every((row) => this.isRowComplete(row));
  }

  ngOnInit(): void {
    this.loadConfig();
  }

  loadConfig(): void {
    const configId = this.route.snapshot.paramMap.get('id');
    if (this.route.snapshot.queryParamMap?.get('tab') === 'versions') {
      this.initialTab = CredentialConfigShowComponent.VERSIONS_TAB;
      const version = Number(this.route.snapshot.queryParamMap.get('version'));
      this.requestedVersion = Number.isInteger(version) && version > 0 ? version : undefined;
    }
    if (configId) {
      this.loadError = '';
      this.deletedId = '';
      this.credentialConfigService.getConfig(configId).then(
        (config) => {
          this.config = config;
          if (config.statusManagement) {
            void this.loadStatusListId(config.id);
          }
        },
        (error) => {
          console.error('Load error:', error);
          this.loadError = getApiErrorMessage(error, 'Failed to load credential config');
          if (hasHttpStatus(error, 404)) {
            this.deletedId = configId;
          }
        }
      );
    }
  }

  private async loadStatusListId(credentialConfigId: string): Promise<void> {
    try {
      const lists = await this.statusListService.getLists();
      const match =
        lists.find((l) => l.credentialConfigurationId === credentialConfigId) ||
        lists.find((l) => !l.credentialConfigurationId);
      this.statusListId = match?.id;
    } catch (error) {
      console.error('Failed to load status list:', error);
    }
  }

  /**
   * Deletes the configuration after the caller confirmed it, then returns to the list. A second
   * click while the delete runs does nothing.
   */
  async deleteConfig(): Promise<void> {
    const config = this.config;
    if (!config || this.deleting) {
      return;
    }
    const deleted = await confirmAndDelete(this.snackBar, {
      question: `Delete credential config "${config.id}"? This cannot be undone.`,
      request: () => this.credentialConfigService.deleteConfiguration(config.id),
      deleted: 'Configuration deleted successfully',
      failed: 'Failed to delete configuration',
      busy: (busy) => (this.deleting = busy),
    });
    if (deleted) {
      void this.router.navigate(['../'], { relativeTo: this.route });
    }
  }

  /**
   * Disables or enables the configuration after the caller confirmed it. A second click while
   * the request runs does nothing. A refused request (403) also reaches the role-change notice
   * through the API client.
   */
  async toggleDisabled(): Promise<void> {
    const config = this.config;
    if (!config || this.togglingDisabled) {
      return;
    }
    const disable = !config.disabled;
    const question = disable
      ? `Disable credential config "${config.id}"? New offers of it are refused and it is left out of the issuer metadata. Open offers can no longer be redeemed and refresh tokens of sessions that include it are refused. Wallets that already hold an access token, deferred transactions and status changes of issued credentials keep working.`
      : `Enable credential config "${config.id}"? It can be offered again and is published in the issuer metadata.`;
    if (!confirm(question)) {
      return;
    }
    this.togglingDisabled = true;
    try {
      this.config = await this.credentialConfigService.setDisabled(config.id, disable);
      this.snackBar.open(
        disable ? 'Credential config disabled' : 'Credential config enabled',
        'Close',
        { duration: 3000 }
      );
    } catch (error) {
      console.error('Disable/enable error:', error);
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(
          error,
          disable
            ? 'Failed to disable the credential config'
            : 'Failed to enable the credential config'
        )
      );
    } finally {
      this.togglingDisabled = false;
    }
  }

  unlinkSchemaMetadata(): void {
    if (!this.config?.id || !this.schemaMetadataId) {
      return;
    }

    if (!confirm(`Unlink schema '${this.schemaMetadataId}' from this credential config?`)) {
      return;
    }

    this.credentialConfigService
      .updateConfiguration(this.config.id, { schemaMeta: null } as any)
      .then(() => {
        if (this.config) {
          this.config = {
            ...this.config,
            schemaMeta: undefined,
          };
        }

        this.snackBar.open('Schema link removed', 'Close', {
          duration: 3000,
        });
      })
      .catch((error) => {
        openErrorSnackBar(this.snackBar, getApiErrorMessage(error, 'Failed to remove schema link'));
        console.error('Unlink schema error:', error);
      });
  }

  formatLifetime(seconds?: number | null): string {
    return formatLifetime(seconds);
  }

  formatTimeGranularity(seconds?: number | null): string {
    return formatTimeGranularity(seconds);
  }

  /** The claim's JSON Schema constraints, or null when it defines none. */
  constraintsOf(claim: object): Record<string, unknown> | null {
    const value = (claim as Record<string, unknown>)['constraints'];
    return value && typeof value === 'object' && Object.keys(value).length > 0
      ? (value as Record<string, unknown>)
      : null;
  }

  formatJsonValue(value: unknown): string {
    if (value === null || value === undefined) {
      return 'null';
    }
    if (typeof value === 'string') {
      return value;
    }
    return JSON.stringify(value, null, 2);
  }

  get claimFieldRows(): ClaimFieldRow[] {
    if (!this.config) {
      return [];
    }

    if (this.fields.length > 0) {
      return this.flattenedFields.map((field) => {
        // As on the edit page, where an empty default value means none.
        const hasDefaultValue =
          field.defaultValue !== undefined &&
          field.defaultValue !== null &&
          field.defaultValue !== '';
        return {
          key: this.pathToKey(field.path),
          hasDefaultValue,
          defaultValue: hasDefaultValue ? field.defaultValue : undefined,
          disclosableLabel: this.isMdocFormat
            ? 'N/A'
            : field.disclosable === true
              ? 'Yes'
              : field.disclosable === false
                ? 'No'
                : 'Not configured',
          mandatory: typeof field.mandatory === 'boolean' ? field.mandatory : null,
          typeLabel: typeof field.type === 'string' ? field.type : null,
          formatLabel: this.formatLabelOf(field),
          namespace: this.isMdocFormat ? field.namespace || undefined : undefined,
          displayLabels: this.getDisplayLabels(field.display),
          constraints: this.constraintsOf(field) ?? undefined,
        } as ClaimFieldRow;
      });
    }

    const defaults = new Map<string, unknown>();
    for (const item of this.flattenObjectLeaves((this.config as any).claims)) {
      defaults.set(this.pathToKey(item.path), item.value);
    }

    const disclosurePaths = this.collectDisclosurePaths((this.config as any).disclosureFrame);
    const hasDisclosureConfig = disclosurePaths.size > 0;
    const schemaPathInfo = this.collectSchemaPathInfo((this.config as any).schema);

    const rows = new Map<string, ClaimFieldRow>();
    const metadataClaims = this.claimsMetadataEntries;

    for (const claim of metadataClaims) {
      const path = Array.isArray(claim['path']) ? claim['path'] : [];
      const key = this.pathToKey(path);
      const defaultValue = defaults.get(key);
      const disclosableFromMetadata =
        typeof claim['disclosable'] === 'boolean' ? claim['disclosable'] : undefined;

      const schemaType = schemaPathInfo.types.get(key) ?? null;
      rows.set(key, {
        key,
        hasDefaultValue: defaults.has(key),
        defaultValue,
        disclosableLabel: this.resolveDisclosableLabel(
          key,
          hasDisclosureConfig,
          disclosurePaths,
          disclosableFromMetadata
        ),
        mandatory: this.resolveMandatory(
          key,
          typeof claim['mandatory'] === 'boolean' ? claim['mandatory'] : undefined,
          schemaPathInfo
        ),
        typeLabel:
          typeof claim['type'] === 'string'
            ? claim['type']
            : typeof claim['valueType'] === 'string'
              ? claim['valueType']
              : typeof claim['value_type'] === 'string'
                ? claim['value_type']
                : schemaType,
        displayLabels: this.getDisplayLabels(claim['display']),
      });
    }

    for (const [key, defaultValue] of defaults.entries()) {
      if (rows.has(key)) {
        continue;
      }
      const schemaType = schemaPathInfo.types.get(key) ?? null;
      rows.set(key, {
        key,
        hasDefaultValue: true,
        defaultValue,
        disclosableLabel: this.resolveDisclosableLabel(
          key,
          hasDisclosureConfig,
          disclosurePaths,
          undefined
        ),
        mandatory: this.resolveMandatory(key, undefined, schemaPathInfo),
        typeLabel: schemaType ?? this.inferTypeFromValue(defaultValue),
        displayLabels: [],
      });
    }

    return Array.from(rows.values()).sort((a, b) => a.key.localeCompare(b.key));
  }

  private getDisplayLabels(display: unknown): string[] {
    if (!Array.isArray(display)) {
      return [];
    }

    return display
      .map((entry) => {
        if (!entry || typeof entry !== 'object') {
          return null;
        }
        const record = entry as Record<string, unknown>;
        const locale =
          typeof record['locale'] === 'string' ? (record['locale'] as string) : 'default';
        const name = typeof record['name'] === 'string' ? (record['name'] as string) : null;

        return name ? `${locale}: ${name}` : null;
      })
      .filter((value): value is string => value !== null);
  }

  private resolveDisclosableLabel(
    key: string,
    hasDisclosureConfig: boolean,
    disclosurePaths: Set<string>,
    disclosableFromMetadata?: boolean
  ): 'Yes' | 'No' | 'N/A' | 'Not configured' {
    if (this.isMdocFormat) {
      return 'N/A';
    }

    if (typeof disclosableFromMetadata === 'boolean') {
      return disclosableFromMetadata ? 'Yes' : 'No';
    }

    if (!hasDisclosureConfig) {
      return 'Not configured';
    }

    for (const disclosurePath of disclosurePaths) {
      if (
        this.isPrefixPathMatch(disclosurePath, key) ||
        this.isPrefixPathMatch(key, disclosurePath)
      ) {
        return 'Yes';
      }
    }

    return 'No';
  }

  private collectDisclosurePaths(
    frame: unknown,
    basePath: (string | number | null)[] = []
  ): Set<string> {
    const paths = new Set<string>();
    if (!frame || typeof frame !== 'object') {
      return paths;
    }

    const record = frame as Record<string, unknown>;

    // SD-JWT disclosure frame marks disclosable claims via _sd arrays.
    if (Array.isArray(record['_sd'])) {
      for (const claimName of record['_sd']) {
        if (typeof claimName === 'string' && claimName.length > 0) {
          paths.add(this.pathToKey([...basePath, claimName]));
        }
      }
    }

    for (const [key, value] of Object.entries(record)) {
      if (key === '_sd' || key.startsWith('_')) {
        continue;
      }

      if (value === true) {
        paths.add(this.pathToKey([...basePath, key]));
        continue;
      }

      const nested = this.collectDisclosurePaths(value, [...basePath, key]);
      for (const nestedPath of nested) {
        paths.add(nestedPath);
      }
    }

    return paths;
  }

  private isPrefixPathMatch(prefixPath: string, candidatePath: string): boolean {
    const prefix = prefixPath.split('.');
    const candidate = candidatePath.split('.');

    if (prefix.length > candidate.length) {
      return false;
    }

    for (let i = 0; i < prefix.length; i += 1) {
      if (prefix[i] === '*') {
        continue;
      }
      if (prefix[i] !== candidate[i]) {
        return false;
      }
    }

    return true;
  }

  private resolveMandatory(
    key: string,
    mandatoryFromMetadata: boolean | undefined,
    schemaPathInfo: SchemaPathInfo
  ): boolean | null {
    if (typeof mandatoryFromMetadata === 'boolean') {
      return mandatoryFromMetadata;
    }

    if (schemaPathInfo.required.has(key)) {
      return true;
    }

    if (schemaPathInfo.known.has(key)) {
      return false;
    }

    return null;
  }

  private collectSchemaPathInfo(schema: unknown): SchemaPathInfo {
    const required = new Set<string>();
    const known = new Set<string>();
    const types = new Map<string, string>();

    const walk = (
      node: unknown,
      path: (string | number | null)[] = [],
      parentRequired = false
    ): void => {
      if (!node || typeof node !== 'object') {
        return;
      }

      const record = node as Record<string, unknown>;
      const type = record['type'];

      if (type === 'array' || record['items']) {
        const arrayPath = [...path, null];
        const arrayKey = this.pathToKey(arrayPath);
        known.add(arrayKey);
        types.set(arrayKey, 'array');
        if (parentRequired) {
          required.add(arrayKey);
        }
        walk(record['items'], arrayPath, parentRequired);
      }

      const properties =
        record['properties'] && typeof record['properties'] === 'object'
          ? (record['properties'] as Record<string, unknown>)
          : undefined;
      const requiredProps = Array.isArray(record['required'])
        ? new Set(
            (record['required'] as unknown[]).filter(
              (value): value is string => typeof value === 'string'
            )
          )
        : new Set<string>();

      if (properties) {
        for (const [prop, child] of Object.entries(properties)) {
          const childPath = [...path, prop];
          const childKey = this.pathToKey(childPath);
          known.add(childKey);

          const childType = this.extractSchemaTypeLabel(child);
          if (childType) {
            types.set(childKey, childType);
          }

          const isRequiredHere = requiredProps.has(prop);
          if (isRequiredHere) {
            required.add(childKey);
          }

          walk(child, childPath, parentRequired && isRequiredHere);
        }
      }

      if (Array.isArray(record['oneOf'])) {
        for (const variant of record['oneOf'] as unknown[]) {
          walk(variant, path, parentRequired);
        }
      }
      if (Array.isArray(record['anyOf'])) {
        for (const variant of record['anyOf'] as unknown[]) {
          walk(variant, path, parentRequired);
        }
      }
      if (Array.isArray(record['allOf'])) {
        for (const variant of record['allOf'] as unknown[]) {
          walk(variant, path, parentRequired);
        }
      }
    };

    walk(schema, [], true);

    return { required, known, types };
  }

  private extractSchemaTypeLabel(node: unknown): string | null {
    if (!node || typeof node !== 'object') {
      return null;
    }

    const record = node as Record<string, unknown>;
    const typeValue = record['type'];
    if (typeof typeValue === 'string') {
      return typeValue;
    }
    if (Array.isArray(typeValue)) {
      const labels = typeValue.filter((v): v is string => typeof v === 'string');
      return labels.length > 0 ? labels.join(' | ') : null;
    }

    const mergedTypes = [record['oneOf'], record['anyOf'], record['allOf']]
      .filter(Array.isArray)
      .flatMap((variants) =>
        (variants as unknown[])
          .map((variant) => this.extractSchemaTypeLabel(variant))
          .filter((label): label is string => !!label)
      );
    if (mergedTypes.length > 0) {
      return Array.from(new Set(mergedTypes)).join(' | ');
    }

    if (record['properties'] && typeof record['properties'] === 'object') {
      return 'object';
    }
    if (record['items']) {
      return 'array';
    }

    return null;
  }

  private inferTypeFromValue(value: unknown): string | null {
    if (Array.isArray(value)) {
      return 'array';
    }
    if (value === null) {
      return 'null';
    }
    const valueType = typeof value;
    if (valueType === 'object') {
      return 'object';
    }
    if (valueType === 'number') {
      return Number.isInteger(value as number) ? 'integer' : 'number';
    }
    if (valueType === 'string' || valueType === 'boolean') {
      return valueType;
    }
    return null;
  }

  private flattenObjectLeaves(
    value: unknown,
    path: (string | number | null)[] = []
  ): { path: (string | number | null)[]; value: unknown }[] {
    if (value === null || value === undefined) {
      return [];
    }

    if (Array.isArray(value)) {
      if (value.length === 0) {
        return [{ path, value }];
      }
      return value.flatMap((item) => this.flattenObjectLeaves(item, [...path, null]));
    }

    if (typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (keys.length === 0) {
        return [{ path, value }];
      }

      return keys.flatMap((key) => this.flattenObjectLeaves(obj[key], [...path, key]));
    }

    return [{ path, value }];
  }

  private pathToKey(path: (string | number | null)[]): string {
    return path
      .map((segment) => (segment === null || typeof segment === 'number' ? '*' : String(segment)))
      .join('.');
  }

  /**
   * What a collapsed claim says about itself, as the edit page's claim headers do: type, and
   * whether it is disclosable, mandatory or constrained or has a default value.
   */
  claimSummary(row: ClaimFieldRow): string {
    return [
      row.typeLabel,
      row.disclosableLabel === 'Yes' && 'disclosable',
      row.mandatory && 'mandatory',
      row.constraints && 'constraints',
      row.hasDefaultValue && 'default value',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  expandAllClaims(): void {
    this.claimsAccordion?.openAll();
  }

  collapseAllClaims(): void {
    this.claimsAccordion?.closeAll();
  }

  /** The label the edit page offers for a claim's value format, or the stored value. */
  private formatLabelOf(claim: object): string | undefined {
    const format = (claim as { format?: unknown }).format;
    if (!format) return undefined;
    const known = claimFormatOf({ format });
    if (known) return CLAIM_FORMAT_LABELS[known];
    return typeof format === 'string' ? format : JSON.stringify(format);
  }

  private isRowComplete(row: ClaimFieldRow): boolean {
    const hasType = !!row.typeLabel;
    const hasMandatory = row.mandatory !== null;
    const hasDisclosable = this.isMdocFormat
      ? row.disclosableLabel === 'N/A'
      : row.disclosableLabel !== 'Not configured';

    return hasType && hasMandatory && hasDisclosable;
  }

  get canDownloadConfig(): boolean {
    return this.configDocuments.canDownload('CredentialConfig');
  }

  /** True while the configuration document is being downloaded. */
  get downloadingConfig(): boolean {
    return !!this.config && this.configDocuments.isDownloading('CredentialConfig', this.config.id);
  }

  /**
   * Downloads the configuration as a document that the config folder and
   * configuration bundles import.
   */
  async downloadConfig(): Promise<void> {
    if (!this.config) return;
    await this.configDocuments.downloadWithFeedback('CredentialConfig', this.config.id);
  }
}
