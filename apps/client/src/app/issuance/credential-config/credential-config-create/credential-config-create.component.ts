import {
  DEFAULT_LANGUAGE,
  firstUnusedLanguage,
  languageOf,
  languageOptionsWith,
} from '../../../utils/language-options';
import {
  Component,
  DestroyRef,
  type OnInit,
  ChangeDetectionStrategy,
  ElementRef,
  Injector,
  QueryList,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import {
  AbstractControl,
  FormArray,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { CdkDragDrop, DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCardModule } from '@angular/material/card';
import { MatDialogModule, MatDialog } from '@angular/material/dialog';
import { MatDividerModule } from '@angular/material/divider';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { type CreatedForForm, openedFromForm } from '../../../common/return-to-form';
import { ReturnToFormComponent } from '../../../common/return-to-form.component';
import {
  CredentialConfigCreate,
  ClaimFieldDefinitionDto,
  FieldDisplayDto,
  keyChainControllerGetAll,
  KeyChainResponseDto,
  PresentationConfig,
  IaeActionAuthenticSourceAuthorization,
  IaeActionOpenid4VpPresentation,
  IaeActionRedirectToWeb,
  attributeProviderControllerGetAll,
  webhookEndpointControllerGetAll,
  issuanceConfigControllerGetIssuanceConfigurations,
  AuthenticSourceDto,
  AttributeProviderEntity,
  WebhookEndpointEntity,
  type ClaimFieldFormat,
} from '@eudiplo/sdk-core';
import { PresentationManagementService } from '../../../presentation/presentation-config/presentation-management.service';
import { CredentialConfigService } from '../credential-config.service';
import {
  type IssuancePolicy,
  IssuancePolicyService,
} from '../../issuance-policy/issuance-policy.service';
import {
  IAE_ACTION_TYPES,
  KEY_ATTESTATION_LEVELS,
  REUSE_POLICY_METHODS,
  SD_JWT_TRUST_FORMATS,
} from '../credential-config.types';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../../config-portability/config-ownership-notice.component';
import { credentialSettingsNotInForm } from '../../../config-portability/settings-not-in-form';
import {
  JsonViewDialogComponent,
  type JsonViewDialogData,
} from './json-view-dialog/json-view-dialog.component';
import { configs } from './pre-config';
import { MonacoEditorModule } from 'ngx-monaco-editor-v2';
import {
  claimConstraintsSchema,
  credentialConfigSchema,
  embeddedDisclosurePolicySchema,
  vctSchema,
} from '../../../utils/schemas';
import { EditorComponent, extractSchema } from '../../../utils/editor/editor.component';
import { ImageFieldComponent } from '../../../utils/image-field/image-field.component';
import { schemaFormValidator } from '../../../utils/schema-form-validator';
import { claimSchemaError, unsupportedConstraintsError } from '../../../utils/claim-schema-check';
import {
  CLAIM_FORMAT_LABELS,
  CLAIM_FORMAT_MESSAGES,
  matchesClaimFormat,
} from '../../../utils/claim-formats';
import { LabelledFailure, getApiErrorMessage } from '../../../utils/error-message';
import { hostedVctUrl } from '../../../utils/public-url';
import {
  displayColorValidator,
  uniqueDisplayLocaleValidator,
} from '../../../utils/display-entries';
import { ErrorStateMatcher } from '@angular/material/core';
import { FrontendConfigService } from '../../../services/frontend-config.service';
import { JwtService } from '../../../services/jwt.service';
import { openErrorSnackBar } from '../../../utils/error-snackbar';
import { LoadErrorComponent } from '../../../common/load-error.component';
import { SourceLoadState, loadSource, reportSourceFailures } from '../../../common/load-source';
import { focusAfterRenderIfLost, focusRowAfterRemoval } from '../../../common/focus-if-lost.util';
import { jsonViewUnavailableReason } from '../../../common/json-view';
import { formatLifetime, formatTimeGranularity } from '../../../utils/duration';
import type { PageWithUnsavedChanges } from '../../../services/unsaved-changes.service';
import { leavesOutWebhookEvent } from '../../../webhook-endpoint/webhook-events';
import { DocsLinkComponent } from '../../../docs/docs-link.component';

/** The sources of the options of the form's selects. */
type CredentialConfigSource =
  | 'keyChains'
  | 'presentationConfigs'
  | 'attributeProviders'
  | 'webhookEndpoints'
  | 'issuancePolicies'
  | 'authenticSources';

@Component({
  selector: 'app-credential-config-create',
  imports: [
    MatCardModule,
    MatButtonModule,
    MatButtonToggleModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatDialogModule,
    MatDividerModule,
    MatMenuModule,
    MatTabsModule,
    MatTooltipModule,
    MatSlideToggleModule,
    MatExpansionModule,
    ReactiveFormsModule,
    RouterModule,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    MonacoEditorModule,
    EditorComponent,
    ImageFieldComponent,
    DragDropModule,
    LoadErrorComponent,
    ReturnToFormComponent,
    DocsLinkComponent,
  ],
  templateUrl: './credential-config-create.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './credential-config-create.component.scss',
})
export class CredentialConfigCreateComponent implements OnInit, PageWithUnsavedChanges {
  readonly defaultProofTypesSupported: ('attestation' | 'jwt')[] = ['attestation', 'jwt'];
  readonly proofTypeOptions: { value: 'attestation' | 'jwt'; label: string }[] = [
    { value: 'attestation', label: 'Attestation (preferred)' },
    { value: 'jwt', label: 'JWT' },
  ];

  public form: FormGroup;
  public create = true;
  /** Copying an existing credential config: the form starts from it and saves a new one. */
  public copyMode = false;
  /** The config a copy starts from. */
  copySourceId = '';
  /** IDs of the existing configs; the backend refuses to create one with a taken ID. */
  private takenIds = new Set<string>();
  /** The existing configs could not be listed, so a taken ID goes unnoticed. */
  takenIdsUnknown = false;
  /** A new config that starts empty or from a template, not from an existing one. */
  get fromScratch(): boolean {
    return this.create && !this.copyMode;
  }
  /** The credential config created for that form; the page then says to return to the form's tab. */
  createdForForm: CreatedForForm | null = null;
  public loading = false;
  /** While the configuration to edit or copy loads; saving before would overwrite it with defaults. */
  loadingConfig = false;
  /** Whether a document from JSON View was applied since the last template. */
  private editedInJsonView = false;
  /** Set when the configuration to edit or copy could not be loaded; the form stays hidden. */
  loadError = '';
  /** Load state of the options of each select, so a failed load is not shown as "none exist". */
  readonly loadState: Record<CredentialConfigSource, SourceLoadState> = {
    keyChains: 'loading',
    presentationConfigs: 'loading',
    attributeProviders: 'loading',
    webhookEndpoints: 'loading',
    issuancePolicies: 'loading',
    authenticSources: 'loading',
  };
  public submitAttempted = false;
  guidedMode = true;
  activeStep = 0;
  furthestStep = 0;
  stepError = '';
  settingsExpanded = false;
  expandedFields = new Set<AbstractControl>();
  expandedAppearance = new Set<AbstractControl>();
  readonly stepNames = ['Basics', 'Claims', 'Appearance', 'Settings', 'Review'];

  private stepControls(step: number): string[] {
    const basics = ['id', 'description', 'format', 'vct', 'vctString', 'docType'];
    if (step === 0) return basics;
    if (step === 1) return ['fields'];
    if (step === 2) return ['displayConfigs'];
    return Object.keys(this.form.controls).filter(
      (name) => ![...basics, 'fields', 'displayConfigs'].includes(name)
    );
  }

  private validateStep(step: number): boolean {
    const invalid = this.stepControls(step).filter((name) => this.form.get(name)?.invalid);
    if (!invalid.length) return true;
    invalid.forEach((name) => this.form.get(name)?.markAllAsTouched());
    this.submitAttempted = true;
    if (step === 3) this.settingsExpanded = true;
    if (step === 2)
      this.displayConfigs.controls
        .filter((display) => display.invalid)
        .forEach((display) => this.expandedAppearance.add(display));
    if (step === 1)
      this.fields.controls
        .filter((field) => field.invalid)
        .forEach((field) => this.expandedFields.add(field));
    this.stepError = `Check the highlighted fields in ${this.stepNames[step]} before continuing.`;
    this.activeStep = step;
    return false;
  }

  nextStep(): void {
    this.stepError = '';
    if (this.loading || !this.validateStep(this.activeStep)) return;
    if (this.activeStep === 3) {
      for (let step = 0; step < 3; step++) if (!this.validateStep(step)) return;
    }
    this.activeStep = Math.min(4, this.activeStep + 1);
    this.furthestStep = Math.max(this.furthestStep, this.activeStep);
  }

  previousStep(): void {
    // Back waits for a running save, like Save, and stays focusable while it does.
    if (this.loading) return;
    this.activeStep = Math.max(0, this.activeStep - 1);
    this.stepError = '';
  }

  toggleGuidedMode(): void {
    this.guidedMode = !this.guidedMode;
    this.activeStep = 0;
    this.furthestStep = 0;
    this.stepError = '';
  }

  onInputEnter(event: Event): void {
    const key = event as KeyboardEvent;
    if (key.isComposing || key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) return;
    key.preventDefault();
    key.stopPropagation();
    this.submitCredential();
  }

  /** The chosen webhook endpoint lists its events without the revocation webhook. */
  get webhookEndpointWithoutRevocation(): boolean {
    const id = this.form.get('webhookEndpointId')?.value;
    return leavesOutWebhookEvent(
      this.webhookEndpoints.find((endpoint) => endpoint.id === id),
      'credentials.revoked'
    );
  }

  /** Save and Back stay focusable while a save runs, so their tooltip says why they wait. */
  get saveTooltip(): string {
    return this.loading ? 'Saving the credential config…' : '';
  }

  submitCredential(): void {
    // `disabledInteractive` keeps Save clickable while it looks disabled.
    if (this.loading) return;
    if (this.guidedMode && this.activeStep < 4) this.nextStep();
    else this.onSubmit();
  }

  get settingsSummary(): string {
    const value = this.form.getRawValue();
    return `Lifetime: ${this.formatLifetime(value.lifeTime)} · Times rounded to: ${formatTimeGranularity(value.timeGranularity)} · Signing: ${value.keyChainId || 'Default key chain'} · Key binding: ${value.keyBinding ? 'On' : 'Off'} · Status management: ${value.statusManagement ? 'On' : 'Off'} · Revoke with wallet unit: ${value.revokeWithWalletUnit ? 'On' : 'Off'} · Trust: ${this.isMdocFormat ? 'mDOC certificate chain' : value.sdJwtTrustFormat} · Proofs: ${value.proofTypesSupported.join(', ')} · Credential reuse: ${value.credentialReusePolicyEnabled ? value.credentialReusePolicyDetails.join(', ') : 'Not configured'}`;
  }

  keyChains: KeyChainResponseDto[] = [];
  presentationConfigs: PresentationConfig[] = [];
  attributeProviders: AttributeProviderEntity[] = [];
  webhookEndpoints: WebhookEndpointEntity[] = [];
  issuancePolicies: IssuancePolicy[] = [];
  /** Authentic sources of the tenant's issuance configuration, offered by the authorization step. */
  authenticSources: AuthenticSourceDto[] = [];
  /** Whether the enabled built-in authorization server requires a wallet attestation. */
  builtInRequiresWalletAttestation = false;
  /** Authorization servers of the tenant's issuance configuration. */
  authorizationServerEntries: { id: string; type: string; label?: string; enabled?: boolean }[] =
    [];

  /**
   * The authorization servers to choose from; a stored one stays an option while the issuer
   * settings miss it, so that saving does not drop it unnoticed.
   */
  get authorizationServerOptions(): { id: string; label: string }[] {
    const options = this.authorizationServerEntries.map((server) => {
      const name = server.label ? `${server.label} (${server.id})` : server.id;
      const state = server.enabled === false ? ' (disabled)' : '';
      return { id: server.id, label: `${name} · ${server.type}${state}` };
    });
    const selected: string[] = this.form.get('authorizationServers')?.value ?? [];
    // Only once the issuer settings are loaded: until then nothing is known to be missing.
    const missing =
      this.loadState.authenticSources === 'loaded' ? ' (not in the issuer settings)' : '';
    for (const id of selected) {
      if (!options.some((option) => option.id === id))
        options.push({ id, label: `${id}${missing}` });
    }
    return options;
  }

  /** Selected authorization servers that cannot authorize: disabled or no longer configured. */
  get unusableAuthorizationServers(): string[] {
    if (this.loadState.authenticSources !== 'loaded') return [];
    const selected: string[] = this.form.get('authorizationServers')?.value ?? [];
    return selected.filter(
      (id) =>
        !this.authorizationServerEntries.some(
          (server) => server.id === id && server.enabled !== false
        )
    );
  }

  /**
   * The policies to choose from; the stored one stays an option while the list misses it. A
   * policy in approval mode says so: the configuration then needs approval.
   */
  get issuancePolicyOptions(): { id: string; label: string; disabled: boolean }[] {
    const options = this.issuancePolicies.map((policy) => {
      const name = policy.description ? `${policy.description} (${policy.id})` : policy.id;
      const approval = policy.rules?.issuanceMode === 'deferred-with-approval';
      return {
        id: policy.id,
        label: `${name} · OID ${policy.oid}${approval ? ' (requires approval)' : ''}`,
        disabled: false,
      };
    });
    const selected = this.form.get('policyId')?.value;
    if (selected && !options.some((option) => option.id === selected))
      options.push({ id: selected, label: selected, disabled: false });
    return options;
  }

  predefinedConfigs = configs;

  // Lifetime presets in seconds
  lifetimePresets = [
    { label: '1 hour', value: 3600 },
    { label: '8 hours', value: 28800 },
    { label: '1 day', value: 86400 },
    { label: '7 days', value: 604800 },
    { label: '30 days', value: 2592000 },
    { label: '1 year', value: 31536000 },
    { label: 'Custom', value: null },
  ];

  // Common mDOC document types
  docTypePresets = [
    {
      label: 'Mobile Driving License (mDL)',
      value: 'org.iso.18013.5.1.mDL',
    },
    { label: 'EU PID', value: 'eu.europa.ec.eudi.pid.1' },
    { label: 'EU mDL', value: 'org.iso.18013.5.1.mDL' },
    { label: 'Custom', value: '' },
  ];

  selectedLifetimePreset: number | null = 3600;
  customLifetime = false;

  keyAttestationPresets = KEY_ATTESTATION_LEVELS;
  readonly sdJwtTrustFormats = SD_JWT_TRUST_FORMATS;
  readonly reusePolicyMethods = REUSE_POLICY_METHODS;

  private readonly validateVct = schemaFormValidator(vctSchema);
  private readonly validateConstraintsSchema = schemaFormValidator(claimConstraintsSchema);

  /**
   * Blank constraints mean none, as on save. Others must be a JSON object that the credential
   * configuration schema accepts; whether issuance can compile them is checked on save, against
   * the schema of all fields.
   */
  private readonly validateConstraints = (control: AbstractControl): ValidationErrors | null => {
    const text = control.value?.trim();
    if (!text) return null;
    let constraints: unknown;
    try {
      constraints = JSON.parse(text);
    } catch (error) {
      return { constraints: `Enter valid JSON: ${(error as Error).message}` };
    }
    // Named in the user's terms before the schema check, which would only say that the
    // ClaimConstraints schema allows no additional properties.
    const unsupported = unsupportedConstraintsError(constraints);
    if (unsupported) return { constraints: unsupported };
    const refused = this.validateConstraintsSchema(control)?.['invalidSchema'];
    return refused ? { constraints: refused } : null;
  };
  vctSchema = vctSchema;
  embeddedDisclosurePolicySchema = embeddedDisclosurePolicySchema;
  /**
   * Claim source rules of the loaded configuration. The form has no editor
   * for them, so they are kept as loaded (JSON View, copy) and sent back.
   */
  private loadedClaimSources: CredentialConfigCreate['claimSources'];

  /** Number of claim source rules of the loaded configuration; the form does not edit them. */
  get claimSourceRuleCount(): number {
    return this.loadedClaimSources?.claims?.length ?? 0;
  }

  readonly languageOptionsWith = languageOptionsWith;

  readonly fieldTypes: ClaimFieldDefinitionDto['type'][] = [
    'string',
    'number',
    'integer',
    'boolean',
    'object',
    'array',
  ];

  /** Formats of a string claim; empty for plain text. */
  readonly fieldFormats: { value: ClaimFieldFormat | ''; label: string }[] = [
    { value: '', label: 'None (text)' },
    { value: 'date', label: CLAIM_FORMAT_LABELS.date },
    { value: 'date-time', label: CLAIM_FORMAT_LABELS['date-time'] },
    { value: 'byte', label: CLAIM_FORMAT_LABELS.byte },
  ];

  // VCT mode: 'string' for simple URI, 'object' for metadata object
  vctMode: 'string' | 'object' = 'string';

  /** The backend's PUBLIC_URL and the tenant, for the hosted VCT URI; null until known. */
  private publicUrl: string | null = null;
  private tenantId: string | null = null;

  /** Set while the Issuer Settings are read again, so that the warning stays. */
  private issuerSettingsStateBeforeCheck: SourceLoadState | null = null;
  /** The configuration being edited is stored without a required attestation, by an import. */
  storedWithoutWalletUnitSource = false;

  /** Takes the focus after a successful Retry, which removed the focused Retry button. */
  @ViewChild('pageHeading', { read: ElementRef })
  private readonly pageHeading?: ElementRef<HTMLElement>;
  /** Takes the focus when the Issuer Settings button is gone after a check. */
  @ViewChild('revokeWithWalletUnitToggle', { read: ElementRef })
  private readonly revokeWithWalletUnitToggle?: ElementRef<HTMLElement>;
  // Where focus goes when the row holding it is removed or moved, in the order of the rows.
  @ViewChildren('claimHeader', { read: ElementRef })
  private readonly claimHeaders?: QueryList<ElementRef<HTMLElement>>;
  @ViewChild('addFieldButton', { read: ElementRef })
  private readonly addFieldButton?: ElementRef<HTMLElement>;
  @ViewChildren('claimLabelName', { read: ElementRef })
  private readonly claimLabelNames?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('addLabelButton', { read: ElementRef })
  private readonly addLabelButtons?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('displayTitle', { read: ElementRef })
  private readonly displayTitles?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('iaeStepTitle', { read: ElementRef })
  private readonly iaeStepTitles?: QueryList<ElementRef<HTMLElement>>;
  @ViewChild('addActionButton', { read: ElementRef })
  private readonly addActionButton?: ElementRef<HTMLElement>;
  @ViewChildren('moveUpButton', { read: ElementRef })
  private readonly moveUpButtons?: QueryList<ElementRef<HTMLButtonElement>>;
  @ViewChildren('moveDownButton', { read: ElementRef })
  private readonly moveDownButtons?: QueryList<ElementRef<HTMLButtonElement>>;

  get isMdocFormat(): boolean {
    return this.form.get('format')?.value === 'mso_mdoc';
  }

  constructor(
    private readonly credentialConfigService: CredentialConfigService,
    private readonly router: Router,
    private readonly route: ActivatedRoute,
    private readonly snackBar: MatSnackBar,
    private readonly dialog: MatDialog,
    private readonly presentationManagementService: PresentationManagementService,
    private readonly frontendConfigService: FrontendConfigService,
    private readonly jwtService: JwtService,
    private readonly injector: Injector,
    private readonly issuancePolicyService: IssuancePolicyService
  ) {
    this.form = new FormGroup({
      id: new FormControl('', [Validators.required]),
      description: new FormControl(''),
      format: new FormControl('dc+sd-jwt', [Validators.required]),
      keyChainId: new FormControl(''),
      scope: new FormControl(''),
      lifeTime: new FormControl(3600, [Validators.min(1)]),
      // Empty: the default, the full hour
      timeGranularity: new FormControl<number | null>(null, [
        Validators.min(1),
        Validators.max(3600),
        Validators.pattern(/^\d+$/),
      ]),
      keyBinding: new FormControl(true, [Validators.required]),
      statusManagement: new FormControl(true, [Validators.required]),
      activeCredentialsEnabled: new FormControl(false),
      // SD-JWT specific fields
      vct: new FormControl('', (control) =>
        control.parent?.get('format')?.value === 'mso_mdoc' ? null : this.validateVct(control)
      ),
      vctString: new FormControl(''),
      sdJwtTrustFormat: new FormControl('x5c'),
      // mDOC specific fields
      docType: new FormControl(''),
      fields: new FormArray([]),
      displayConfigs: new FormArray([this.createDisplayConfigGroup()]),
      embeddedDisclosurePolicy: new FormControl(
        '',
        schemaFormValidator(embeddedDisclosurePolicySchema)
      ),
      attributeProviderId: new FormControl(''),
      webhookEndpointId: new FormControl(''),
      policyId: new FormControl(''),
      authorizationServers: new FormControl<string[]>([], { nonNullable: true }),
      iaeActions: new FormArray([]),
      // Key attestation requirements (per-credential, HAIP compliance)
      keyAttestationEnabled: new FormControl(false),
      revokeWithWalletUnit: new FormControl(false),
      // Deferred issuance with approval: every credential waits for an approver
      approvalRequired: new FormControl(false),
      approvalFourEyes: new FormControl(false),
      keyStorageTypes: new FormControl<string[]>([]),
      userAuthenticationTypes: new FormControl<string[]>([]),
      proofTypesSupported: new FormControl<('attestation' | 'jwt')[]>(
        this.defaultProofTypesSupported,
        [Validators.required, Validators.minLength(1)]
      ),
      credentialReusePolicyEnabled: new FormControl(false),
      credentialReusePolicyDetails: new FormControl<string[]>(['once_only']),
      credentialReusePolicyBatchSize: new FormControl(10, [Validators.min(2)]),
      credentialReusePolicyReissueTriggerUnused: new FormControl(2, [Validators.min(0)]),
      credentialReusePolicyReissueTriggerLifetimeLeft: new FormControl(86400, [Validators.min(0)]),
    } as { [k in keyof Omit<CredentialConfigCreate, 'config'>]: any });

    // Set initial validator for vctString based on default mode
    if (this.vctMode === 'string') {
      this.form.get('vctString')?.setValidators([Validators.required]);
      this.form.get('vctString')?.updateValueAndValidity();
    }

    // Listen for format changes to update validators
    this.form.get('format')?.valueChanges.subscribe((format) => {
      this.form.get('vct')?.updateValueAndValidity();
      this.form.get('docType')?.setValidators(format === 'mso_mdoc' ? [Validators.required] : []);
      this.form.get('docType')?.updateValueAndValidity();
      const vctStringControl = this.form.get('vctString');
      if (format === 'mso_mdoc') {
        // mDOC doesn't need vctString - clear validators
        vctStringControl?.clearValidators();
      } else {
        // SD-JWT needs vctString when in string mode
        if (this.vctMode === 'string') {
          vctStringControl?.setValidators([Validators.required]);
        }
      }
      vctStringControl?.updateValueAndValidity();
    });

    this.form
      .get('activeCredentialsEnabled')
      ?.valueChanges.subscribe(() => this.syncRequiredSettings());
    this.form
      .get('revokeWithWalletUnit')
      ?.valueChanges.subscribe(() => this.syncRequiredSettings());

    // A locale is checked against the other entries, which do not revalidate on their own.
    this.displayConfigs.valueChanges.subscribe(() => this.revalidateDisplayLocales());

    if (this.route.snapshot.params['id']) {
      // From the route's data, not its URL: a config may be called "copy".
      this.copyMode = this.route.snapshot.data?.['copy'] === true;
      this.create = this.copyMode;
      this.guidedMode = false;
    }
  }
  /** Loaders of the options of each select; a source that failed is loaded again on its own. */
  private readonly sources: Record<
    CredentialConfigSource,
    () => Promise<LabelledFailure | undefined>
  > = {
    // Only attestation key chains sign credentials.
    keyChains: () =>
      loadSource(this.loadState, 'keyChains', 'key chains', async () => {
        const response = await keyChainControllerGetAll({ query: { usageType: 'attestation' } });
        this.keyChains = response.data || [];
      }),
    presentationConfigs: () =>
      loadSource(this.loadState, 'presentationConfigs', 'verification configs', async () => {
        this.presentationConfigs =
          (await this.presentationManagementService.loadConfigurations()) || [];
      }),
    attributeProviders: () =>
      loadSource(this.loadState, 'attributeProviders', 'attribute providers', async () => {
        const response = await attributeProviderControllerGetAll({});
        this.attributeProviders = (response.data || []) as AttributeProviderEntity[];
      }),
    webhookEndpoints: () =>
      loadSource(this.loadState, 'webhookEndpoints', 'webhook endpoints', async () => {
        const response = await webhookEndpointControllerGetAll({});
        this.webhookEndpoints = (response.data || []) as WebhookEndpointEntity[];
      }),
    issuancePolicies: () =>
      loadSource(this.loadState, 'issuancePolicies', 'issuance policies', async () => {
        this.issuancePolicies = await this.issuancePolicyService.getAll();
      }),
    authenticSources: () =>
      loadSource(this.loadState, 'authenticSources', 'issuer settings', async () => {
        const response = await issuanceConfigControllerGetIssuanceConfigurations({});
        this.authenticSources = response.data?.authenticSources ?? [];
        this.authorizationServerEntries = response.data?.authorizationServers ?? [];
        this.builtInRequiresWalletAttestation = (response.data?.authorizationServers ?? []).some(
          (server) =>
            server.type === 'built-in' &&
            server.enabled !== false &&
            (server.walletAttestationRequired ?? response.data?.walletAttestationRequired) === true
        );
      }),
  };

  /** Whether the issuance configuration defines an authentic source with this ID. */
  hasAuthenticSource(id: string): boolean {
    return this.authenticSources.some((source) => source.id === id);
  }

  /**
   * Whether the step at `index` is the first sign-in at an authentic source while no step
   * presents a credential: its holder binding then has nothing to compare the
   * person with when the wallet requests the credential, and refuses the
   * request (or holds it for review when the binding defers).
   */
  presentationMissingFor(index: number): boolean {
    const actions = this.iaeActions.controls;
    const type = (action: AbstractControl) => action.get('type')?.value;
    // One warning is enough: it shows under the first sign-in step only.
    const first = actions.findIndex((action) => type(action) === 'authentic_source_authorization');
    if (index !== first) return false;
    return !actions.some((action) => type(action) === 'openid4vp_presentation');
  }

  /** Loads the options of one select again, keeping what the user entered. */
  async retrySource(source: CredentialConfigSource): Promise<void> {
    reportSourceFailures(this.snackBar, [await this.sources[source]()]);
  }

  ngOnInit() {
    void Promise.all(
      (Object.keys(this.sources) as CredentialConfigSource[]).map((source) =>
        this.sources[source]()
      )
    ).then((failures) => reportSourceFailures(this.snackBar, failures));

    // The hosted VCT URI starts with the backend's PUBLIC_URL, not the instance URL.
    this.tenantId = this.jwtService.getTenantId();
    void this.frontendConfigService
      .getConfig()
      .then((config) => (this.publicUrl = config?.publicUrl ?? null));

    if (this.route.snapshot.params['id']) {
      this.loadConfigForEdit();
    }
  }

  /** Loads the configuration to edit or copy; on failure the form stays hidden behind a retry. */
  loadConfigForEdit(): void {
    const id = this.route.snapshot.params['id'];
    const retrying = this.loadError !== '';
    this.loadingConfig = true;
    this.loadError = '';
    this.credentialConfigService
      .getConfig(id)
      .then(
        async (config) => {
          if (!config) {
            this.snackBar.open('Config not found', 'Close', {
              duration: 3000,
            });
            // Up to the list; for edit and copy, one level up is the missing config itself.
            this.router.navigate(['../../'], { relativeTo: this.route });
            return;
          }

          this.patchFormFromConfig(config);
          // The backend lets it be saved again, but not a copy of it.
          this.storedWithoutWalletUnitSource =
            !this.copyMode &&
            !!config.revokeWithWalletUnit &&
            !config.config?.keyAttestationsRequired;
          if (this.copyMode) {
            // The copy gets its own ID, which stays editable; the rest of the form is the source's.
            await this.applyCopyId(config.id);
          } else {
            this.form.get('id')?.disable();
          }
          // The retry removed the error card with its focused Retry button.
          if (retrying) {
            focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
          }
        },
        (error) => {
          console.error('Error loading credential config:', error);
          this.loadError = getApiErrorMessage(error, 'Failed to load credential config');
        }
      )
      .finally(() => (this.loadingConfig = false));
  }

  /**
   * Sets the copy's ID to `<source>-copy`, or `<source>-copy-2` and so on when that is taken:
   * the backend refuses to create a config with an existing ID. Without the list of
   * configs the first suggestion stays, and saving tells whether it is taken.
   */
  private async applyCopyId(sourceId: string): Promise<void> {
    this.copySourceId = sourceId;
    try {
      this.takenIds = new Set(
        (await this.credentialConfigService.loadConfigurations()).map((c) => c.id)
      );
    } catch (error) {
      console.error('Error loading credential configs for the copy ID:', error);
      this.takenIdsUnknown = true;
    }
    let id = `${sourceId}-copy`;
    for (let n = 2; this.takenIds.has(id); n++) id = `${sourceId}-copy-${n}`;
    const control = this.form.get('id');
    control?.addValidators((c: AbstractControl): ValidationErrors | null =>
      this.takenIds.has(c.value) ? { taken: true } : null
    );
    control?.setValue(id);
  }

  onSubmit() {
    if (this.loading || this.loadingConfig || this.loadError) return;
    this.submitAttempted = true;
    this.stepError = '';
    for (let step = 0; step < 4; step++) if (!this.validateStep(step)) return;

    if (this.form.invalid) {
      this.markFormGroupTouched();
      const invalidFields = this.getInvalidFields();
      this.snackBar.open(`Please fix invalid fields: ${invalidFields.join(', ')}`, 'Close', {
        duration: 5000,
      });
      return;
    }

    // Additional validation for SD-JWT: VCT URI is required
    const isMdoc = this.form.get('format')?.value === 'mso_mdoc';
    if (!isMdoc && this.vctMode === 'string') {
      const vctString = this.form.get('vctString')?.value?.trim();
      if (!vctString) {
        this.form.get('vctString')?.setErrors({ required: true });
        this.form.get('vctString')?.markAsTouched();
        this.snackBar.open('VCT URI is required for SD-JWT credentials', 'Close', {
          duration: 3000,
        });
        return;
      }
    }

    this.loading = true;

    try {
      const formValue = this.buildConfigurationPayload();
      const unusable = claimSchemaError(formValue.fields);
      if (unusable) {
        this.activeStep = 1;
        openErrorSnackBar(
          this.snackBar,
          `Issuance could not use the claim constraints: ${unusable}`
        );
        this.loading = false;
        return;
      }
      const configId = this.route.snapshot.params['id'];

      const savePromise = this.create
        ? this.credentialConfigService.saveConfiguration(formValue)
        : this.credentialConfigService.updateConfiguration(configId, formValue);

      savePromise
        .then(
          () => {
            this.form.markAsPristine();
            if (this.createdForAnotherTab) {
              this.returnToForm(formValue.id);
              return;
            }
            this.snackBar.open(
              `Credential config ${this.create ? 'created' : 'updated'} successfully`,
              'Close',
              { duration: 3000 }
            );
            // Both open the config's page, as the verification config editor does. A copy
            // is one segment deeper (:id/copy).
            const up = this.copyMode ? '../../' : '../';
            this.router.navigate(this.create ? [up, formValue.id] : ['../'], {
              relativeTo: this.route,
            });
          },
          (error) => {
            console.error('Error saving configuration:', error);
            openErrorSnackBar(
              this.snackBar,
              getApiErrorMessage(error, 'Failed to save configuration', { allIssues: true })
            );
          }
        )
        .finally(() => {
          this.loading = false;
        });
    } catch {
      this.snackBar.open('Invalid JSON format in one of the fields', 'Close', {
        duration: 3000,
      });
      this.loading = false;
    }
  }

  hasUnsavedChanges(): boolean {
    return this.form.dirty;
  }

  /** A form in another tab opened this page to get a credential config it misses. */
  private get createdForAnotherTab(): boolean {
    return this.create && openedFromForm(this.route.snapshot.queryParamMap);
  }

  /**
   * Shows the new credential config in place of the form and says to return to
   * the form that opened this tab. A user who left the page meanwhile gets the
   * outcome in a snackbar and stays where they are.
   */
  private returnToForm(id: string): void {
    const heading = `Credential config "${id}" created`;
    if (this.injector.get(DestroyRef).destroyed) {
      this.snackBar.open(`${heading}.`, 'Close', { duration: 5000 });
      return;
    }
    this.form.markAsPristine();
    this.createdForForm = { id, heading };
  }

  private countInvalidControls(control: AbstractControl | null): number {
    if (!control) {
      return 0;
    }

    if (control instanceof FormControl) {
      return control.invalid ? 1 : 0;
    }

    if (control instanceof FormGroup || control instanceof FormArray) {
      return Object.values(control.controls).reduce(
        (sum, child) => sum + this.countInvalidControls(child),
        0
      );
    }

    return 0;
  }

  private metadataInvalidCount(): number {
    return this.stepControls(0).reduce(
      (sum, name) => sum + this.countInvalidControls(this.form.get(name)),
      0
    );
  }
  private businessInvalidCount(): number {
    return this.stepControls(3).reduce(
      (sum, name) => sum + this.countInvalidControls(this.form.get(name)),
      0
    );
  }
  private visualInvalidCount(): number {
    return this.countInvalidControls(this.form.get('displayConfigs'));
  }
  private fieldsInvalidCount(): number {
    return this.countInvalidControls(this.form.get('fields'));
  }

  getTabInvalidCount(tab: 'metadata' | 'business' | 'display' | 'fields'): number {
    switch (tab) {
      case 'metadata':
        return this.metadataInvalidCount();
      case 'business':
        return this.businessInvalidCount();
      case 'display':
        return this.visualInvalidCount();
      case 'fields':
        return this.fieldsInvalidCount();
      default:
        return 0;
    }
  }

  showTabError(tab: 'metadata' | 'business' | 'display' | 'fields'): boolean {
    if (this.getTabInvalidCount(tab) === 0) {
      return false;
    }

    return (
      this.submitAttempted ||
      this.tabHasUserVisibleErrors(tab) ||
      (this.form.invalid && this.form.dirty)
    );
  }

  private hasTouchedOrDirtyInvalid(control: AbstractControl | null): boolean {
    if (!control) {
      return false;
    }

    if (control instanceof FormControl) {
      return control.invalid && (control.touched || control.dirty);
    }

    if (control instanceof FormGroup || control instanceof FormArray) {
      return Object.values(control.controls).some((child) => this.hasTouchedOrDirtyInvalid(child));
    }

    return false;
  }

  private tabHasUserVisibleErrors(tab: 'metadata' | 'business' | 'display' | 'fields'): boolean {
    switch (tab) {
      case 'metadata': {
        const hasBaseErrors = ['id', 'description', 'format', 'lifeTime'].some((name) =>
          this.hasTouchedOrDirtyInvalid(this.form.get(name))
        );

        const isMdoc = this.form.get('format')?.value === 'mso_mdoc';
        const hasVctErrors =
          !isMdoc && this.vctMode === 'string'
            ? this.hasTouchedOrDirtyInvalid(this.form.get('vctString'))
            : false;

        return hasBaseErrors || hasVctErrors;
      }
      case 'business':
        return this.hasTouchedOrDirtyInvalid(this.form.get('iaeActions'));
      case 'display':
        return this.hasTouchedOrDirtyInvalid(this.form.get('displayConfigs'));
      case 'fields':
        return this.hasTouchedOrDirtyInvalid(this.form.get('fields'));
      default:
        return false;
    }
  }

  getFormGroup(controlName: string): FormGroup {
    return this.form.get(controlName) as FormGroup;
  }

  getControl(value: any) {
    return value as FormControl;
  }

  /** Why status management is locked on, or null while it can be changed. */
  get statusManagementRequiredBy(): string | null {
    const requiredBy = [
      this.form.get('activeCredentialsEnabled')?.value && 'Single Active Credential',
      this.form.get('revokeWithWalletUnit')?.value && 'Revoke with Wallet Unit',
    ].filter(Boolean);
    return requiredBy.length ? requiredBy.join(' and ') : null;
  }

  /**
   * Single Active Credential and Revoke with Wallet Unit revoke credentials via the status
   * list, so status management is forced on (and locked) while either is enabled.
   */
  private syncRequiredSettings(): void {
    const statusManagement = this.form.get('statusManagement');
    if (this.statusManagementRequiredBy) {
      statusManagement?.setValue(true);
      statusManagement?.disable();
    } else {
      statusManagement?.enable();
    }
  }

  /**
   * Whether Revoke with Wallet Unit is on, but no attestation that names the wallet unit is
   * known to be required: neither the key attestation here nor the wallet attestation at the
   * built-in authorization server (Issuer Settings).
   */
  get walletUnitSourceMissing(): boolean {
    return (
      !!this.form.get('revokeWithWalletUnit')?.value &&
      !this.form.get('keyAttestationEnabled')?.value &&
      this.issuerSettingsState === 'loaded' &&
      !this.builtInRequiresWalletAttestation
    );
  }

  /** Whether that cannot be told, because the Issuer Settings failed to load. */
  get walletUnitSourceUnknown(): boolean {
    return (
      !!this.form.get('revokeWithWalletUnit')?.value &&
      !this.form.get('keyAttestationEnabled')?.value &&
      this.issuerSettingsState === 'failed'
    );
  }

  /** What the Issuer Settings said last, also while they are read again. */
  private get issuerSettingsState(): SourceLoadState {
    return this.issuerSettingsStateBeforeCheck ?? this.loadState.authenticSources;
  }

  get checkingWalletUnitSource(): boolean {
    return this.issuerSettingsStateBeforeCheck !== null;
  }

  /** Reads the Issuer Settings again, for example after they were changed in another tab. */
  async checkWalletUnitSource(): Promise<void> {
    if (this.checkingWalletUnitSource) return;
    this.issuerSettingsStateBeforeCheck = this.loadState.authenticSources;
    try {
      await this.retrySource('authenticSources');
    } finally {
      this.issuerSettingsStateBeforeCheck = null;
    }
    this.focusWalletUnitToggle();
  }

  /** The button is gone when the wallet attestation is required by now. */
  private focusWalletUnitToggle(): void {
    focusAfterRenderIfLost(
      this.injector,
      () =>
        this.revokeWithWalletUnitToggle?.nativeElement.querySelector<HTMLElement>('button') ??
        undefined
    );
  }

  /**
   * Patch form with configuration data (reusable for edit mode and JSON load)
   */
  private patchFormFromConfig(config: CredentialConfigCreate): void {
    const normalizedConfig = config;
    this.loadedClaimSources = normalizedConfig.claimSources;

    // Determine VCT mode based on the type of vct value
    if (normalizedConfig.vct) {
      if (typeof normalizedConfig.vct === 'string') {
        this.vctMode = 'string';
      } else {
        this.vctMode = 'object';
      }
    }

    // Update vctString validators based on mode
    const vctStringControl = this.form.get('vctString');
    if (this.vctMode === 'string') {
      vctStringControl?.setValidators([Validators.required]);
    } else {
      vctStringControl?.clearValidators();
    }
    vctStringControl?.updateValueAndValidity();

    this.form.patchValue({
      id: normalizedConfig.id || '',
      keyChainId: normalizedConfig.keyChainId || '',
      format: normalizedConfig.config?.format || 'dc+sd-jwt',
      scope: normalizedConfig.config?.scope || '',
      description: normalizedConfig.description || '',
      lifeTime: normalizedConfig.lifeTime || 3600,
      timeGranularity: normalizedConfig.timeGranularity ?? null,
      keyBinding: normalizedConfig.keyBinding ?? true,
      statusManagement: normalizedConfig.statusManagement ?? true,
      activeCredentialsEnabled: normalizedConfig.activeCredentials?.enabled ?? false,
      revokeWithWalletUnit: normalizedConfig.revokeWithWalletUnit ?? false,
      approvalRequired: !!normalizedConfig.approval,
      approvalFourEyes: !!normalizedConfig.approval?.fourEyes,
      attributeProviderId: normalizedConfig.attributeProviderId || '',
      webhookEndpointId: normalizedConfig.webhookEndpointId || '',
      policyId: normalizedConfig.policyId || '',
      authorizationServers: normalizedConfig.authorizationServers ?? [],
      // SD-JWT specific
      vct:
        typeof normalizedConfig.vct === 'object' ? this.stringifyField(normalizedConfig.vct) : '',
      vctString: typeof normalizedConfig.vct === 'string' ? normalizedConfig.vct : '',
      sdJwtTrustFormat: (normalizedConfig as any).sdJwtTrustFormat || 'x5c',
      // mDOC specific
      docType: normalizedConfig.config?.docType || '',
      embeddedDisclosurePolicy: this.stringifyField(normalizedConfig.embeddedDisclosurePolicy),
      // Key attestation requirements
      keyAttestationEnabled: !!(normalizedConfig.config as any)?.keyAttestationsRequired,
      keyStorageTypes: (normalizedConfig.config as any)?.keyAttestationsRequired?.key_storage || [],
      userAuthenticationTypes:
        (normalizedConfig.config as any)?.keyAttestationsRequired?.user_authentication || [],
      proofTypesSupported: (() => {
        const configuredProofTypes = (normalizedConfig.config as any)?.proofTypesSupported;
        return Array.isArray(configuredProofTypes) && configuredProofTypes.length > 0
          ? configuredProofTypes
          : this.defaultProofTypesSupported;
      })(),
      credentialReusePolicyEnabled: !!(normalizedConfig.config as any)?.credentialReusePolicy,
      credentialReusePolicyDetails: (normalizedConfig.config as any)?.credentialReusePolicy
        ?.options?.[0]?.details || ['once_only'],
      credentialReusePolicyBatchSize:
        (normalizedConfig.config as any)?.credentialReusePolicy?.options?.[0]?.batch_size || 10,
      credentialReusePolicyReissueTriggerUnused:
        (normalizedConfig.config as any)?.credentialReusePolicy?.options?.[0]
          ?.reissue_trigger_unused || 2,
      credentialReusePolicyReissueTriggerLifetimeLeft:
        (normalizedConfig.config as any)?.credentialReusePolicy?.options?.[0]
          ?.reissue_trigger_lifetime_left || 86400,
    } as any);
    this.syncRequiredSettings();

    this.setDisplayConfigs(normalizedConfig.config?.display ?? []);

    const flatFields = this.flattenFieldDefinitionsForForm(normalizedConfig.fields || []);
    this.fields.clear();
    for (const field of flatFields) {
      this.fields.push(this.createFieldGroup(field));
    }

    // Handle IAE actions
    this.iaeActions.clear();
    if (normalizedConfig.iaeActions?.length) {
      normalizedConfig.iaeActions.forEach((action) =>
        this.iaeActions.push(this.createIaeActionGroup(action))
      );
    }

    // Update lifetime preset selection
    this.updateLifetimePresetFromValue(normalizedConfig.lifeTime || 3600);
  }

  /**
   * Update lifetime preset selection based on value
   */
  private updateLifetimePresetFromValue(value: number): void {
    const preset = this.lifetimePresets.find((p) => p.value === value);
    if (preset) {
      this.selectedLifetimePreset = preset.value;
      this.customLifetime = false;
    } else {
      this.selectedLifetimePreset = null;
      this.customLifetime = true;
    }
  }

  /**
   * Handle lifetime preset selection
   */
  onLifetimePresetChange(presetValue: number | null): void {
    this.selectedLifetimePreset = presetValue;
    if (presetValue === null) {
      this.customLifetime = true;
    } else {
      this.customLifetime = false;
      const lifeTime = this.form.get('lifeTime');
      lifeTime?.setValue(presetValue);
      // The preset select is not bound to the form, so its choice does not mark it dirty.
      lifeTime?.markAsDirty();
    }
  }

  /**
   * Handle VCT mode change
   */
  onVctModeChange(mode: 'string' | 'object'): void {
    const changed = mode !== this.vctMode;
    this.vctMode = mode;
    const vctStringControl = this.form.get('vctString');
    if (mode === 'string') {
      // Clear the vct object field when switching to string mode
      this.form.get('vct')?.setValue('');
      // Add required validator for vctString
      vctStringControl?.setValidators([Validators.required]);
    } else {
      // Clear the vctString field when switching to object mode
      // The vct URL will be auto-generated by EUDIPLO, user only provides other metadata
      vctStringControl?.setValue('');
      // Remove required validator for vctString
      vctStringControl?.clearValidators();
    }
    vctStringControl?.updateValueAndValidity();
    // The toggle is not bound to the form, so its choice does not mark it dirty.
    if (changed) vctStringControl?.markAsDirty();
  }

  /**
   * Get the auto-generated VCT URI based on the credential config ID. Placeholders stand for
   * the public URL until the frontend configuration is loaded, and for a tenant the token
   * does not name.
   */
  getVctUri(): string {
    const configId = this.form.get('id')?.value || '<credential-id>';
    return hostedVctUrl(this.publicUrl ?? '<PUBLIC_URL>', this.tenantId ?? '<tenantId>', configId);
  }

  /**
   * Handle docType preset selection
   */
  onDocTypePresetChange(preset: { value: string }): void {
    const docType = this.form.get('docType');
    docType?.setValue(preset.value);
    // The preset select is not bound to the form, so its choice does not mark it dirty.
    docType?.markAsDirty();
  }

  /** Formats a lifetime in seconds as on the list and the configuration's page. */
  formatLifetime(seconds?: number | null): string {
    return formatLifetime(seconds);
  }

  private markControlTreeTouched(control: AbstractControl | null): void {
    if (!control) {
      return;
    }

    control.markAsTouched();

    if (control instanceof FormGroup || control instanceof FormArray) {
      Object.values(control.controls).forEach((child) => this.markControlTreeTouched(child));
    }
  }

  private markFormGroupTouched(): void {
    this.markControlTreeTouched(this.form);
  }

  /**
   * Get list of invalid field names for debugging
   */
  private getInvalidFields(): string[] {
    const invalidFields: string[] = [];
    Object.keys(this.form.controls).forEach((key) => {
      const control = this.form.get(key);
      if (control?.invalid) {
        // Check if it's a FormArray (like displayConfigs)
        if (control instanceof FormArray) {
          control.controls.forEach((group, index) => {
            if (group instanceof FormGroup) {
              Object.keys(group.controls).forEach((childKey) => {
                if (group.get(childKey)?.invalid) {
                  invalidFields.push(`${key}[${index}].${childKey}`);
                }
              });
            }
          });
        } else {
          invalidFields.push(key);
        }
      }
    });
    return invalidFields;
  }

  // Display Configuration Management
  /**
   * Description and colors are optional, as in the API: an empty color lets the wallet use
   * its own default, so neither new nor loaded entries get a color the user did not set.
   * Colors and locales follow the API's rules (OID4VCI 1.0 Section 12.2.4).
   */
  createDisplayConfigGroup(): FormGroup {
    return new FormGroup({
      name: new FormControl('', [Validators.required]),
      description: new FormControl(''),
      locale: new FormControl(DEFAULT_LANGUAGE, [
        Validators.required,
        uniqueDisplayLocaleValidator,
      ]),
      background_color: new FormControl('', displayColorValidator),
      text_color: new FormControl('', displayColorValidator),
      // Handle both nested (from API/JSON) and flattened (from form) formats
      background_image: new FormGroup({
        uri: new FormControl(''),
      }),
      logo: new FormGroup({
        uri: new FormControl(''),
      }),
    });
  }

  get displayConfigs(): FormArray {
    return this.form.get('displayConfigs') as FormArray;
  }

  /**
   * A repeated locale comes from another entry's change, so its error shows without the user
   * touching this entry's select first.
   */
  readonly localeErrorState: ErrorStateMatcher = {
    isErrorState: (control, form) =>
      !!control?.invalid &&
      (control.touched || control.hasError('duplicateLocale') || !!form?.submitted),
  };

  private revalidateDisplayLocales(): void {
    for (const entry of this.displayConfigs.controls) {
      entry.get('locale')?.updateValueAndValidity({ emitEvent: false });
    }
  }

  /**
   * Replaces the display entries with one group per loaded display. `patchValue` on the
   * FormArray would only fill the groups that already exist and drop the rest. A loaded entry
   * the API would now refuse (a color or locale stored before these checks) starts expanded
   * with its errors shown, so it is not hidden in the panel.
   */
  private setDisplayConfigs(displays: CredentialConfigCreate['config']['display']): void {
    this.displayConfigs.clear();
    this.expandedAppearance.clear();
    for (const display of displays.length > 0 ? displays : [undefined]) {
      const group = this.createDisplayConfigGroup();
      group.patchValue(display ?? {});
      this.displayConfigs.push(group);
    }
    if (displays.length === 0) return;
    for (const group of this.displayConfigs.controls) {
      if (group.invalid) {
        this.expandedAppearance.add(group);
        group.markAllAsTouched();
      }
    }
  }

  /** The first listed locale no display entry uses yet; Add is disabled without one. */
  get unusedDisplayLocale(): string | undefined {
    return firstUnusedLanguage(
      this.displayConfigs.controls.map((entry) => entry.get('locale')?.value)
    );
  }

  /** Adds an entry for the first listed locale no entry uses yet. */
  addDisplayConfig(): void {
    const locale = this.unusedDisplayLocale;
    if (!locale) return;
    const group = this.createDisplayConfigGroup();
    group.get('locale')?.setValue(locale);
    this.displayConfigs.push(group);
  }

  /**
   * The listed locales, plus a loaded one that is not in the list so the select shows it.
   * Locales other entries use are disabled; a repeated locale then only comes from a loaded
   * configuration.
   */
  displayLocaleOptions(
    entry: AbstractControl
  ): { value: string; label: string; disabled: boolean }[] {
    const locale = entry.get('locale')?.value;
    const usedElsewhere = new Set(
      this.displayConfigs.controls
        .filter((other) => other !== entry)
        .map((other) => languageOf(other.get('locale')?.value))
    );
    const options = languageOptionsWith(locale);
    return options.map((option) => ({
      ...option,
      disabled: option.value !== locale && usedElsewhere.has(languageOf(option.value)),
    }));
  }

  /** The color the swatch previews: none while the field is empty or refused. */
  swatchColor(control: AbstractControl | null): string | null {
    const color = typeof control?.value === 'string' ? control.value.trim() : '';
    return color && control?.valid ? color : null;
  }

  removeDisplayConfig(index: number): void {
    if (this.displayConfigs.length > 1) {
      this.displayConfigs.removeAt(index);
      // A row button changes the form without marking it dirty.
      this.displayConfigs.markAsDirty();
      focusRowAfterRemoval(
        this.injector,
        () => this.displayTitles?.map((title) => title.nativeElement),
        index
      );
    }
  }

  // Field Definition Management
  createFieldDisplayGroup(display?: FieldDisplayDto): FormGroup {
    const displayEntry = display as FieldDisplayDto;

    return new FormGroup({
      locale: new FormControl(displayEntry?.locale || DEFAULT_LANGUAGE, [Validators.required]),
      name: new FormControl(displayEntry?.name || '', [Validators.required]),
      description: new FormControl(display?.description || ''),
    });
  }

  createFieldGroup(field?: ClaimFieldDefinitionDto): FormGroup {
    const display = new FormArray(
      (field?.display || []).map((entry) => this.createFieldDisplayGroup(entry))
    );
    const namespace = this.getFieldNamespaceForForm(field);

    const group = new FormGroup({
      path: new FormControl(this.normalizeFieldPathForForm(field), [Validators.required]),
      namespace: new FormControl(namespace),
      type: new FormControl(field?.type || 'string', [Validators.required]),
      defaultValue: new FormControl(
        typeof field?.defaultValue === 'string' && field.type === 'string'
          ? field.defaultValue
          : field?.defaultValue === undefined
            ? ''
            : JSON.stringify(field.defaultValue, null, 2)
      ),
      format: new FormControl<ClaimFieldFormat | ''>(field?.format ?? ''),
      mandatory: new FormControl(!!field?.mandatory),
      disclosable: new FormControl(field?.disclosable ?? true),
      constraints: new FormControl(
        field?.constraints ? JSON.stringify(field.constraints, null, 2) : '',
        this.validateConstraints
      ),
      display,
    });
    group.controls.defaultValue.addValidators((control) => {
      try {
        const type = group.controls.type.value || 'string';
        const value = this.parseClaimDefault(control.value, type);
        const format = group.controls.format.value;
        if (type === 'string' && format && !matchesClaimFormat(format, value)) {
          return { defaultValueType: CLAIM_FORMAT_MESSAGES[format] };
        }
        return null;
      } catch (error) {
        return { defaultValueType: (error as Error).message };
      }
    });
    group.controls.type.valueChanges.subscribe((type) => {
      // A format applies to string claims only, as on save.
      if (type !== 'string' && group.controls.format.value) {
        group.controls.format.setValue('');
      }
      group.controls.defaultValue.updateValueAndValidity();
    });
    group.controls.format.valueChanges.subscribe(() =>
      group.controls.defaultValue.updateValueAndValidity()
    );
    group.controls.defaultValue.updateValueAndValidity();
    return group;
  }

  /** Whether the claim field has constraints, for its collapsed panel header. */
  hasConstraints(field: AbstractControl): boolean {
    return !!field.get('constraints')?.value?.trim();
  }

  /** Whether the claim has a default value, which its collapsed header says. */
  hasDefaultValue(field: AbstractControl): boolean {
    return String(field.get('defaultValue')?.value ?? '').trim() !== '';
  }

  claimDefaultHint(type: string, format?: ClaimFieldFormat | ''): string {
    switch (type) {
      case 'string':
        if (format) return `${CLAIM_FORMAT_MESSAGES[format]} Leave empty for no default.`;
        return 'Plain text, e.g. Max. No quotes needed. Leave empty for no default.';
      case 'boolean':
        return 'Enter true or false. Leave empty for no default.';
      case 'number':
        return 'Enter a number, e.g. 42 or 3.14. Leave empty for no default.';
      case 'integer':
        return 'Enter a whole number, e.g. 42. Leave empty for no default.';
      case 'object':
        return 'Enter a JSON object, e.g. {"city":"Berlin"}. Leave empty for no default.';
      default:
        return 'Enter a JSON array, e.g. ["one", "two"]. Leave empty for no default.';
    }
  }

  private parseClaimDefault(
    value: string | null | undefined,
    type: string
  ): ClaimFieldDefinitionDto['defaultValue'] {
    if (value == null || value === '') return undefined;
    if (type === 'string') return value;
    const text = value.trim();
    if (!text) return undefined;
    const messages: Record<string, string> = {
      boolean: 'Enter true or false.',
      number: 'Enter a finite number, e.g. 42 or 3.14.',
      integer: 'Enter a whole number, e.g. 42.',
      object: 'Enter a valid JSON object, e.g. {"city":"Berlin"}.',
      array: 'Enter a valid JSON array, e.g. ["one", "two"].',
    };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(messages[type]);
    }
    const valid =
      type === 'boolean'
        ? typeof parsed === 'boolean'
        : type === 'number'
          ? typeof parsed === 'number' && Number.isFinite(parsed)
          : type === 'integer'
            ? typeof parsed === 'number' && Number.isInteger(parsed)
            : type === 'object'
              ? parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
              : type === 'array' && Array.isArray(parsed);
    if (!valid) throw new Error(messages[type]);
    return parsed as ClaimFieldDefinitionDto['defaultValue'];
  }

  get fields(): FormArray {
    return this.form.get('fields') as FormArray;
  }

  getFieldGroup(index: number): FormGroup {
    return this.fields.at(index) as FormGroup;
  }

  getFieldDisplayArray(fieldIndex: number): FormArray {
    return this.getFieldGroup(fieldIndex).get('display') as FormArray;
  }

  addField(): void {
    const field = this.createFieldGroup();
    this.fields.push(field);
    this.expandedFields.add(field);
  }

  removeField(index: number): void {
    this.fields.removeAt(index);
    // A row button changes the form without marking it dirty.
    this.fields.markAsDirty();
    focusRowAfterRemoval(
      this.injector,
      () => this.claimHeaders?.map((header) => header.nativeElement),
      index,
      () => this.addFieldButton?.nativeElement
    );
  }

  /** Adds a label for the claim in the first language it has no label in yet. */
  addFieldDisplay(fieldIndex: number): void {
    const labels = this.getFieldDisplayArray(fieldIndex);
    const group = this.createFieldDisplayGroup();
    const locale = firstUnusedLanguage(labels.controls.map((label) => label.get('locale')?.value));
    if (locale) group.get('locale')?.setValue(locale);
    labels.push(group);
  }

  removeFieldDisplay(fieldIndex: number, displayIndex: number): void {
    this.getFieldDisplayArray(fieldIndex).removeAt(displayIndex);
    // A row button changes the form without marking it dirty.
    this.getFieldDisplayArray(fieldIndex).markAsDirty();
    focusRowAfterRemoval(
      this.injector,
      () =>
        this.claimLabelNames
          ?.map((name) => name.nativeElement)
          .filter((name) => name.dataset['claim'] === String(fieldIndex)),
      displayIndex,
      () => this.addLabelButtons?.get(fieldIndex)?.nativeElement
    );
  }

  // IAE Actions Management
  iaeActionTypes = IAE_ACTION_TYPES;

  iaeActionTypeLabel(type: string): string {
    return this.iaeActionTypes.find((t) => t.value === type)?.label ?? type;
  }

  createIaeActionGroup(
    action?:
      | IaeActionOpenid4VpPresentation
      | IaeActionRedirectToWeb
      | IaeActionAuthenticSourceAuthorization
  ): FormGroup {
    if (action?.type === 'redirect_to_web') {
      return new FormGroup({
        type: new FormControl('redirect_to_web', [Validators.required]),
        label: new FormControl(action.label || ''),
        url: new FormControl(action.url || '', [Validators.required]),
        callbackUrl: new FormControl(action.callbackUrl || ''),
        description: new FormControl(action.description || ''),
      });
    }
    if (action?.type === 'authentic_source_authorization') {
      return new FormGroup({
        type: new FormControl('authentic_source_authorization', [Validators.required]),
        label: new FormControl(action.label || ''),
        authenticSourceId: new FormControl(action.authenticSourceId || '', [Validators.required]),
        description: new FormControl(action.description || ''),
      });
    }
    // Default to openid4vp_presentation
    return new FormGroup({
      type: new FormControl('openid4vp_presentation', [Validators.required]),
      label: new FormControl((action as IaeActionOpenid4VpPresentation)?.label || ''),
      presentationConfigId: new FormControl(
        (action as IaeActionOpenid4VpPresentation)?.presentationConfigId || '',
        [Validators.required]
      ),
    });
  }

  /** An empty action of the type, keeping the label. */
  private emptyIaeAction(
    type: string,
    label = ''
  ):
    | IaeActionOpenid4VpPresentation
    | IaeActionRedirectToWeb
    | IaeActionAuthenticSourceAuthorization {
    if (type === 'redirect_to_web') return { type: 'redirect_to_web', url: '', label };
    if (type === 'authentic_source_authorization')
      return { type: 'authentic_source_authorization', authenticSourceId: '', label };
    return { type: 'openid4vp_presentation', presentationConfigId: '', label };
  }

  get iaeActions(): FormArray {
    return this.form.get('iaeActions') as FormArray;
  }

  addIaeAction(
    type:
      | 'openid4vp_presentation'
      | 'redirect_to_web'
      | 'authentic_source_authorization' = 'openid4vp_presentation'
  ): void {
    this.iaeActions.push(this.createIaeActionGroup(this.emptyIaeAction(type)));
  }

  removeIaeAction(index: number): void {
    this.iaeActions.removeAt(index);
    // A row button changes the form without marking it dirty.
    this.iaeActions.markAsDirty();
    focusRowAfterRemoval(
      this.injector,
      () => this.iaeStepTitles?.map((title) => title.nativeElement),
      index,
      () => this.addActionButton?.nativeElement
    );
  }

  moveIaeAction(index: number, direction: 'up' | 'down'): void {
    const newIndex = direction === 'up' ? index - 1 : index + 1;
    if (newIndex < 0 || newIndex >= this.iaeActions.length) return;

    const action = this.iaeActions.at(index);
    this.iaeActions.removeAt(index);
    this.iaeActions.insert(newIndex, action);
    // A row button changes the form without marking it dirty.
    this.iaeActions.markAsDirty();

    // The card moves with its step, which can take focus off the pressed button. That button
    // stays focusable at the first or last position, so pressing it again does not move back.
    focusAfterRenderIfLost(
      this.injector,
      () =>
        (direction === 'up' ? this.moveUpButtons : this.moveDownButtons)?.get(newIndex)
          ?.nativeElement
    );
  }

  onIaeActionTypeChange(index: number, newType: string): void {
    const currentAction = this.iaeActions.at(index) as FormGroup;
    const currentLabel = currentAction.get('label')?.value || '';

    this.iaeActions.removeAt(index);
    this.iaeActions.insert(
      index,
      this.createIaeActionGroup(this.emptyIaeAction(newType, currentLabel))
    );
    // A row button changes the form without marking it dirty.
    this.iaeActions.markAsDirty();
  }

  dropIaeAction(event: CdkDragDrop<FormGroup[]>): void {
    moveItemInArray(this.iaeActions.controls, event.previousIndex, event.currentIndex);
    this.iaeActions.updateValueAndValidity();
    // Dragging a row changes the form without marking it dirty.
    if (event.previousIndex !== event.currentIndex) this.iaeActions.markAsDirty();
  }

  /** Why JSON View cannot be opened right now, or '' when it can; its tooltip. */
  get jsonViewUnavailableReason(): string {
    return jsonViewUnavailableReason(
      { loading: this.loadingConfig, loadError: this.loadError, saving: this.loading },
      'the credential config'
    );
  }

  /**
   * Open JSON view dialog to show/edit the complete configuration
   */
  viewAsJson(): void {
    // The button stays clickable while it cannot be used (disabledInteractive).
    if (this.jsonViewUnavailableReason) return;
    let currentConfig: any;
    try {
      currentConfig = this.buildConfigurationPayload();
    } catch (error) {
      // A JSON field or claim default that does not parse; show the first step holding one.
      console.error('Error building the configuration JSON:', error);
      for (let step = 0; step < 4; step++) if (!this.validateStep(step)) break;
      this.snackBar.open('Fix the invalid fields before opening the JSON view', 'Close', {
        duration: 5000,
      });
      return;
    }

    const dialogRef = this.dialog.open(JsonViewDialogComponent, {
      data: {
        title: 'Complete Configuration JSON',
        jsonData: currentConfig,
        readonly: false,
        schema: credentialConfigSchema,
        resource: {
          kind: 'CredentialConfig',
          id: this.create ? undefined : this.route.snapshot.params['id'],
        },
        settingsNotInForm: credentialSettingsNotInForm,
      } satisfies JsonViewDialogData,
      disableClose: true,
      minWidth: '60vw',
      maxWidth: '95vw',
      maxHeight: '95vh',
    });

    dialogRef.afterClosed().subscribe((result) => {
      if (result) {
        this.loadConfigurationFromJson(result);
        // A document from JSON View is a change, although patching does not mark it as one
        this.form.markAsDirty();
        this.editedInJsonView = true;
      }
    });
  }

  /**
   * Build configuration payload from form values with proper JSON parsing
   */
  private buildConfigurationPayload(): any {
    const formValue = { ...this.form.value };
    // An edit keeps the ID of its route; a copy saves under the ID in the form.
    if (!this.create) formValue.id = this.route.snapshot.params['id'];

    const isMdoc = formValue.format === 'mso_mdoc';

    formValue.config = {
      format: formValue.format,
      display: this.buildDisplayPayload(formValue.displayConfigs),
      scope: formValue.scope || undefined,
      proofTypesSupported:
        formValue.proofTypesSupported?.length > 0
          ? formValue.proofTypesSupported
          : this.defaultProofTypesSupported,
      ...(formValue.credentialReusePolicyEnabled && {
        credentialReusePolicy: {
          id: 'arf_annex_ii',
          options: [
            {
              details: formValue.credentialReusePolicyDetails,
              ...(formValue.credentialReusePolicyDetails?.some((detail: string) =>
                ['once_only', 'rotating-batch', 'per-relying-party'].includes(detail)
              ) && { batch_size: Number(formValue.credentialReusePolicyBatchSize) }),
              ...(formValue.credentialReusePolicyDetails?.includes('once_only') && {
                reissue_trigger_unused: Number(formValue.credentialReusePolicyReissueTriggerUnused),
              }),
              ...(formValue.credentialReusePolicyDetails?.some((detail: string) =>
                ['limited_time', 'rotating-batch', 'per-relying-party'].includes(detail)
              ) && {
                reissue_trigger_lifetime_left: Number(
                  formValue.credentialReusePolicyReissueTriggerLifetimeLeft
                ),
              }),
            },
          ],
        },
      }),
      // Key attestation requirements (if enabled).
      ...(this.form.get('keyAttestationEnabled')?.value && {
        keyAttestationsRequired: {
          key_storage: formValue.keyStorageTypes?.length ? formValue.keyStorageTypes : undefined,
          user_authentication: formValue.userAuthenticationTypes?.length
            ? formValue.userAuthenticationTypes
            : undefined,
        },
      }),
      // mDOC specific fields
      ...(isMdoc && {
        docType: formValue.docType || undefined,
      }),
    };

    formValue.activeCredentials = {
      enabled: formValue.activeCredentialsEnabled,
      tracking: 'internal',
    };
    // The status management toggle is disabled (and thus missing from form.value) while
    // Single Active Credential or Revoke with Wallet Unit is on, which require it.
    formValue.statusManagement = !!this.form.get('statusManagement')?.value;
    formValue.revokeWithWalletUnit = !!formValue.revokeWithWalletUnit;
    // null clears the rule on update
    formValue.approval = formValue.approvalRequired
      ? { fourEyes: !!formValue.approvalFourEyes }
      : null;

    formValue.fields = this.buildFieldsPayload(formValue.fields || []);
    // Optional, as in the API; null clears a description on update.
    formValue.description = formValue.description?.trim() || null;

    // Omit empty optional strings so they remain valid against the config schema.
    if (!formValue.keyChainId?.trim()) {
      delete formValue.keyChainId;
    }

    // SD-JWT specific fields (only include if SD-JWT format)
    if (isMdoc) {
      formValue.vct = null;
      formValue.sdJwtTrustFormat = null;
    } else {
      // Handle VCT based on mode:
      // - string mode: use custom URI entered by user
      // - object mode: send the metadata object (vct field inside will be auto-generated by backend)
      if (this.vctMode === 'string') {
        formValue.vct = formValue.vctString?.trim() || null;
      } else {
        formValue.vct = this.parseJsonField(formValue.vct, 'extract', true);
      }
      formValue.sdJwtTrustFormat = formValue.sdJwtTrustFormat || 'x5c';
    }

    formValue.embeddedDisclosurePolicy = this.parseJsonField(
      formValue.embeddedDisclosurePolicy,
      'extract',
      true
    );

    // Null clears it, back to the full hour.
    formValue.timeGranularity = formValue.timeGranularity || null;

    // Handle references - use null to clear
    formValue.attributeProviderId = formValue.attributeProviderId?.trim() || null;
    formValue.webhookEndpointId = formValue.webhookEndpointId?.trim() || null;
    formValue.policyId = formValue.policyId?.trim() || null;
    // No selection means every authorization server: null clears the list.
    formValue.authorizationServers = formValue.authorizationServers?.length
      ? formValue.authorizationServers
      : null;

    // Handle iaeActions - use null to clear, or transform to proper format
    if (formValue.iaeActions?.length) {
      formValue.iaeActions = formValue.iaeActions.map((action: any) => {
        if (action.type === 'redirect_to_web') {
          return {
            type: action.type,
            label: action.label || undefined,
            url: action.url,
            callbackUrl: action.callbackUrl || undefined,
            description: action.description || undefined,
          };
        }
        if (action.type === 'authentic_source_authorization') {
          return {
            type: action.type,
            label: action.label || undefined,
            authenticSourceId: action.authenticSourceId?.trim(),
            description: action.description || undefined,
          };
        }
        return {
          type: action.type,
          label: action.label || undefined,
          presentationConfigId: action.presentationConfigId,
        };
      });
    } else {
      formValue.iaeActions = null;
    }

    // Clean up form-only fields
    delete formValue.displayConfigs;
    delete formValue.vctString;
    delete formValue.format;
    delete formValue.docType;
    delete formValue.scope;
    delete formValue.namespace;
    delete formValue.keyAttestationEnabled;
    delete formValue.keyStorageTypes;
    delete formValue.userAuthenticationTypes;
    delete formValue.proofTypesSupported;
    delete formValue.credentialReusePolicyEnabled;
    delete formValue.credentialReusePolicyDetails;
    delete formValue.credentialReusePolicyBatchSize;
    delete formValue.credentialReusePolicyReissueTriggerUnused;
    delete formValue.credentialReusePolicyReissueTriggerLifetimeLeft;
    delete formValue.activeCredentialsEnabled;
    delete formValue.approvalRequired;
    delete formValue.approvalFourEyes;

    if (this.loadedClaimSources !== undefined) {
      formValue.claimSources = this.loadedClaimSources;
    }

    return formValue;
  }

  /**
   * Helper to parse JSON fields with proper null/undefined handling
   * @param useNullForEmpty - if true, returns null for empty values (for PATCH to clear field)
   */
  private parseJsonField(
    value: any,
    mode: 'parse' | 'extract' = 'parse',
    useNullForEmpty = false
  ): any {
    if (!value || value === '') return useNullForEmpty ? null : undefined;
    if (typeof value !== 'string') return value;

    const parsed = JSON.parse(value);
    return mode === 'extract' ? extractSchema(value) : parsed;
  }

  /**
   * Trims the optional description and colors and leaves out what is empty: an empty description or color is not sent (the wallet then uses its own
   * default), and an image needs a `uri` in the API.
   */
  private buildDisplayPayload(displays: any[] | undefined): any[] {
    return (displays ?? []).map(({ background_image, logo, ...display }: any) => {
      for (const key of ['description', 'background_color', 'text_color']) {
        const value = display[key]?.trim();
        if (value) {
          display[key] = value;
        } else {
          delete display[key];
        }
      }
      return {
        ...display,
        ...(background_image?.uri ? { background_image } : {}),
        ...(logo?.uri ? { logo } : {}),
      };
    });
  }

  private buildFieldsPayload(rawFields: any[]): ClaimFieldDefinitionDto[] {
    const flatFields = rawFields
      .map((rawField: any) => {
        const path = this.parseFieldPath(rawField['path']);
        const defaultValue = this.parseClaimDefault(rawField['defaultValue'], rawField['type']);
        const namespace = rawField['namespace']?.trim() || undefined;

        const field: ClaimFieldDefinitionDto = {
          path,
          type: rawField['type'],
          mandatory: !!rawField['mandatory'],
          disclosable: !!rawField['disclosable'],
          ...(namespace ? { namespace } : {}),
          ...(rawField['type'] === 'string' && rawField['format']
            ? { format: rawField['format'] }
            : {}),
        };

        if (defaultValue !== undefined) {
          field.defaultValue = defaultValue;
        }

        const constraints = rawField['constraints']?.trim();
        if (constraints) {
          field.constraints = JSON.parse(constraints);
        }

        const display = (rawField['display'] || [])
          .map((entry: any) => ({
            locale: entry['locale']?.trim() || entry['lang']?.trim(),
            name: entry['name']?.trim() || entry['label']?.trim(),
            description: entry['description']?.trim() || undefined,
          }))
          .filter((entry: FieldDisplayDto) => !!entry.locale && !!entry.name);

        if (display.length > 0) {
          field.display = display;
        }

        return field;
      })
      .filter((field) => field.path.length > 0);

    // Use one common nested field model for all formats.
    return this.buildNestedFieldDefinitions(flatFields);
  }

  private parseFieldPath(value: string): (string | number | null)[] {
    if (!value) {
      return [];
    }

    return value
      .split('.')
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0)
      .map((segment) => {
        if (segment === '*') {
          return null;
        }

        if (/^\d+$/.test(segment)) {
          return Number(segment);
        }

        return segment;
      });
  }

  private getFieldNamespaceForForm(field: ClaimFieldDefinitionDto | undefined): string {
    const explicitNamespace = field?.namespace?.trim();
    if (explicitNamespace) {
      return explicitNamespace;
    }

    return '';
  }

  private normalizeFieldPathForForm(field: ClaimFieldDefinitionDto | undefined): string {
    const path = field?.path || [];
    if (path.length === 0) {
      return '';
    }

    return path
      .map((segment) => {
        if (segment === null) {
          return '*';
        }

        return String(segment);
      })
      .join('.');
  }

  private resolveChildPathForForm(
    parentPath: (string | number | null)[],
    parentType: ClaimFieldDefinitionDto['type'],
    childPath: (string | number | null)[]
  ): (string | number | null)[] {
    if (childPath.length >= parentPath.length) {
      const startsWithParent = parentPath.every((seg, i) => seg === childPath[i]);
      if (startsWithParent) {
        return childPath;
      }
    }

    if (parentType === 'array') {
      if (childPath.length === 0) {
        return [...parentPath, null];
      }
      if (childPath[0] === null || typeof childPath[0] === 'number') {
        return [...parentPath, childPath[0], ...childPath.slice(1)];
      }
      return [...parentPath, null, ...childPath];
    }

    return [...parentPath, ...childPath];
  }

  private flattenFieldDefinitionsForForm(
    fields: ClaimFieldDefinitionDto[]
  ): ClaimFieldDefinitionDto[] {
    const result: ClaimFieldDefinitionDto[] = [];

    const visit = (field: ClaimFieldDefinitionDto): void => {
      const { children, ...fieldWithoutChildren } = field as ClaimFieldDefinitionDto & {
        children?: ClaimFieldDefinitionDto[];
      };

      result.push(fieldWithoutChildren);

      if (children?.length) {
        const resolvedChildren = children.map((child) => ({
          ...child,
          path: this.resolveChildPathForForm(field.path, field.type, child.path),
          namespace: child.namespace ?? field.namespace,
        }));

        resolvedChildren.forEach((child) => visit(child));
      }
    };

    fields.forEach((field) => visit(field));
    return result;
  }

  private buildNestedFieldDefinitions(
    flatFields: ClaimFieldDefinitionDto[]
  ): ClaimFieldDefinitionDto[] {
    type MutableField = ClaimFieldDefinitionDto & { children?: MutableField[] };
    interface IndexedNode {
      absolutePath: (string | number | null)[];
      node: MutableField;
      namespace: string;
    }

    const byNamespace = new Map<string, MutableField[]>();

    for (const field of flatFields) {
      const key = field.namespace || '__global__';
      const list = byNamespace.get(key) ?? [];
      list.push({ ...field });
      byNamespace.set(key, list);
    }

    const nested: MutableField[] = [];

    for (const [, list] of byNamespace.entries()) {
      list.sort((a, b) => a.path.length - b.path.length);

      const roots: MutableField[] = [];
      const inserted: IndexedNode[] = [];

      for (const field of list) {
        let parent: IndexedNode | undefined;

        const absolutePath = [...field.path];
        const namespace = field.namespace || '__global__';

        for (const candidate of inserted) {
          if (candidate.namespace !== namespace) {
            continue;
          }

          if (candidate.absolutePath.length >= absolutePath.length) {
            continue;
          }

          if (candidate.node.type !== 'object' && candidate.node.type !== 'array') {
            continue;
          }

          const matchesPrefix = candidate.absolutePath.every(
            (seg, idx) => seg === absolutePath[idx]
          );
          if (!matchesPrefix) {
            continue;
          }

          if (!parent || candidate.absolutePath.length > parent.absolutePath.length) {
            parent = candidate;
          }
        }

        if (!parent) {
          roots.push(field);
          inserted.push({ absolutePath, node: field, namespace });
          continue;
        }

        const relativePath = absolutePath.slice(parent.absolutePath.length);

        const child: MutableField = {
          ...field,
          path: relativePath,
        };

        parent.node.children ??= [];
        parent.node.children.push(child);
        inserted.push({ absolutePath, node: child, namespace });
      }

      nested.push(...roots);
    }

    return nested;
  }

  /**
   * Helper to stringify values for form fields
   */
  private stringifyField(value: any): string {
    return value ? JSON.stringify(value, null, 2) : '';
  }

  /**
   * Load configuration from JSON object into the form
   */
  private loadConfigurationFromJson(config: CredentialConfigCreate): void {
    try {
      this.patchFormFromConfig(config);

      this.snackBar.open('Configuration loaded from JSON successfully', 'OK', {
        duration: 3000,
      });
    } catch (error) {
      console.error('Error loading configuration from JSON:', error);
      this.snackBar.open('Error loading configuration from JSON', 'Close', {
        duration: 3000,
      });
    }
  }

  /** Whether the user changed settings a template replaces, as the verification config editor asks. */
  private hasEditedSettingsBeyondName(): boolean {
    // A JSON View document is patched in, which marks none of the controls dirty.
    if (this.editedInJsonView) return true;
    return Object.entries(this.form.controls).some(
      ([name, control]) => name !== 'id' && name !== 'description' && control.dirty
    );
  }

  /**
   * Load a predefined configuration
   */
  loadPredefinedConfig(configTemplate: any): void {
    if (
      this.hasEditedSettingsBeyondName() &&
      !confirm(
        `Load the template "${configTemplate.name}"? It replaces all settings except ID and Description.`
      )
    ) {
      return;
    }
    const config = structuredClone(configTemplate.config);
    // A template is a starting point: it keeps the ID and description the user entered.
    config.id = this.form.get('id')?.value || config.id;
    config.description = this.form.get('description')?.value || config.description;

    this.loadConfigurationFromJson(config);
    this.editedInJsonView = false;

    this.snackBar.open(`${configTemplate.name} template loaded successfully`, 'OK', {
      duration: 3000,
    });
  }

  /**
   * Show predefined configuration in JSON view (readonly)
   */
  previewPredefinedConfig(configTemplate: any): void {
    this.dialog.open(JsonViewDialogComponent, {
      data: {
        title: `${configTemplate.name} - Preview`,
        jsonData: configTemplate.config,
      },
      disableClose: false,
      maxWidth: '95vw',
      maxHeight: '95vh',
    });
  }
}
