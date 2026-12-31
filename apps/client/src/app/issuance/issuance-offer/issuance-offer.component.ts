import {
  inject,
  ChangeDetectorRef,
  Component,
  type ElementRef,
  Injector,
  ViewChild,
  viewChild,
  type OnInit,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  FormArray,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  UntypedFormGroup,
  Validators,
  FormsModule,
  AbstractControl,
  ValidationErrors,
} from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { distinctUntilChanged, skip, startWith } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatChipsModule } from '@angular/material/chips';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Router, RouterModule } from '@angular/router';
import {
  AttributeProviderEntity,
  CredentialConfig,
  deriveRuntimeArtifacts,
  type IssuanceConfig,
  type OfferRequestDto,
} from '@eudiplo/sdk-core';
import { IssuanceConfigService } from '../issuance-config/issuance-config.service';
import { AttributeProviderService } from '../attribute-provider/attribute-provider.service';
import { FormlyJsonschema } from '@ngx-formly/core/json-schema';
import { CredentialConfigService } from '../credential-config/credential-config.service';
import { FormlyFieldConfig, FormlyFieldProps, FormlyModule } from '@ngx-formly/core';
import { MatDividerModule } from '@angular/material/divider';
import { JsonViewDialogComponent } from '../credential-config/credential-config-create/json-view-dialog/json-view-dialog.component';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import { MatStepper, MatStepperModule } from '@angular/material/stepper';
import { STEPPER_GLOBAL_OPTIONS } from '@angular/cdk/stepper';
import { CommonModule } from '@angular/common';
import { getApiErrorMessage } from '../../utils/error-message';
import {
  CLAIM_FORMAT_MESSAGES,
  claimFormatOf,
  matchesClaimFormat,
} from '../../utils/claim-formats';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import {
  type FormSection,
  firstFieldWithError,
  showFieldsToFix,
} from '../../common/field-to-fix.util';
import { JwtService } from '../../services/jwt.service';
import { DocsLinkComponent } from '../../docs/docs-link.component';

/**
 * Custom validator to check that array has at least one element
 */
function arrayNotEmpty(control: AbstractControl): ValidationErrors | null {
  const value = control.value;
  if (!value || !Array.isArray(value) || value.length === 0) {
    return { required: true };
  }
  return null;
}

function isClaimObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The value of `control` with `claims` written over it. A value that does not have the structure of
 * its claim, as in an offer made before the config changed, becomes the only entry of a list and is
 * left out of an object.
 */
function mergeClaims(control: AbstractControl | undefined, claims: unknown): unknown {
  if (control instanceof FormArray) {
    if (claims === null || claims === undefined) return control.value;
    return structuredClone(Array.isArray(claims) ? claims : [claims]);
  }
  if (control instanceof FormGroup) {
    if (!isClaimObject(claims)) return control.value;
    const merged: Record<string, unknown> = { ...control.value };
    for (const [name, value] of Object.entries(claims)) {
      merged[name] = mergeClaims(control.controls[name], value);
    }
    return merged;
  }
  return structuredClone(claims);
}

@Component({
  selector: 'app-issuance-offer',
  imports: [
    CommonModule,
    ReactiveFormsModule,
    FormsModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatAutocompleteModule,
    MatChipsModule,
    MatCardModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatTooltipModule,
    RouterModule,
    FormlyModule,
    MatDividerModule,
    MatDialogModule,
    MatRadioModule,
    MatStepperModule,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  providers: [
    {
      provide: STEPPER_GLOBAL_OPTIONS,
      useValue: { showError: true },
    },
  ],
  templateUrl: './issuance-offer.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./issuance-offer.component.scss'],
})
export class IssuanceOfferComponent implements OnInit {
  @ViewChild('stepper') stepper!: MatStepper;
  private readonly credentialStepElement =
    viewChild<ElementRef<HTMLFormElement>>('credentialStepElement');
  private readonly configStepElement = viewChild<ElementRef<HTMLFormElement>>('configStepElement');
  private readonly pageHeading = viewChild<ElementRef<HTMLElement>>('pageHeading');
  private readonly injector = inject(Injector);
  private readonly jwtService = inject(JwtService);

  /** Only issuance:manage changes credential configs and issuer settings. */
  get canManageIssuance(): boolean {
    return this.jwtService.hasRole('issuance:manage');
  }

  // Step form groups
  flowStepForm: FormGroup;
  credentialStepForm: FormGroup;
  configStepForm: FormGroup;

  form: FormGroup;
  loading = false;
  /** Why the credential configs or the issuer settings could not be loaded. */
  loadErrorMessage = '';
  generatingOffer = false;

  formValues = new FormGroup({});
  fields: FormlyFieldConfig<FormlyFieldProps & Record<string, any>>[] = [];
  /**
   * The formly model of each credential config's claim form, by config ID. Each form has its own,
   * so claims with the same name in two credential configs do not share a value.
   */
  models: Record<string, Record<string, unknown>> = {};

  elements: {
    id: string;
    defaultClaims?: any; // Default claims from config for pre-filling
    attributeProviderId?: string; // Attribute provider ID from credential config
    claimSource: string; // 'form' or 'attributeProvider'
  }[] = [];
  credentialConfigs: CredentialConfig[] = [];
  /** Disabled credential configs: they refuse new offers, so the form leaves them out. */
  disabledCredentialConfigIds: string[] = [];
  /**
   * Configs of a recreated offer that cannot be offered again because they are disabled or
   * were deleted; the form leaves them out and names them.
   */
  unavailableOfferConfigIds: string[] = [];
  /** Text typed into the credential configuration picker to narrow the suggestions. */
  credentialConfigFilter = '';
  issuanceConfig?: IssuanceConfig;
  availableAuthServers: string[] = [];
  availableManagedAuthorizationServers: { value: string; label: string }[] = [];
  hasChainedAuthorizationServer = false;
  availableAttributeProviders: AttributeProviderEntity[] = [];
  /** The attribute providers could not be loaded, so an empty list says nothing. */
  attributeProvidersLoadFailed = false;

  // IAE status tracking for selected credential configs
  selectedConfigsIaeStatus = new Map<string, boolean>();

  // Webhook FormGroups for external AS flow (keyed by credential config id)
  externalAsWebhooks = new Map<string, FormGroup>();

  /** The flows offered as tiles in the first step, in display order. */
  readonly flowOptions = [
    {
      value: 'pre_authorized_code',
      label: 'Pre-Authorized Code',
      icon: 'flash_on',
      description:
        'Claims are provided upfront. The wallet receives the credential immediately after scanning the QR code. Best for scenarios where user identity is already verified.',
    },
    {
      value: 'authorization_code_external',
      label: 'Authorization Code (External AS)',
      icon: 'dns',
      description:
        'User authentication is handled by an external Authorization Server. The AS provides user claims after authentication.',
    },
    {
      value: 'authorization_code_iae',
      label: 'Authorization Code (IAE)',
      icon: 'verified_user',
      description:
        'User authentication is handled by the built-in Interactive Authorization Endpoint. Claims are collected through configured IAE actions.',
    },
  ] as const;

  /**
   * Returns the selected flow type
   */
  get selectedFlow(): string {
    return this.flowStepForm.get('flow')?.value || 'pre_authorized_code';
  }

  /**
   * Returns true if pre-authorized code flow is selected
   */
  get isPreAuthFlow(): boolean {
    return this.selectedFlow === 'pre_authorized_code';
  }

  /**
   * Returns true if authorization code flow with external AS is selected
   */
  get isAuthCodeExternalFlow(): boolean {
    return this.selectedFlow === 'authorization_code_external';
  }

  get hasHostedAuthorizationServers(): boolean {
    return this.availableManagedAuthorizationServers.length > 0;
  }

  /**
   * Returns true if IAE flow (auth code with built-in AS) is selected
   */
  get isIaeFlow(): boolean {
    return this.selectedFlow === 'authorization_code_iae';
  }

  /**
   * Returns true if any authorization code flow is selected (external or IAE)
   */
  get isAuthCodeFlow(): boolean {
    return this.isAuthCodeExternalFlow || this.isIaeFlow;
  }

  /**
   * Returns credentials with IAE configured
   */
  get configsWithIae(): string[] {
    const selectedIds = this.selectedCredentialConfigIds;
    return selectedIds.filter((id: string) => this.selectedConfigsIaeStatus.get(id) === true);
  }

  /**
   * Returns credential configs available for selection based on the selected flow.
   * - Pre-auth flow: Only configs WITHOUT IAE
   * - Auth-code external flow: Only configs WITHOUT IAE (external AS handles auth)
   * - IAE flow: Only configs WITH IAE (built-in AS uses IAE)
   */
  get availableCredentialConfigs(): CredentialConfig[] {
    if (this.isIaeFlow) {
      // For IAE flow, only show configs WITH IAE
      return this.credentialConfigs.filter((config) => config.iaeActions?.length);
    }
    // For pre-auth and external AS flows, only show configs WITHOUT IAE
    return this.credentialConfigs.filter((config) => !config.iaeActions?.length);
  }

  get selectedCredentialConfigIds(): string[] {
    return this.credentialStepForm.get('credentialConfigurationIds')?.value || [];
  }

  /**
   * Suggestions for the credential configuration picker: the configs available for the
   * selected flow that are not selected yet and whose ID or description contains the filter.
   */
  get filteredCredentialConfigs(): CredentialConfig[] {
    const selected = new Set(this.selectedCredentialConfigIds);
    const term = this.credentialConfigFilter.trim().toLowerCase();
    return this.availableCredentialConfigs.filter(
      (config) =>
        !selected.has(config.id) &&
        (!term ||
          config.id.toLowerCase().includes(term) ||
          !!config.description?.toLowerCase().includes(term))
    );
  }

  selectCredentialConfig(id: string, input: HTMLInputElement): void {
    const control = this.credentialStepForm.get('credentialConfigurationIds');
    if (!this.selectedCredentialConfigIds.includes(id)) {
      control?.setValue([...this.selectedCredentialConfigIds, id]);
      control?.markAsDirty();
    }
    this.clearCredentialConfigFilter(input);
  }

  /** Drops text that was typed into the picker but not turned into a selection. */
  clearCredentialConfigFilter(input: HTMLInputElement): void {
    input.value = '';
    this.credentialConfigFilter = '';
  }

  hasIae(id: string): boolean {
    return !!this.credentialConfigs.find((config) => config.id === id)?.iaeActions?.length;
  }

  removeCredentialConfig(id: string): void {
    const control = this.credentialStepForm.get('credentialConfigurationIds');
    control?.setValue(this.selectedCredentialConfigIds.filter((selected) => selected !== id));
    control?.markAsDirty();
    control?.markAsTouched();
  }

  /**
   * Returns true if there are credential configs available for the selected flow
   */
  get hasAvailableConfigs(): boolean {
    return this.availableCredentialConfigs.length > 0;
  }

  /**
   * Returns the webhook FormGroup for a specific credential config (external AS flow)
   */
  getWebhookFormGroup(configId: string): FormGroup | undefined {
    return this.externalAsWebhooks.get(configId);
  }

  /** What the attribute provider selects say when they have nothing to offer. */
  get noAttributeProviderText(): string {
    return this.attributeProvidersLoadFailed
      ? 'The attribute providers could not be loaded.'
      : 'No attribute providers configured. Create one in the Attribute Providers section.';
  }

  /** The attribute provider forms of the selected credential configurations. */
  private get selectedAttributeProviderForms(): FormGroup[] {
    return this.selectedCredentialConfigIds
      .map((id) => this.externalAsWebhooks.get(id))
      .filter((form): form is FormGroup => !!form);
  }

  constructor(
    private readonly issuanceConfigService: IssuanceConfigService,
    private readonly snackBar: MatSnackBar,
    private readonly router: Router,
    private readonly formlyJsonschema: FormlyJsonschema,
    private readonly credentialConfigService: CredentialConfigService,
    private readonly attributeProviderService: AttributeProviderService,
    private readonly dialog: MatDialog,
    private readonly cdr: ChangeDetectorRef
  ) {
    // Step 1: Flow selection
    this.flowStepForm = new FormGroup({
      flow: new FormControl('pre_authorized_code', Validators.required),
    });

    // Step 2: Credential selection
    this.credentialStepForm = new FormGroup({
      credentialConfigurationIds: new FormControl([], [arrayNotEmpty]),
    });

    // Step 3: Flow-specific configuration (claims for pre-auth, AS for auth-code)
    this.configStepForm = new FormGroup({
      claims: new FormGroup({}),
      tx_code: new FormControl(''),
      tx_code_description: new FormControl(''),
      authorization_server: new FormControl(''),
    });

    // Legacy form reference (not used with stepper, kept for backward compatibility)
    this.form = new FormGroup({});
  }

  async ngOnInit() {
    await this.load();
  }

  /** Loads the data again after a failure, then continues from the page heading. */
  async retryLoad(): Promise<void> {
    await this.load();
    if (!this.loadErrorMessage) {
      focusAfterRenderIfLost(this.injector, () => this.pageHeading()?.nativeElement);
    }
  }

  /**
   * Loads what the form is built from. Without the credential configs and the issuer
   * settings the page shows the failure instead of a form that claims there are none.
   */
  private async load(): Promise<void> {
    this.loading = true;
    this.loadErrorMessage = '';
    this.attributeProvidersLoadFailed = false;
    let configs: CredentialConfig[];
    let issuanceConfig: IssuanceConfig | undefined;
    try {
      [configs, , issuanceConfig] = await Promise.all([
        this.credentialConfigService.loadConfigurations(),
        this.attributeProviderService
          .getAll()
          .then((providers) => (this.availableAttributeProviders = providers))
          .catch(() => {
            this.availableAttributeProviders = [];
            this.attributeProvidersLoadFailed = true;
          }),
        this.issuanceConfigService.getConfig(),
      ]);
    } catch (error) {
      console.error('Error loading the issuance form:', error);
      this.loadErrorMessage = getApiErrorMessage(
        error,
        'Failed to load the credential configs and issuer settings'
      );
      this.loading = false;
      return;
    }
    this.loading = false;
    // A disabled configuration refuses new offers.
    this.disabledCredentialConfigIds = configs
      .filter((config) => config.disabled)
      .map((config) => config.id);
    await this.setUpForm(
      configs.filter((config) => !config.disabled),
      issuanceConfig
    );
  }

  /**
   * Fills the form from the loaded data and follows its changes. Runs once: Retry is
   * only offered until a load succeeds, so the subscriptions are not made twice.
   */
  private async setUpForm(
    configs: CredentialConfig[],
    issuanceConfig: IssuanceConfig | undefined
  ): Promise<void> {
    this.credentialConfigs = configs;
    this.issuanceConfig = issuanceConfig;
    this.availableAuthServers = ((issuanceConfig as any)?.authorizationServers || [])
      .filter((server: any) => server?.type === 'external' && !!server?.issuer)
      .map((server: any) => server.issuer);
    this.availableManagedAuthorizationServers = (
      (issuanceConfig as any)?.authorizationServers || []
    )
      .filter((server: any) => server?.type === 'oid4vp' && !!server?.id)
      .map((server: any) => ({
        value: server.id,
        label: server.label || server.id,
      }));
    this.hasChainedAuthorizationServer = ((issuanceConfig as any)?.authorizationServers || []).some(
      (server: any) => server?.type === 'chained' && server?.enabled !== false
    );
    this.syncAuthorizationServerControl(this.selectedFlow);

    // Check for pre-fill data from navigation state (recreate offer flow)
    // Must be done BEFORE setting up subscriptions to avoid interference
    const prefillData = history.state?.offerRequest as OfferRequestDto | undefined;
    if (prefillData) {
      await this.prefillFromOffer(prefillData);
    } else {
      // Auto-select if only one configuration is available
      if (this.credentialConfigs.length === 1) {
        this.credentialStepForm.patchValue({
          credentialConfigurationIds: [this.credentialConfigs[0].id],
        });
        await this.setClaimFormFields([this.credentialConfigs[0].id]);
      }
    }

    // Listen for credential config selection changes. The chip grid re-emits the same
    // selection on every blur, which would reset the claim step, so only react to changes.
    // Seed with the current value, as it may already be preselected or prefilled.
    const selectedIdsControl = this.credentialStepForm.get('credentialConfigurationIds')!;
    const selectedIds$ = selectedIdsControl.valueChanges.pipe(
      startWith(selectedIdsControl.value as string[]),
      distinctUntilChanged(
        (previous: string[], current: string[]) =>
          previous.length === current.length && previous.every((id, i) => id === current[i])
      ),
      skip(1)
    );
    selectedIds$.subscribe((ids) => this.setClaimFormFields(ids));

    // Reset configuration step when flow changes
    this.flowStepForm.get('flow')?.valueChanges.subscribe((flow) => {
      // Clear selected credential configs since available configs change based on flow
      this.credentialStepForm.patchValue({
        credentialConfigurationIds: [],
      });
      this.credentialConfigFilter = '';
      this.selectedConfigsIaeStatus.clear();
      this.externalAsWebhooks.clear();
      this.configStepForm.patchValue({
        authorization_server: this.getDefaultAuthServerForFlow(flow),
        tx_code: '',
      });
      this.syncAuthorizationServerControl(flow);
    });

    selectedIds$.subscribe(() => {
      this.syncAuthorizationServerControl(this.selectedFlow);
    });

    // Pre-select preferred AS if set and we're already on auth-code-external flow (and not prefilling)
    if (
      !prefillData &&
      (this.isAuthCodeExternalFlow || this.isPreAuthFlow) &&
      (this.authCodeAuthorizationServerOptions.length > 0 ||
        this.preAuthAuthorizationServerOptions.length > 0)
    ) {
      this.configStepForm.patchValue({
        authorization_server: this.getDefaultAuthServerForFlow(this.selectedFlow),
      });
    }
  }

  async setClaimFormFields(credentialConfigIds: string[]) {
    // Clean up existing form controls that are no longer selected
    const claimsGroup = this.configStepForm.get('claims') as FormGroup;
    const existingIds = Object.keys(claimsGroup.controls);

    for (const existingId of existingIds) {
      if (!credentialConfigIds.includes(existingId)) {
        claimsGroup.removeControl(existingId);
      }
    }

    // Update IAE status tracking for selected configs
    this.selectedConfigsIaeStatus.clear();
    for (const id of credentialConfigIds) {
      const config = this.credentialConfigs.find((cred) => cred.id === id);
      const hasIae = (config?.iaeActions?.length || 0) > 0;
      this.selectedConfigsIaeStatus.set(id, hasIae);
    }

    // Initialize webhook forms for external AS flow
    // Clean up removed configs
    for (const existingId of this.externalAsWebhooks.keys()) {
      if (!credentialConfigIds.includes(existingId)) {
        this.externalAsWebhooks.delete(existingId);
      }
    }
    // Add webhook forms for new configs
    for (const id of credentialConfigIds) {
      if (!this.externalAsWebhooks.has(id)) {
        const config = this.credentialConfigs.find((cred) => cred.id === id);
        const configuredProviderId = config?.attributeProviderId || '';
        const attributeProviderId =
          configuredProviderId ||
          (this.availableAttributeProviders.length === 1
            ? this.availableAttributeProviders[0].id
            : '');
        // The external authorization server only authenticates; the provider resolves the claims.
        const apGroup = new FormGroup({
          attributeProviderId: new FormControl(
            attributeProviderId,
            this.isAuthCodeExternalFlow ? Validators.required : null
          ),
        });
        this.externalAsWebhooks.set(id, apGroup);
      }
    }

    this.elements = [];
    this.fields = [];
    // Keep the models of configs that stay selected, drop the others.
    this.models = Object.fromEntries(credentialConfigIds.map((id) => [id, this.models[id] ?? {}]));

    for (const id of credentialConfigIds) {
      const config = this.credentialConfigs.find((cred) => cred.id === id);
      const runtime = config?.fields?.length ? deriveRuntimeArtifacts(config.fields as any) : null;
      const schemaForForm =
        config && runtime?.schema ? this.getSchemaForForm(config, runtime.schema as any) : null;

      // Schema is always assumed to be available (form input is always possible)
      // attributeProviderId is optional (attribute provider input is only available if configured)
      // claims are optional default values to pre-fill the form

      // Default to form input (schema is always available)
      const defaultSource = 'form';

      // Generate form fields from schema (only needed for pre-auth flow)
      if (schemaForForm) {
        const baseConfig = this.formlyJsonschema.toFieldConfig(schemaForForm as any, {
          map: (field, schema) => this.addClaimFormatCheck(this.addClaimNameLabel(field), schema),
        });
        this.fields.push(this.addGroupHeaders(baseConfig));
      } else {
        this.fields.push({} as any); // Empty field config as fallback
      }

      this.elements.push({
        id,
        defaultClaims: this.normalizeClaimsForForm(config, runtime?.claims),
        attributeProviderId: config!.attributeProviderId || undefined, // Optional attribute provider reference
        claimSource: defaultSource,
      });

      // Only add form control if source is 'form' (not webhook) and it doesn't exist yet
      if (defaultSource === 'form' && !claimsGroup.contains(id)) {
        claimsGroup.addControl(id, new UntypedFormGroup({}));
      }
    }
    // Trigger change detection after modifications
    this.cdr.detectChanges();
  }

  /**
   * Updates the claim source for a specific credential configuration
   */
  onClaimSourceChange(elementId: string, source: string) {
    const element = this.elements.find((e) => e.id === elementId);
    if (element) {
      element.claimSource = source;

      const claimsGroup = this.configStepForm.get('claims') as FormGroup;

      if (source === 'attributeProvider') {
        // Remove form control when switching to attribute provider
        if (claimsGroup.contains(elementId)) {
          claimsGroup.removeControl(elementId);
        }
        // Add form control when switching to form
      } else if (!claimsGroup.contains(elementId)) {
        claimsGroup.addControl(elementId, new UntypedFormGroup({}));
      }
    }
  }

  get allAuthorizationServerOptions(): { value: string; label: string }[] {
    return this.authCodeAuthorizationServerOptions;
  }

  get preAuthAuthorizationServerOptions(): { value: string; label: string }[] {
    return this.getAuthorizationServerOptions('pre_authorized_code');
  }

  get authCodeAuthorizationServerOptions(): { value: string; label: string }[] {
    return this.getAuthorizationServerOptions('authorization_code');
  }

  private getAuthorizationServerOptions(
    flow: 'authorization_code' | 'pre_authorized_code'
  ): { value: string; label: string }[] {
    const servers = ((this.issuanceConfig as any)?.authorizationServers ?? []) as any[];

    return (
      servers
        .filter((server) => server?.enabled !== false)
        // Only the built-in server redeems pre-authorized codes.
        .filter((server) => (server?.type === 'built-in') === (flow === 'pre_authorized_code'))
        // Only the first enabled chained server is used; the API refuses others.
        .filter(
          (server, _, enabled) =>
            server?.type !== 'chained' ||
            server === enabled.find((candidate) => candidate?.type === 'chained')
        )
        .map((server) => {
          if (server?.type === 'external' && typeof server?.issuer === 'string') {
            return {
              value: server.id,
              label: server.label || server.id,
            };
          }

          if (server?.type === 'oid4vp' && server?.id) {
            return {
              value: server.id,
              label: server.label || server.id,
            };
          }

          if (server?.type === 'chained' && server?.id) {
            return {
              value: server.id,
              label: server.label || 'Chained Authorization Server',
            };
          }

          if (server?.type === 'built-in' && server?.id) {
            return {
              value: server.id,
              label: server.label || server.id,
            };
          }

          return undefined;
        })
        .filter((option): option is { value: string; label: string } => !!option)
    );
  }

  get authCodeAuthorizationServerGroups(): {
    label: string;
    options: { value: string; label: string }[];
  }[] {
    const options = this.authCodeAuthorizationServerOptions;
    if (options.length === 0) {
      return [];
    }

    return [
      {
        label: 'Configured Authorization Servers (in priority order)',
        options,
      },
    ];
  }

  /** Whether the selected flow needs the built-in server while the issuer has none enabled. */
  get builtInServerMissing(): boolean {
    return !this.isAuthCodeExternalFlow && this.preAuthAuthorizationServerOptions.length === 0;
  }

  /**
   * Why a selected credential cannot be offered with this flow and authorization server: its
   * configuration names the servers that may authorize it (`authorizationServers`), and neither
   * the chosen server nor, without a choice, any server of the flow is one of them. Empty
   * otherwise; the API refuses such an offer.
   */
  get authorizationServerNotAllowedReason(): string {
    const chosen: string = this.configStepForm.get('authorization_server')?.value || '';
    const candidates = chosen
      ? [chosen]
      : this.authorizationServerOptionsForFlow(this.selectedFlow).map((option) => option.value);
    // The servers some flow could use: enabled, and the first of the chained ones.
    const offerable = new Set(
      [...this.preAuthAuthorizationServerOptions, ...this.authCodeAuthorizationServerOptions].map(
        (option) => option.value
      )
    );
    for (const id of this.selectedCredentialConfigIds) {
      const allowed = this.credentialConfigs.find(
        (config) => config.id === id
      )?.authorizationServers;
      if (!allowed?.length || candidates.some((server) => allowed.includes(server))) continue;
      const servers = allowed.join(' or ');
      return allowed.some((server) => offerable.has(server))
        ? `"${id}" can only be offered with the authorization server ${servers}: choose a flow and server it allows.`
        : `"${id}" can only be offered with the authorization server ${servers}, which is disabled or missing in the Issuer Settings.`;
    }
    return '';
  }

  /** The authorization servers `flow` can use; pre-authorized and IAE only the built-in one. */
  private authorizationServerOptionsForFlow(flow: string): { value: string; label: string }[] {
    return flow === 'authorization_code_external'
      ? this.authCodeAuthorizationServerOptions
      : this.preAuthAuthorizationServerOptions;
  }

  /**
   * Returns the first configured authorization server for the flow.
   */
  private getDefaultAuthServerForFlow(flow: string): string {
    return this.authorizationServerOptionsForFlow(flow)[0]?.value || '';
  }

  private syncAuthorizationServerControl(flow: string): void {
    const control = this.configStepForm.get('authorization_server');
    const options = this.authorizationServerOptionsForFlow(flow);
    const selected = control?.value;

    if (options.length === 1) {
      control?.setValue(options[0].value, { emitEvent: false });
      control?.clearValidators();
    } else if (options.length > 1) {
      if (!options.some((option) => option.value === selected)) {
        control?.setValue('', { emitEvent: false });
      }
      control?.setValidators(Validators.required);
    } else {
      control?.setValue('', { emitEvent: false });
      control?.clearValidators();
    }

    control?.updateValueAndValidity({ emitEvent: false });
  }

  isSelectedAuthorizationServerChained(): boolean {
    return this.selectedAuthorizationServer?.type === 'chained';
  }

  /**
   * Whether the backend refuses every token of the selected server because it is external and has
   * no session binding claim. The claim is read when the offer is redeemed, so it can still be set
   * after the offer is made.
   */
  get selectedServerMissesSessionBinding(): boolean {
    const server = this.selectedAuthorizationServer;
    return server?.type === 'external' && !server.sessionBinding?.claim;
  }

  private get selectedAuthorizationServer(): any {
    const id = this.configStepForm.get('authorization_server')?.value;
    if (!id) return undefined;
    const servers = ((this.issuanceConfig as any)?.authorizationServers ?? []) as any[];
    return servers.find((server) => server?.id === id);
  }

  getForm(id: string) {
    return this.configStepForm.get(`claims.${id}`) as UntypedFormGroup;
  }

  private formatGroupLabel(field: FormlyFieldConfig): string {
    const props = (field.props ?? {}) as Record<string, any>;
    const explicit = props['label'] || props['title'];
    if (typeof explicit === 'string' && explicit.trim().length > 0) {
      return explicit;
    }

    const key = Array.isArray(field.key) ? field.key.at(-1) : field.key;
    const raw = key == null ? '' : String(key);

    return raw
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, (char) => char.toUpperCase());
  }

  private escapeHtml(value: string): string {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  /**
   * The derived schema only has a title for claims with display labels. Fall back
   * to the claim name so every input has a visible label and an accessible name.
   * Objects and arrays get their header from addGroupHeaders instead.
   */
  private addClaimNameLabel(field: FormlyFieldConfig): FormlyFieldConfig {
    const isLeaf = !field.fieldGroup && !field.fieldArray;
    const key = Array.isArray(field.key) ? field.key.at(-1) : field.key;
    if (isLeaf && key != null && !field.props?.label) {
      field.props ??= {};
      field.props.label = String(key);
    }
    return field;
  }

  /**
   * A claim with a format says what to enter and is checked as issuance checks it, since
   * formly ignores the JSON schema `format`.
   */
  private addClaimFormatCheck(field: FormlyFieldConfig, schema: unknown): FormlyFieldConfig {
    const format = claimFormatOf(schema);
    if (!format || field.fieldGroup || field.fieldArray) return field;
    field.props ??= {};
    const hint = CLAIM_FORMAT_MESSAGES[format];
    field.props.description = field.props.description ? `${field.props.description} ${hint}` : hint;
    field.validators = {
      ...field.validators,
      claimFormat: {
        expression: (control: AbstractControl) => matchesClaimFormat(format, control.value),
        message: () => CLAIM_FORMAT_MESSAGES[format],
      },
    };
    return field;
  }

  private addGroupHeaders(field: FormlyFieldConfig, level = 0): FormlyFieldConfig {
    const group = field.fieldGroup?.map((child) => this.addGroupHeaders(child, level + 1));
    const updated: FormlyFieldConfig = {
      ...field,
      fieldGroup: group,
    };

    const hasChildren = Array.isArray(updated.fieldGroup) && updated.fieldGroup.length > 0;
    const hasKey = updated.key !== undefined && updated.key !== null;
    const type = typeof updated.type === 'string' ? updated.type : '';
    const isContainer = type === 'object' || type === 'array' || hasChildren;

    if (!hasChildren || !hasKey || !isContainer) {
      return updated;
    }

    const label = this.formatGroupLabel(updated);
    if (!label) {
      return updated;
    }

    const safeLabel = this.escapeHtml(label);
    const nextLevel = Math.min(level + 1, 3);

    return {
      ...updated,
      className: [updated.className, `claim-group claim-group-level-${nextLevel}`]
        .filter(Boolean)
        .join(' '),
      fieldGroup: [
        {
          type: 'template',
          template: `<div class="claim-group-header claim-group-header-level-${nextLevel}">${safeLabel}</div>`,
        },
        ...(updated.fieldGroup || []),
      ],
    };
  }

  private isMdocConfig(config: CredentialConfig | undefined): boolean {
    return config?.config?.format === 'mso_mdoc';
  }

  private getMdocNamespace(config: CredentialConfig | undefined): string | undefined {
    if (!this.isMdocConfig(config)) {
      return undefined;
    }

    const firstField = config?.fields?.find(
      (field) => Array.isArray(field.path) && field.path.length > 0
    );
    return firstField?.path?.[0] ? String(firstField.path[0]) : undefined;
  }

  private getSchemaForForm(
    config: CredentialConfig,
    schema: Record<string, any>
  ): Record<string, any> {
    const namespace = this.getMdocNamespace(config);
    const propertyNames = Object.keys(schema?.['properties'] ?? {});

    if (
      namespace &&
      schema?.['type'] === 'object' &&
      propertyNames.length === 1 &&
      propertyNames[0] === namespace
    ) {
      const namespaceSchema = schema['properties']?.[namespace];
      if (
        namespaceSchema &&
        typeof namespaceSchema === 'object' &&
        !Array.isArray(namespaceSchema)
      ) {
        return namespaceSchema;
      }
    }

    return schema;
  }

  private normalizeClaimsForForm(config: CredentialConfig | undefined, claims: unknown): unknown {
    const namespace = this.getMdocNamespace(config);
    if (!namespace || !claims || typeof claims !== 'object' || Array.isArray(claims)) {
      return claims;
    }

    const namespacedClaims = claims as Record<string, unknown>;
    const nestedClaims = namespacedClaims[namespace];
    if (nestedClaims && typeof nestedClaims === 'object' && !Array.isArray(nestedClaims)) {
      return nestedClaims;
    }

    return claims;
  }

  private normalizeClaimsForSubmission(
    config: CredentialConfig | undefined,
    claims: unknown
  ): unknown {
    const namespace = this.getMdocNamespace(config);
    if (!namespace || !claims || typeof claims !== 'object' || Array.isArray(claims)) {
      return claims;
    }

    const claimObject = claims as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(claimObject, namespace)) {
      return claims;
    }

    return {
      [namespace]: claims,
    };
  }

  /**
   * Why Next on the credential step cannot be used, for its tooltip; empty while it can. A
   * missing selection is no such reason, as long as there is something to select.
   */
  get credentialStepUnavailableReason(): string {
    return this.credentialStepForm.invalid && this.availableCredentialConfigs.length === 0
      ? 'No credential config can be selected for this flow.'
      : '';
  }

  /** Moves on to the last step, or says what keeps the credential step from being complete. */
  nextFromCredentialStep(): void {
    // `disabledInteractive` keeps Next clickable while it looks disabled.
    if (this.credentialStepUnavailableReason) return;
    if (this.credentialStepForm.invalid) {
      this.showStepFieldsToFix(
        this.credentialStepForm,
        () => this.credentialStepElement()?.nativeElement
      );
      return;
    }
    this.stepper.next();
  }

  /**
   * Why Generate Offer cannot be used now, for its tooltip; empty while it can. Missing or
   * invalid fields are no such reason: generating says which ones to fix.
   */
  get generateUnavailableReason(): string {
    if (this.generatingOffer) return 'Generating the offer…';
    if (this.builtInServerMissing) return 'The built-in authorization server is not enabled.';
    if (this.authorizationServerNotAllowedReason) return this.authorizationServerNotAllowedReason;
    if (!this.isAuthCodeExternalFlow) return '';
    if (this.authCodeAuthorizationServerOptions.length === 0) {
      return 'No authorization server is configured for this flow.';
    }
    // A provider that the credential configuration names needs no choice.
    const providerMissing = this.selectedAttributeProviderForms.some((form) => form.invalid);
    if (providerMissing && this.availableAttributeProviders.length === 0) {
      return this.attributeProvidersLoadFailed
        ? 'The attribute providers could not be loaded.'
        : 'No attribute provider is configured.';
    }
    return '';
  }

  /**
   * Marks the fields of a step's form touched, names the sections that hold errors and moves
   * focus to the first one, including fields formly or a `[formControl]` binds. A claim list
   * that must not be empty has no field to focus, so its Add button takes the focus.
   */
  private showStepFieldsToFix(
    form: FormGroup,
    container: () => HTMLElement | undefined,
    sections?: FormSection[]
  ): void {
    showFieldsToFix(form, {
      snackBar: this.snackBar,
      injector: this.injector,
      container,
      field: () => firstFieldWithError(container()),
      fallback: () =>
        container()
          ?.querySelector('app-array-type [role="alert"]')
          ?.closest('app-array-type')
          ?.querySelector<HTMLElement>('button'),
      sections,
    });
  }

  /** The parts of the last step, by the names the page gives them. */
  private get configStepSections(): FormSection[] {
    const claims = this.configStepForm.get('claims');
    return [
      { name: 'Authorization Server', controls: [this.configStepForm.get('authorization_server')] },
      ...this.selectedCredentialConfigIds.map((id) => ({
        name: id,
        controls: [claims?.get(id), this.externalAsWebhooks.get(id)],
      })),
    ];
  }

  async onSubmit(): Promise<void> {
    // `disabledInteractive` keeps Generate Offer clickable while it looks disabled.
    if (this.generateUnavailableReason) return;
    this.syncAuthorizationServerControl(this.selectedFlow);
    if (this.credentialStepForm.invalid) {
      // A prefilled offer opens on the last step, even when it names no credential.
      this.stepper.selectedIndex = 1;
      this.showStepFieldsToFix(
        this.credentialStepForm,
        () => this.credentialStepElement()?.nativeElement
      );
      return;
    }
    const providerForms = this.selectedAttributeProviderForms;
    if (this.configStepForm.invalid || providerForms.some((form) => form.invalid)) {
      // The provider forms are not part of the step's form.
      providerForms.forEach((form) => form.markAllAsTouched());
      this.showStepFieldsToFix(
        this.configStepForm,
        () => this.configStepElement()?.nativeElement,
        this.configStepSections
      );
      return;
    }

    this.generatingOffer = true;

    try {
      const flowSelection = this.flowStepForm.get('flow')?.value;
      const credentialConfigurationIds = this.credentialStepForm.get(
        'credentialConfigurationIds'
      )?.value;
      const configValue = this.configStepForm.value;

      // Map flow selection to actual flow type
      const flow =
        flowSelection === 'pre_authorized_code' ? 'pre_authorized_code' : 'authorization_code';

      // Build credentialClaims for pre-authorized code flow and external AS flow
      let credentialClaims: any = undefined;
      if (flowSelection === 'pre_authorized_code') {
        credentialClaims = {};
        for (const element of this.elements) {
          const config = this.credentialConfigs.find((cred) => cred.id === element.id);
          if (element.claimSource === 'form') {
            credentialClaims[element.id] = {
              type: 'inline',
              claims: this.normalizeClaimsForSubmission(config, configValue.claims[element.id]),
            };
          } else if (element.claimSource === 'attributeProvider') {
            credentialClaims[element.id] = {
              type: 'attributeProvider',
              attributeProviderId: element.attributeProviderId,
            };
          }
        }
      } else if (
        flowSelection === 'authorization_code_external' ||
        flowSelection === 'authorization_code_iae'
      ) {
        // For external AS and IAE flows, include attribute provider reference for each credential (if configured)
        credentialClaims = {};
        for (const configId of credentialConfigurationIds) {
          const webhookForm = this.externalAsWebhooks.get(configId);
          const apId = webhookForm?.get('attributeProviderId')?.value;
          if (apId) {
            credentialClaims[configId] = {
              type: 'attributeProvider',
              attributeProviderId: apId,
            };
          }
        }
      }

      const authorizationServer = configValue.authorization_server || undefined;

      const offerRequest: OfferRequestDto = {
        flow: flow || 'pre_authorized_code',
        response_type: 'uri',
        credentialConfigurationIds,
        credentialClaims:
          credentialClaims && Object.keys(credentialClaims).length > 0
            ? credentialClaims
            : undefined,
        ...(flowSelection === 'pre_authorized_code' && configValue.tx_code
          ? {
              tx_code: configValue.tx_code,
              ...(configValue.tx_code_description
                ? { tx_code_description: configValue.tx_code_description }
                : {}),
            }
          : {}),
        ...(authorizationServer ? { authorization_server: authorizationServer } : {}),
      };

      const result = await this.issuanceConfigService.getOffer(offerRequest);
      const offerResult = result || null;

      this.snackBar.open(
        'Offer generated successfully! Redirecting to session details...',
        'Close',
        {
          duration: 2000,
          panelClass: ['success-snackbar'],
        }
      );

      // Redirect to session details page with QR code and polling enabled
      this.router.navigate(['/session-management', offerResult!.session]);
    } catch (error: unknown) {
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, 'Failed to generate offer'),
        'Close',
        { panelClass: ['error-snackbar'] }
      );
    } finally {
      this.generatingOffer = false;
    }
  }

  addPreConfigured(form: any) {
    this.setClaims(form.id, form.defaultClaims);
  }

  /**
   * Writes `claims` over the claims entered for one credential config. Formly creates the rows of a
   * list from the model only: patching the form alone leaves a list without rows empty.
   */
  private setClaims(id: string, claims: unknown): void {
    const form = this.getForm(id);
    if (!form || !isClaimObject(claims)) return;

    const merged = mergeClaims(form, claims) as Record<string, unknown>;
    this.models = { ...this.models, [id]: merged };
    this.cdr.detectChanges();
    form.patchValue(merged);
  }

  /** Opens the claims of one credential config as JSON and writes the edited JSON back to it. */
  importClaims(element: { id: string }) {
    const claims = this.getForm(element.id);
    if (!claims) return;

    const dialogRef = this.dialog.open(JsonViewDialogComponent, {
      data: {
        title: `Claims JSON: ${element.id}`,
        jsonData: claims.value,
        readonly: false,
      },
      disableClose: true,
      minWidth: '60vw',
      maxWidth: '95vw',
      maxHeight: '95vh',
    });

    dialogRef.afterClosed().subscribe((result) => {
      if (result) {
        this.setClaims(element.id, result);
      }
    });
  }

  resetForm(): void {
    this.flowStepForm.reset({ flow: 'pre_authorized_code' });
    this.credentialStepForm.reset({ credentialConfigurationIds: [] });
    this.configStepForm.reset({ tx_code: '', authorization_server: '' });
    this.elements = [];
    this.fields = [];
    this.models = {};
    this.selectedConfigsIaeStatus.clear();
    if (this.stepper) {
      this.stepper.reset();
    }
  }

  /**
   * Pre-fill the form from an existing offer request (recreate offer flow).
   * This method is called before valueChanges subscriptions are set up,
   * so we need to manually trigger form field setup.
   */
  private async prefillFromOffer(offer: OfferRequestDto): Promise<void> {
    // Configs are already loaded in ngOnInit before this is called

    // Determine the correct flow type for the form
    // The stored offer only has 'authorization_code' or 'pre_authorized_code',
    // but the form distinguishes between 'authorization_code_external' and 'authorization_code_iae'
    let formFlow: string = offer.flow || 'pre_authorized_code';
    if (offer.flow === 'authorization_code') {
      // Check if any selected credential configs have IAE configured
      const hasIae = offer.credentialConfigurationIds?.some((id) => {
        const config = this.credentialConfigs.find((c) => c.id === id);
        return (config?.iaeActions?.length || 0) > 0;
      });

      // Configs with IAE used the built-in server, which may be gone or renamed since, unless the
      // offer names another server. That one need not be selectable any more: the user then
      // chooses the login, instead of getting the steps of the built-in server.
      const servers = ((this.issuanceConfig as any)?.authorizationServers ?? []) as any[];
      const usesOtherServer = servers.some(
        (server) => server?.type !== 'built-in' && server?.id === offer.authorization_server
      );
      if (hasIae && !usesOtherServer) {
        formFlow = 'authorization_code_iae';
      } else {
        formFlow = 'authorization_code_external';
      }
    }

    // Set flow (triggers no subscription since we haven't set them up yet)
    this.flowStepForm.patchValue({
      flow: formFlow,
    });

    // Set credential configuration IDs; disabled or deleted ones cannot be offered again.
    const offeredIds = offer.credentialConfigurationIds || [];
    const offerableIds = offeredIds.filter((id) =>
      this.credentialConfigs.some((config) => config.id === id)
    );
    this.unavailableOfferConfigIds = offeredIds.filter((id) => !offerableIds.includes(id));
    this.credentialStepForm.patchValue({
      credentialConfigurationIds: offerableIds,
    });

    // Manually set up claim form fields (normally done by valueChanges subscription)
    await this.setClaimFormFields(offerableIds);

    // Set config step values
    this.configStepForm.patchValue({
      tx_code: offer.tx_code || '',
      tx_code_description: offer.tx_code_description || '',
      authorization_server:
        offer.authorization_server || this.getDefaultAuthServerForFlow(formFlow),
    });
    this.syncAuthorizationServerControl(formFlow);

    // Pre-fill claims for pre-auth flow
    if (offer.credentialClaims && formFlow === 'pre_authorized_code') {
      for (const [credId, claimData] of Object.entries(offer.credentialClaims)) {
        const element = this.elements.find((e) => e.id === credId);
        if (element && claimData && typeof claimData === 'object') {
          if ('type' in claimData && claimData.type === 'inline' && 'claims' in claimData) {
            element.claimSource = 'form';
            const config = this.credentialConfigs.find((cred) => cred.id === credId);
            this.setClaims(credId, this.normalizeClaimsForForm(config, claimData.claims));
          } else if ('type' in claimData && claimData.type === 'attributeProvider') {
            element.claimSource = 'attributeProvider';
          }
        }
      }
    }

    // Pre-fill attribute provider for auth code flows
    if (
      offer.credentialClaims &&
      (formFlow === 'authorization_code_external' || formFlow === 'authorization_code_iae')
    ) {
      for (const [credId, claimData] of Object.entries(offer.credentialClaims)) {
        if (
          claimData &&
          typeof claimData === 'object' &&
          'type' in claimData &&
          claimData.type === 'attributeProvider' &&
          'attributeProviderId' in claimData
        ) {
          const webhookForm = this.externalAsWebhooks.get(credId);
          if (webhookForm) {
            webhookForm.patchValue({
              attributeProviderId: claimData.attributeProviderId,
            });
          }
        }
      }
    }

    this.cdr.detectChanges();

    // Jump stepper to the last step — by the time prefillFromOffer runs
    // (after awaiting data loads), the view is already initialized
    if (this.stepper) {
      this.stepper.steps.forEach((step, index) => {
        if (index < this.stepper.steps.length - 1) {
          step.completed = true;
          step.interacted = true;
        }
      });
      this.stepper.selectedIndex = this.stepper.steps.length - 1;
      this.cdr.detectChanges();
    }

    this.snackBar.open('Form pre-filled from previous offer', 'Close', { duration: 2000 });
  }
}
