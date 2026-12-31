import {
  DEFAULT_LANGUAGE,
  firstUnusedLanguage,
  languageOptionsWith,
} from '../../../utils/language-options';
import {
  Component,
  type OnInit,
  ChangeDetectionStrategy,
  ElementRef,
  HostListener,
  Injector,
  QueryList,
  inject,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { merge } from 'rxjs';
import { ApiKeyValueFieldsComponent } from '../../../common/api-key-value-fields.component';
import type { ApiKeyValue } from '../../../common/auth-display.util';
import type { SecretField } from '../../../secrets/secret-form';
import { SecretPicker } from '../../../secrets/secret-picker';

/** The field a secret lists in its `uses` to be named as an upstream client secret. */
const UPSTREAM_CLIENT_SECRET_FIELD: SecretField =
  'IssuanceConfig:authorizationServers.*.upstream.clientSecret';

/** How the API returns a stored value, which an update that sends it back keeps. */
const REDACTED = '<redacted>';
import {
  FormArray,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
  FormBuilder,
  AbstractControl,
  ValidationErrors,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatChipsModule } from '@angular/material/chips';
import { MatDividerModule } from '@angular/material/divider';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import {
  IssuanceConfig,
  TrustList,
  trustListControllerGetAllTrustLists,
  UpdateIssuanceDto,
  WalletProviderTrustListRefDto,
} from '@eudiplo/sdk-core';
import {
  defaultAccessTokenLifetimeSeconds,
  IssuanceConfigService,
  sealedRefreshTokenClaims,
  statusCheckModeLabel,
  statusCheckModeOverride,
  type WalletAttestationStatusCheckMode,
} from '../issuance-config.service';
import { issuanceConfigSchema } from '../../../utils/schemas';
import { issuanceSettingsNotInForm } from '../../../config-portability/settings-not-in-form';
import {
  JsonViewDialogComponent,
  type JsonViewDialogData,
} from '../../credential-config/credential-config-create/json-view-dialog/json-view-dialog.component';
import { MatDialog } from '@angular/material/dialog';
import { MatSlideToggle, MatSlideToggleModule } from '@angular/material/slide-toggle';
import { ImageFieldComponent } from '../../../utils/image-field/image-field.component';
import { MatCardModule } from '@angular/material/card';
import { PresentationManagementService } from '../../../presentation/presentation-config/presentation-management.service';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../../config-portability/config-ownership-notice.component';
import { asSentence, getApiErrorMessage } from '../../../utils/error-message';
import { openErrorSnackBar } from '../../../utils/error-snackbar';
import { CertificateInputComponent } from '../../../utils/certificate-input/certificate-input.component';
import { certificateBase64, certificateValidator } from '../../../utils/certificate-validator';
import {
  KEY_ADMIN_ROLE,
  KEY_CREATE_LOCKED_MESSAGE,
  KeyChainService,
} from '../../../key-management/key-chain.service';
import { FrontendConfigService } from '../../../services/frontend-config.service';
import { JwtService } from '../../../services/jwt.service';
import { ApiService } from '../../../core';
import { entityIdUrl } from '../../../utils/public-url';
import { httpUrlValidator } from '../../../utils/http-url-validator';
import { focusAfterRenderIfLost, focusRowAfterRemoval } from '../../../common/focus-if-lost.util';
import { jsonViewUnavailableReason } from '../../../common/json-view';
import { LoadErrorComponent } from '../../../common/load-error.component';
import { fromFormQueryParams } from '../../../common/return-to-form';
import { FederationTrustAnchorSelectComponent } from '../../../federation-trust-anchor/federation-trust-anchor-select/federation-trust-anchor-select.component';
import {
  entityConfigurationUri,
  type FederationTrustAnchor,
  FederationTrustAnchorService,
} from '../../../federation-trust-anchor/federation-trust-anchor.service';
import { issuanceConfigTrustAnchorIds } from '../../../federation-trust-anchor/federation-trust-anchor-reference';
import type { PageWithUnsavedChanges } from '../../../services/unsaved-changes.service';
import { DocsLinkComponent } from '../../../docs/docs-link.component';
import { CredentialConfigService } from '../../credential-config/credential-config.service';

/** A managed list of this tenant, or an external list given by URL and signer certificate. */
type WalletProviderTrustListMode = 'managed' | 'external';

/** The claim a new external server starts with, named after the offer parameter it has to hold. */
const DEFAULT_SESSION_BINDING_CLAIM = 'issuer_state';

/** A stored wallet provider trust list entry; older entries may hold the JWK as a JSON string. */
type WalletProviderTrustListEntry = Omit<WalletProviderTrustListRefDto, 'verifierKey' | 'url'> & {
  url?: string;
  verifierKey?: Record<string, unknown> | string;
};

@Component({
  selector: 'app-issuance-config-create',
  imports: [
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatDividerModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatTabsModule,
    MatCheckboxModule,
    MatChipsModule,
    MatExpansionModule,
    MatTooltipModule,
    ReactiveFormsModule,
    NgTemplateOutlet,
    RouterModule,
    MatSlideToggleModule,
    MatSlideToggle,
    ImageFieldComponent,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    FederationTrustAnchorSelectComponent,
    CertificateInputComponent,
    LoadErrorComponent,
    ApiKeyValueFieldsComponent,
    DocsLinkComponent,
  ],
  templateUrl: './issuance-config-create.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './issuance-config-create.component.scss',
})
export class IssuanceConfigCreateComponent implements OnInit, PageWithUnsavedChanges {
  /** Only keys:manage creates key chains, so only it gets the links to create a missing one. */
  get canCreateKeyChains(): boolean {
    return this.jwtService.hasRole(KEY_ADMIN_ROLE);
  }

  readonly keyCreateLockedMessage = KEY_CREATE_LOCKED_MESSAGE;

  readonly languageOptionsWith = languageOptionsWith;

  private trustListVerifierValidator(control: AbstractControl): ValidationErrors | null {
    const value = control.value as {
      mode?: WalletProviderTrustListMode;
      trustListId?: string;
      url?: string;
      verifierCertificate?: string;
      legacyVerifierKey?: unknown;
      legacyVerifierKeyPem?: unknown;
    };

    if (value?.mode === 'managed') {
      return value.trustListId?.trim() ? null : { missingTrustList: true };
    }
    if (!value?.url?.trim()) return { missingUrl: true };
    if (value.verifierCertificate?.trim()) return null;
    // Entries saved before only certificates were accepted keep their public key until replaced.
    return value.legacyVerifierKey || value.legacyVerifierKeyPem ? null : { missingVerifier: true };
  }

  /**
   * Form group for one wallet provider trust list. The list signer is given as
   * an X.509 certificate (PEM or Base64 DER); a public key stored on an
   * existing entry is carried along unchanged until a certificate replaces it.
   */
  private createWalletProviderTrustListGroup(
    entry?: WalletProviderTrustListEntry,
    mode: WalletProviderTrustListMode = entry?.trustListId?.trim() ? 'managed' : 'external'
  ): FormGroup {
    let legacyVerifierKey: Record<string, unknown> | null = null;
    if (entry?.verifierKey && typeof entry.verifierKey === 'object') {
      legacyVerifierKey = entry.verifierKey;
    } else if (typeof entry?.verifierKey === 'string' && entry.verifierKey.trim()) {
      try {
        legacyVerifierKey = JSON.parse(entry.verifierKey) as Record<string, unknown>;
      } catch {
        legacyVerifierKey = null;
      }
    }
    return this.fb.group(
      {
        mode: [mode],
        trustListId: [entry?.trustListId ?? ''],
        url: [entry?.url ?? ''],
        verifierCertificate: [
          typeof entry?.verifierX509Der === 'string' ? entry.verifierX509Der : '',
          [certificateValidator],
        ],
        legacyVerifierKey: [legacyVerifierKey],
        legacyVerifierKeyPem: [
          typeof entry?.verifierKeyPem === 'string' && entry.verifierKeyPem.trim()
            ? entry.verifierKeyPem
            : null,
        ],
        storedVerifierX509Der: [
          typeof entry?.verifierX509Der === 'string' ? entry.verifierX509Der : null,
        ],
      },
      {
        validators: [this.trustListVerifierValidator.bind(this)],
      }
    );
  }

  /**
   * Names the public key a stored trust list entry pins ("JWK", "PEM" or
   * both), or null when there is none or a different certificate replaces it on save.
   */
  pinnedPublicKey(trustList: AbstractControl): string | null {
    const { verifierCertificate, storedVerifierX509Der, legacyVerifierKey, legacyVerifierKeyPem } =
      trustList.value;
    const kinds = [legacyVerifierKey && 'JWK', legacyVerifierKeyPem && 'PEM'].filter(Boolean);
    if (!kinds.length) return null;
    return IssuanceConfigCreateComponent.newCertificate(verifierCertificate, storedVerifierX509Der)
      ? null
      : kinds.join(' and ');
  }

  /**
   * The entered certificate as Base64 DER when it differs from the stored one,
   * so it replaces any stored public key on save; otherwise undefined.
   */
  private static newCertificate(entered: unknown, stored: unknown): string | undefined {
    const certificate =
      typeof entered === 'string' && entered.trim() ? certificateBase64(entered) : undefined;
    const previous = typeof stored === 'string' ? certificateBase64(stored) : undefined;
    return certificate !== previous ? certificate : undefined;
  }

  private createWalletProviderTrustListArray(entries?: any[]): FormArray {
    const trustLists = this.fb.array<FormGroup>([]);
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        trustLists.push(
          this.createWalletProviderTrustListGroup(
            typeof entry === 'string' ? { url: entry } : entry
          )
        );
      }
    }
    return trustLists;
  }

  private createAuthorizationServerWalletAttestationControls(value?: any) {
    const trustLists = this.createWalletProviderTrustListArray(value?.walletProviderTrustLists);
    const inherit = new FormControl(
      value?.inheritWalletProviderTrustLists ?? value?.walletProviderTrustLists == null
    );
    const updateTrustListValidation = () => {
      if (inherit.value) {
        trustLists.disable({ emitEvent: false });
      } else {
        trustLists.enable({ emitEvent: false });
      }
    };
    updateTrustListValidation();
    inherit.valueChanges.subscribe(updateTrustListValidation);
    return {
      walletAttestationRequired: new FormControl(value?.walletAttestationRequired ?? 'inherit'),
      walletAttestationStatusCheckMode: new FormControl<
        WalletAttestationStatusCheckMode | 'inherit'
      >(value?.walletAttestationStatusCheckMode ?? 'inherit'),
      inheritWalletProviderTrustLists: inherit,
      walletProviderTrustLists: trustLists,
    };
  }

  private buildWalletProviderTrustLists(value: any[] | undefined): any[] {
    return value?.length
      ? value
          .map((entry: any) => {
            if (entry?.mode !== 'external' && entry?.trustListId?.trim()) {
              return { trustListId: entry.trustListId.trim() };
            }
            const url = entry?.url?.trim() || undefined;
            const certificate =
              typeof entry?.verifierCertificate === 'string' && entry.verifierCertificate.trim()
                ? certificateBase64(entry.verifierCertificate)
                : undefined;
            // A new certificate replaces any stored public key; otherwise the entry is kept as loaded.
            if (
              IssuanceConfigCreateComponent.newCertificate(
                entry?.verifierCertificate,
                entry?.storedVerifierX509Der
              )
            ) {
              return { url, verifierX509Der: certificate };
            }
            return {
              url,
              verifierKey: entry?.legacyVerifierKey ?? undefined,
              verifierKeyPem: entry?.legacyVerifierKeyPem?.trim() || undefined,
              verifierX509Der: certificate,
            };
          })
          .filter((entry: any) => !!entry.trustListId || !!entry.url)
      : [];
  }

  guidedMode = false;
  activeStep = 0;
  furthestStep = 0;
  stepError = '';
  loadingConfig = true;
  loadError = '';
  trustLists: TrustList[] = [];
  trustListsLoading = false;
  trustListsLoaded = false;
  trustListsError = '';
  readonly stepNames = ['Identity', 'Wallet access', 'Trust', 'Review'];
  expandedSections = new Set<string>();
  expandedServers = new Set<AbstractControl>();

  toggleGuidedMode(): void {
    this.guidedMode = !this.guidedMode;
    this.activeStep = 0;
    this.furthestStep = 0;
    this.stepError = '';
  }

  private validateStep(step: number): boolean {
    let error = '';
    const controls =
      step === 0
        ? ['display']
        : step === 1
          ? [
              'authorizationServers',
              'batchSize',
              'dPopRequired',
              'credentialResponseEncryption',
              'credentialRequestEncryption',
              'notificationEndpointEnabled',
            ]
          : [
              'txCodeMaxAttempts',
              'walletAttestationRequired',
              'walletAttestationStatusCheckMode',
              'walletProviderTrustLists',
              'federation',
              'registrationCertificate',
            ];
    if (step === 0 && !this.displays.length) error = 'Add an issuer name and language.';
    if (step === 1) {
      const servers = this.authorizationServers.controls;
      if (!servers.some((server) => server.get('enabled')?.value !== false))
        error = 'Add at least one enabled authorization server.';
      const ids = servers.map((server) => `${server.get('id')?.value || ''}`.trim());
      if (ids.some((id) => !id)) error = 'Enter an ID for every authorization server.';
      if (ids.some((id) => ['built-in', 'chained-as'].includes(id)))
        error = 'The IDs built-in and chained-as are reserved. Choose another server ID.';
      if (new Set(ids).size !== ids.length) error = 'Authorization server IDs must be unique.';
      for (const server of servers) {
        const value = server.value;
        if (value.enabled === false) continue;
        if (value.type === 'oid4vp' && !value.oid4vp?.presentationConfigId)
          error = 'Choose a verification config for each hosted presentation flow.';
        if (
          value.type === 'chained' &&
          (!value.chained?.issuer?.trim() || !value.chained?.clientId?.trim())
        )
          error = 'Enter an upstream issuer and client ID for each chained authorization server.';
        // A named secret is checked against the list, which is still on its way.
        if (
          value.type === 'chained' &&
          value.chained?.clientSecretSource === 'secret' &&
          this.secretPicker.loading
        )
          error = 'The secrets are still loading. Try again once they are there.';
      }
    }
    if (step === 2) {
      if (this.federationEnabled && !this.trustAnchors.length)
        error = 'Add a trust anchor or turn off OpenID Federation.';
      else if (this.federationEnabled && this.newUnregisteredTrustAnchors.length)
        error = `Register ${this.newUnregisteredTrustAnchors.join(', ')} as a federation trust anchor first, or choose a registered one.`;
      if (
        this.registrationCertificateEnabled &&
        !this.registrationCertificate.get('jwt')?.value?.trim()
      )
        error =
          'Paste a registration certificate JWT, or turn the registration certificate off and, after saving, request one on the Registration Certificate tab of Issuer Settings (needs the registrar:manage role).';
    }
    const invalid = controls.filter((name) => this.form.get(name)?.invalid);
    if (!error && !invalid.length) {
      this.stepError = '';
      return true;
    }
    controls.forEach((name) => this.form.get(name)?.markAllAsTouched());
    if (step === 1) {
      this.expandedSections.add('behavior');
      this.authorizationServers.controls.forEach((server) => this.expandedServers.add(server));
    }
    if (step === 2)
      ['wallet', 'federation', 'registration'].forEach((key) => this.expandedSections.add(key));
    this.activeStep = step;
    this.furthestStep = Math.max(this.furthestStep, step);
    this.stepError = error || `Check the highlighted fields in ${this.stepNames[step]}.`;
    return false;
  }

  nextStep(): void {
    if (this.loading || this.loadingConfig || !this.validateStep(this.activeStep)) return;
    if (this.activeStep === 2)
      for (let step = 0; step < 2; step++) if (!this.validateStep(step)) return;
    this.activeStep = Math.min(3, this.activeStep + 1);
    this.furthestStep = Math.max(this.furthestStep, this.activeStep);
  }

  previousStep(): void {
    // Back waits for a running save, like Save, and stays focusable while it does.
    if (this.loading) return;
    this.activeStep = Math.max(0, this.activeStep - 1);
    this.stepError = '';
  }

  submitSettings(): void {
    if (this.guidedMode && this.activeStep < 3) this.nextStep();
    else this.onSubmit();
  }

  onInputEnter(event: Event): void {
    const key = event as KeyboardEvent;
    if (key.isComposing || key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) return;
    key.preventDefault();
    key.stopPropagation();
    this.submitSettings();
  }

  /** The issuer default an authorization server inherits, for the "Use issuer default" option. */
  get issuerStatusCheckModeLabel(): string {
    return statusCheckModeLabel(this.form.get('walletAttestationStatusCheckMode')?.value);
  }

  get behaviorSummary(): string {
    const value = this.form.value;
    return `Batch size: ${value.batchSize} · DPoP: ${value.dPopRequired ? 'Required' : 'Optional'} · Request encryption: ${value.credentialRequestEncryption ? 'Required' : 'Off'} · Response encryption: ${value.credentialResponseEncryption ? 'Advertised' : 'Off'} · Notifications: ${value.notificationEndpointEnabled ? 'On' : 'Off'}`;
  }

  get trustSummary(): string {
    return `Wallet attestation default: ${this.form.get('walletAttestationRequired')?.value ? 'Required' : 'Optional'} · Attestation status check: ${this.issuerStatusCheckModeLabel}${this.form.get('walletAttestationStatusCheckMode')?.value === 'disabled' ? ' (revoked attestations accepted)' : ''} · Wallet provider trust lists: ${this.walletProviderTrustLists.length} · Federation: ${this.federationEnabled ? 'On' : 'Off'} · Registration certificate: ${this.registrationCertificateEnabled ? 'On' : 'Off'} · PIN attempt limit: ${this.form.get('txCodeMaxAttempts')?.value ?? 5}`;
  }

  public form: FormGroup;
  public loading = false;
  public availablePresentationConfigIds: string[] = [];
  private readonly federationModes = ['federation-only', 'hybrid'] as const;

  /**
   * Entity configuration settings of the loaded federation block that this
   * form does not edit (entityTypes, authorityHints, trust marks, ...). They
   * are sent back unchanged, so saving the form keeps them.
   */
  private federationEntitySettings: Record<string, unknown> = {};

  /**
   * Signed issuer metadata settings of the loaded configuration or JSON
   * View. The form has no control for them; they are sent back unchanged,
   * and null resets them to signing with the default access key chain.
   */
  signedMetadata: IssuanceConfig['signedMetadata'] = null;

  /** Whether the loaded configuration published an entity configuration (entity ID and trust anchors). */
  federationWasPublished = false;

  /** Entity ID EUDIPLO serves this tenant's entity configuration under; null until known. */
  expectedEntityId: string | null = null;

  /** True when the backend did not report PUBLIC_URL and expectedEntityId uses the instance URL. */
  expectedEntityIdUsesInstanceUrl = false;

  private readonly credentialConfigs = inject(CredentialConfigService);

  /** IDs of the authorization servers as the backend has them, not as JSON View left them. */
  private loadedServerIds = new Set<string>();

  /** The ID each server row had in the loaded settings; a row added since has none. */
  private readonly storedServerIds = new WeakMap<AbstractControl, string>();

  /** True when the credential configurations could not be loaded, so nothing here is checked. */
  credentialBindingsFailed = false;

  /** IDs of the credential configurations that name each authorization server ID. */
  private credentialsByServer = new Map<string, string[]>();

  /** IDs of the tenant's key chains with usage type federation; null while unknown. */
  private federationKeyChainIds: string[] | null = null;

  /** The tenant's key chains with usage type authorizationServer; null while unknown. */
  authorizationServerKeyChains: { id: string; description?: string }[] | null = null;

  /** True when the last request for the key chains failed. */
  authorizationServerKeyChainsLoadFailed = false;

  /**
   * Query parameters of the links that create a missing key in a new tab: the
   * wizard preselects its usage and, once the key exists, says to return here.
   */
  readonly authorizationServerKeyLinkParams = fromFormQueryParams({ usage: 'authorizationServer' });
  readonly federationKeyLinkParams = fromFormQueryParams({ usage: 'federation' });

  /** True while loadFederationSetup runs. */
  checkingFederationKey = false;

  /** Result of the last "Check again" that still found no federation key. */
  federationKeyCheckMessage = '';

  @ViewChild('entityIdInput', { read: ElementRef })
  private readonly entityIdInput?: ElementRef<HTMLInputElement>;
  // Where focus goes when the row holding it is removed or moved, in the order of the rows.
  @ViewChildren('displayName', { read: ElementRef })
  private readonly displayNames?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('serverHeader', { read: ElementRef })
  private readonly serverHeaders?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('serverType', { read: ElementRef })
  private readonly serverTypes?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('moveUpButton', { read: ElementRef })
  private readonly moveUpButtons?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('moveDownButton', { read: ElementRef })
  private readonly moveDownButtons?: QueryList<ElementRef<HTMLElement>>;
  @ViewChild('addServerButton', { read: ElementRef })
  private readonly addServerButton?: ElementRef<HTMLElement>;
  @ViewChildren(FederationTrustAnchorSelectComponent)
  private readonly trustAnchorSelects?: QueryList<FederationTrustAnchorSelectComponent>;
  @ViewChild('addTrustAnchorButton', { read: ElementRef })
  private readonly addTrustAnchorButton?: ElementRef<HTMLElement>;
  // The select or URL field, the managed list select, the Retry of the load error and the Add
  // managed trust list buttons of every wallet provider trust list on the page;
  // removeTrustListEntry and retryTrustLists pick those of one list with entriesIn.
  @ViewChildren('trustListField', { read: ElementRef })
  private readonly trustListFields?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('managedTrustListField', { read: ElementRef })
  private readonly managedTrustListFields?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('trustListRetryButton', { read: ElementRef })
  private readonly trustListRetryButtons?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('addManagedTrustListButton', { read: ElementRef })
  private readonly addManagedTrustListButtons?: QueryList<ElementRef<HTMLElement>>;
  @ViewChild('pageHeading', { read: ElementRef })
  private readonly pageHeading?: ElementRef<HTMLElement>;
  /** Trust anchors of the stored configuration, which the backend keeps even when unregistered. */
  private storedTrustAnchorIds = new Set<string>();

  private asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  }

  private normalizeFederationMode(value: unknown): 'federation-only' | 'hybrid' {
    return this.federationModes.includes(value as (typeof this.federationModes)[number])
      ? (value as 'federation-only' | 'hybrid')
      : 'hybrid';
  }

  constructor(
    private readonly issuanceConfigService: IssuanceConfigService,
    private readonly router: Router,
    private readonly route: ActivatedRoute,
    private readonly snackBar: MatSnackBar,
    private readonly dialog: MatDialog,
    private readonly fb: FormBuilder,
    private readonly presentationManagementService: PresentationManagementService,
    private readonly keyChainService: KeyChainService,
    private readonly frontendConfigService: FrontendConfigService,
    private readonly jwtService: JwtService,
    private readonly apiService: ApiService,
    private readonly injector: Injector,
    private readonly federationTrustAnchors: FederationTrustAnchorService
  ) {
    this.form = new FormGroup({
      display: this.fb.array([]),
      authorizationServers: this.fb.array([]),
      batchSize: new FormControl(1, [Validators.required, Validators.min(1)]),
      dPopRequired: new FormControl(false),
      txCodeMaxAttempts: new FormControl<number | null>(null, [Validators.min(1)]),
      credentialResponseEncryption: new FormControl(false),
      credentialRequestEncryption: new FormControl(false),
      notificationEndpointEnabled: new FormControl(true),
      walletAttestationRequired: new FormControl(false),
      walletAttestationStatusCheckMode: new FormControl<WalletAttestationStatusCheckMode | null>(
        null
      ),
      walletProviderTrustLists: this.fb.array([]),
      federation: this.fb.group({
        enabled: [false],
        mode: ['hybrid'],
        // Copy of the editor pattern in the backend issuance schema; the
        // backend (federationEntityIdProblem in @eudiplo/config-format)
        // checks the rest, and whether http is allowed.
        entityId: ['', Validators.pattern(/^https?:\/\/[^\s?#]+$/)],
        cacheTtlSeconds: [300],
        trustAnchors: this.fb.array([]),
      }),
      registrationCertificate: this.fb.group({
        enabled: [false],
        jwt: [''],
        privacyPolicy: ['', [Validators.maxLength(2048), httpUrlValidator]],
        supportUri: ['', [Validators.maxLength(2048), httpUrlValidator]],
      }),
    } as any);
    // Hidden federation fields must not block saving.
    const updateFederationValidation = () => {
      for (const control of [this.trustAnchors, this.federation.get('entityId')!]) {
        if (this.federationEnabled) control.enable({ emitEvent: false });
        else control.disable({ emitEvent: false });
      }
    };
    this.federation.get('enabled')!.valueChanges.subscribe(updateFederationValidation);
    updateFederationValidation();
    // The hidden registration certificate fields keep their values but must
    // not block saving, for example a stored URI that is not http(s).
    const updateRegistrationCertificateValidation = () => {
      for (const name of ['jwt', 'privacyPolicy', 'supportUri']) {
        const control = this.registrationCertificate.get(name)!;
        if (this.registrationCertificateEnabled) control.enable({ emitEvent: false });
        else control.disable({ emitEvent: false });
      }
    };
    this.registrationCertificate
      .get('enabled')!
      .valueChanges.subscribe(updateRegistrationCertificateValidation);
    updateRegistrationCertificateValidation();
  }

  ngOnInit(): void {
    this.secretPicker.init();
    // Defer network/config hydration so tab navigation is interactive immediately.
    setTimeout(() => {
      this.loadPresentationConfigs();
      void this.loadConfigForEdit();
      void this.loadTrustLists();
      void this.loadFederationSetup();
      void this.loadCredentialBindings();
    }, 0);
  }

  /**
   * Loads which credential configurations name which authorization server, for the notice in a
   * server's panel. Without them the form cannot keep a named server; it says so, and the backend
   * still refuses to remove or rename one and lists the configurations.
   */
  async loadCredentialBindings(): Promise<void> {
    let configs: Awaited<ReturnType<CredentialConfigService['loadConfigurations']>>;
    try {
      configs = await this.credentialConfigs.loadConfigurations();
    } catch {
      this.credentialBindingsFailed = true;
      return;
    }
    this.credentialBindingsFailed = false;
    const byServer = new Map<string, string[]>();
    for (const config of configs) {
      for (const serverId of config.authorizationServers ?? []) {
        byServer.set(serverId, [...(byServer.get(serverId) ?? []), config.id]);
      }
    }
    this.credentialsByServer = byServer;
    for (const server of this.authorizationServers.controls) {
      server.get('id')?.updateValueAndValidity();
    }
  }

  /** IDs of the credential configurations that name the server as it is stored. */
  credentialsNaming(server: AbstractControl): string[] {
    const storedId = this.storedServerIds.get(server);
    return storedId ? (this.credentialsByServer.get(storedId) ?? []) : [];
  }

  /** What the ID field says when the ID of a named server was changed. */
  serverIdError(server: AbstractControl): string {
    const naming = this.credentialsNaming(server);
    return `Keep the ID ${this.storedServerIds.get(server)}: ${naming.length === 1 ? 'credential configuration' : 'credential configurations'} ${naming.join(', ')} ${naming.length === 1 ? 'names' : 'name'} it. Change Authorization Servers there first.`;
  }

  /** Why the server cannot be removed, or an empty string when it can. */
  serverRemovalBlockedReason(server: AbstractControl): string {
    const naming = this.credentialsNaming(server);
    if (naming.length === 0) return '';
    return `Cannot be removed: ${naming.length === 1 ? 'credential configuration' : 'credential configurations'} ${naming.join(', ')} ${naming.length === 1 ? 'names' : 'name'} this authorization server. Change Authorization Servers there first, or disable this server instead.`;
  }

  /**
   * Remembers the ID a server row was loaded with, and keeps that ID while credential
   * configurations name it: the backend refuses the save otherwise.
   */
  private trackStoredServer(server: AbstractControl, storedId: string): void {
    this.storedServerIds.set(server, storedId);
    server
      .get('id')
      ?.addValidators((id) =>
        this.credentialsNaming(server).length > 0 && `${id.value ?? ''}`.trim() !== storedId
          ? { namedByCredentials: true }
          : null
      );
  }

  /**
   * Loads what the federation card checks the entity ID against: the URL the
   * backend serves the entity configuration under, built from PUBLIC_URL like
   * the backend does, and whether a federation key exists to sign it.
   */
  async loadFederationSetup(): Promise<unknown> {
    const tenantId = this.jwtService.getTenantId();
    this.checkingFederationKey = true;
    let frontendConfig: Awaited<ReturnType<FrontendConfigService['getConfig']>>;
    let keyChains: Awaited<ReturnType<KeyChainService['getAll']>> | null;
    let keyChainsError: unknown = null;
    try {
      [frontendConfig, keyChains] = await Promise.all([
        this.frontendConfigService.getConfig(),
        this.keyChainService.getAll().catch((error: unknown) => {
          keyChainsError = error ?? new Error('Key chains unavailable');
          return null;
        }),
      ]);
    } finally {
      this.checkingFederationKey = false;
    }
    // A config without publicUrl means an older backend; no config means the
    // request failed, and then no URL is suggested at all.
    const publicUrl = frontendConfig
      ? (frontendConfig.publicUrl ?? this.apiService.getBaseUrl())
      : null;
    this.expectedEntityIdUsesInstanceUrl = !!frontendConfig && !frontendConfig.publicUrl;
    this.expectedEntityId = tenantId && publicUrl ? entityIdUrl(publicUrl, tenantId) : null;
    // A failed request keeps what is known; without any list, say nothing
    // rather than claim the key is missing.
    this.authorizationServerKeyChainsLoadFailed = !keyChains;
    if (keyChains) {
      this.federationKeyChainIds = keyChains
        .filter((keyChain) => keyChain.usageType === 'federation')
        .map((keyChain) => keyChain.id);
      this.authorizationServerKeyChains = keyChains
        .filter((keyChain) => keyChain.usageType === 'authorizationServer')
        .map(({ id, description }) => ({ id, description }));
    }
    return keyChainsError;
  }

  /** Reloads the key chains after the user created a federation or authorization server key in another tab. */
  async checkAuthorizationServerKeysAgain(): Promise<void> {
    const error = await this.loadFederationSetup();
    if (error) {
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, 'Could not load the authorization server keys')
      );
    }
  }

  async checkFederationKeyAgain(): Promise<void> {
    this.federationKeyCheckMessage = '';
    const error = await this.loadFederationSetup();
    if (error) {
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, 'Could not check the federation keys')
      );
    } else if (this.federationKeyMissing) {
      this.federationKeyCheckMessage = 'Still no matching federation key.';
    } else {
      this.snackBar.open('Federation key found', 'Close', { duration: 3000 });
      // The warning with the focused button is gone.
      focusAfterRenderIfLost(this.injector, () => this.entityIdInput?.nativeElement);
    }
  }

  /** Key chain ID that federation.entityKeyChainId pins, or null without a pin. */
  get pinnedFederationKeyChainId(): string | null {
    const pinned = this.federationEntitySettings['entityKeyChainId'];
    return typeof pinned === 'string' && pinned ? pinned : null;
  }

  /**
   * Whether a federation key exists that can sign the entity configuration: the
   * one federation.entityKeyChainId pins, or any one without a pin. Null while unknown.
   */
  get hasFederationKey(): boolean | null {
    if (!this.federationKeyChainIds) return null;
    const pinned = this.pinnedFederationKeyChainId;
    return pinned
      ? this.federationKeyChainIds.includes(pinned)
      : this.federationKeyChainIds.length > 0;
  }

  /** The entity ID entered in the federation card, trimmed. */
  get entityId(): string {
    return `${this.federation.get('entityId')?.value ?? ''}`.trim();
  }

  /** True when an entity ID is set that differs from the URL the entity configuration is served under. */
  get entityIdDiffers(): boolean {
    return !!this.entityId && !!this.expectedEntityId && this.entityId !== this.expectedEntityId;
  }

  /** True when an entity ID is set but no federation key exists to sign the entity configuration. */
  get federationKeyMissing(): boolean {
    return !!this.entityId && this.hasFederationKey === false;
  }

  useExpectedEntityId(): void {
    if (!this.expectedEntityId) return;
    const control = this.federation.get('entityId')!;
    control.setValue(this.expectedEntityId);
    control.markAsDirty();
  }

  async loadConfigForEdit(): Promise<void> {
    const retrying = this.loadError !== '';
    // The first attempt most likely failed together with the settings.
    if (retrying && this.credentialBindingsFailed) void this.loadCredentialBindings();
    this.loadingConfig = true;
    this.loadError = '';
    try {
      const config = await this.issuanceConfigService.getConfig();
      if (!config) throw new Error('Issuer settings unavailable');
      this.storedTrustAnchorIds = new Set(issuanceConfigTrustAnchorIds(config));
      this.storedSealedServerIds = new Set(
        (config.authorizationServers ?? []).flatMap((server: any) =>
          server?.token?.refreshTokenClaims === 'token' && typeof server.id === 'string'
            ? [server.id]
            : []
        )
      );
      this.loadedServerIds = new Set(
        (config.authorizationServers ?? []).flatMap((server: any) =>
          typeof server?.id === 'string' ? [server.id] : []
        )
      );
      // The Trust step checks added trust anchors against this list; the pickers share it.
      this.federationTrustAnchors.registeredAnchors().catch(() => undefined);
      await this.applyConfiguration(config);
      // No identity yet: offer the onboarding flow while retaining the server defaults.
      this.guidedMode =
        !config.display?.length || this.route.snapshot.queryParamMap?.get('setup') === 'true';
      if (!this.displays.length) this.addDisplay();
      // The retry removed the error card with its focused Retry button.
      if (retrying) focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    } catch (error) {
      this.loadError = asSentence(getApiErrorMessage(error, 'Could not load issuer settings'));
    } finally {
      this.loadingConfig = false;
    }
  }

  private async applyConfiguration(config: IssuanceConfig): Promise<void> {
    this.signedMetadata = config.signedMetadata ?? null;
    // Load display configurations
    const displayArray = this.form.get('display') as FormArray;
    displayArray.clear();
    if (config.display && Array.isArray(config.display)) {
      for (const [index, entry] of config.display.entries()) {
        const { name, locale, logo: storedLogo, ...additional } = this.asRecord(entry);
        const { uri, alt_text: altText, ...additionalLogo } = this.asRecord(storedLogo);
        displayArray.push(
          this.fb.group({
            name: [typeof name === 'string' ? name : '', Validators.required],
            locale: [typeof locale === 'string' ? locale : '', Validators.required],
            logo: this.fb.group({
              uri: [typeof uri === 'string' ? uri : ''],
              alt_text: [typeof altText === 'string' ? altText : ''],
              additional: this.fb.control(additionalLogo),
            }),
            // Settings without a field, here and in the logo above, are saved as they are.
            additional: this.fb.control(additional),
          })
        );

        if (index > 0 && index % 5 === 0) {
          await this.yieldToUi();
        }
      }
    }

    await this.yieldToUi();

    const authorizationServersArray = this.form.get('authorizationServers') as FormArray;
    authorizationServersArray.clear();
    if (
      (config as any).authorizationServers &&
      Array.isArray((config as any).authorizationServers)
    ) {
      const allServers = (config as any).authorizationServers;
      for (const [index, server] of allServers.entries()) {
        if (server?.type === 'external') {
          authorizationServersArray.push(
            this.createAuthorizationServerGroup({
              type: 'external',
              id: server.id ?? `external-${index + 1}`,
              issuer: server.issuer ?? '',
              label: server.label ?? server.issuer ?? '',
              enabled: server.enabled ?? true,
              sessionBindingClaim: server.sessionBinding?.claim ?? '',
            })
          );
        } else if (server?.type === 'oid4vp' || server?.type === 'chained') {
          authorizationServersArray.push(
            this.createAuthorizationServerGroup({
              id: server.id ?? `${server.type || 'auth'}-${index + 1}`,
              label:
                server.label ??
                `${server.type === 'chained' ? 'Chained' : 'Hosted'} AS ${index + 1}`,
              type: server.type ?? 'oid4vp',
              enabled: server.enabled ?? true,
              requireDPoP: server.requireDPoP ?? false,
              walletInitiatedRedirectUris: (server.walletInitiatedRedirectUris ?? []).join('\n'),
              walletAttestationRequired: server.walletAttestationRequired ?? 'inherit',
              walletAttestationStatusCheckMode:
                server.walletAttestationStatusCheckMode ?? 'inherit',
              walletProviderTrustLists: server.walletProviderTrustLists,
              oid4vp: {
                presentationConfigId:
                  server.presentationConfigId ?? server.oid4vp?.presentationConfigId ?? '',
                immediateWalletRedirect:
                  server.immediateWalletRedirect ?? server.oid4vp?.immediateWalletRedirect ?? true,
              },
              chained: {
                issuer: server.upstream?.issuer ?? '',
                clientId: server.upstream?.clientId ?? '',
                clientSecret: server.upstream?.clientSecret ?? '',
                scopes: server.upstream?.scopes ?? ['openid', 'profile', 'email'],
              },
              token: {
                lifetimeSeconds:
                  server.token?.lifetimeSeconds ?? defaultAccessTokenLifetimeSeconds(server.type),
                signingKeyId: server.token?.signingKeyId ?? '',
                refreshTokenEnabled: server.token?.refreshTokenEnabled ?? true,
                refreshTokenExpiresInSeconds: server.token?.refreshTokenExpiresInSeconds ?? 2592000,
                refreshTokenClaims: server.token?.refreshTokenClaims ?? 'session',
              },
            })
          );
        } else if (server?.type === 'built-in') {
          authorizationServersArray.push(
            this.createAuthorizationServerGroup({
              type: 'built-in',
              id: server.id ?? 'issuer-built-in',
              label: server.label ?? 'Built-in Authorization Server',
              enabled: server.enabled ?? true,
              requireDPoP: server.requireDPoP ?? false,
              walletAttestationRequired: server.walletAttestationRequired ?? 'inherit',
              walletAttestationStatusCheckMode:
                server.walletAttestationStatusCheckMode ?? 'inherit',
              walletProviderTrustLists: server.walletProviderTrustLists,
              token: {
                lifetimeSeconds:
                  server.token?.lifetimeSeconds ?? defaultAccessTokenLifetimeSeconds('built-in'),
                signingKeyId: server.token?.signingKeyId ?? '',
                refreshTokenEnabled: server.token?.refreshTokenEnabled ?? true,
                refreshTokenExpiresInSeconds: server.token?.refreshTokenExpiresInSeconds ?? 2592000,
                refreshTokenClaims: server.token?.refreshTokenClaims ?? 'session',
              },
            })
          );
        }

        if (index > 0 && index % 5 === 0) {
          await this.yieldToUi();
        }
      }
    }

    // JSON View applies its text here too: only an ID the backend has is a stored one.
    for (const server of authorizationServersArray.controls) {
      const id = server.get('id')?.value;
      if (this.loadedServerIds.has(id)) this.trackStoredServer(server, id);
    }

    await this.yieldToUi();
    // A group checks its secret only once it is in the form, and the list may be there already.
    this.revalidateClientSecretRefs();

    // Load wallet provider trust lists
    this.form.setControl(
      'walletProviderTrustLists',
      this.createWalletProviderTrustListArray(config.walletProviderTrustLists as any[])
    );

    await this.yieldToUi();

    // Patch other form values
    const registrationCertificate = (config as any).registrationCertificate;
    this.form.patchValue({
      batchSize: config.batchSize ?? 1,
      dPopRequired: config.dPopRequired ?? false,
      credentialResponseEncryption:
        (config as { credentialResponseEncryption?: boolean }).credentialResponseEncryption ??
        false,
      credentialRequestEncryption:
        (config as { credentialRequestEncryption?: boolean }).credentialRequestEncryption ?? false,
      notificationEndpointEnabled:
        (config as { notificationEndpointEnabled?: boolean }).notificationEndpointEnabled ?? true,
      walletAttestationRequired: config.walletAttestationRequired ?? false,
      walletAttestationStatusCheckMode: config.walletAttestationStatusCheckMode ?? null,
      txCodeMaxAttempts: config.txCodeMaxAttempts ?? null,
      registrationCertificate: {
        enabled: registrationCertificate?.enabled ?? false,
        jwt: registrationCertificate?.jwt ?? '',
        privacyPolicy: registrationCertificate?.privacyPolicy ?? '',
        supportUri: registrationCertificate?.supportUri ?? '',
      },
    });

    this.trustAnchors.clear();
    this.federationEntitySettings = {};
    this.federationWasPublished = false;
    this.federation.patchValue({
      enabled: false,
      mode: 'hybrid',
      entityId: '',
      cacheTtlSeconds: 300,
    });
    // Load Federation config if present
    if (config && (config as any)['federation']) {
      const federation = (config as any)['federation'];
      // Keys the form edits; everything else is carried over unchanged.
      const edited = new Set([
        'role',
        'mode',
        'entityId',
        'enforceSigningPolicy',
        'cacheTtlSeconds',
        'trustAnchors',
      ]);
      this.federationWasPublished =
        !!federation.entityId &&
        Array.isArray(federation.trustAnchors) &&
        federation.trustAnchors.length > 0;
      this.federationEntitySettings = Object.fromEntries(
        Object.entries(federation).filter(([key]) => !edited.has(key))
      );
      this.trustAnchors.clear();
      if (federation.trustAnchors && Array.isArray(federation.trustAnchors)) {
        for (const [index, anchor] of federation.trustAnchors.entries()) {
          this.trustAnchors.push(
            this.fb.group({
              entityId: [anchor.entityId ?? '', Validators.required],
              entityConfigurationUri: [anchor.entityConfigurationUri ?? '', Validators.required],
            })
          );

          if (index > 0 && index % 5 === 0) {
            await this.yieldToUi();
          }
        }
      }
      this.form.patchValue({
        federation: {
          enabled: this.trustAnchors.length > 0,
          mode: this.normalizeFederationMode(federation.mode),
          entityId: federation.entityId ?? '',
          cacheTtlSeconds: federation.cacheTtlSeconds ?? 300,
        },
      });
    }

    await this.yieldToUi();

    if (this.federationEnabled) this.expandedSections.add('federation');
    if (this.registrationCertificateEnabled) this.expandedSections.add('registration');
    if (this.walletProviderTrustLists.length || this.form.get('walletAttestationRequired')?.value)
      this.expandedSections.add('wallet');
    this.activeStep = 0;
    this.furthestStep = 0;
    this.stepError = '';
  }

  private async yieldToUi(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  private loadPresentationConfigs(): void {
    this.presentationManagementService.loadConfigurations().then(
      (configs) => {
        this.availablePresentationConfigIds = (configs || [])
          .map((config) => config.id)
          .filter((id): id is string => !!id)
          .sort((a, b) => a.localeCompare(b));
      },
      (error) => {
        console.error('Failed to load verification configs:', error);
      }
    );
  }

  private buildUnifiedAuthorizationServers(formValue: any): any[] {
    const authorizationServers = formValue.authorizationServers?.length
      ? formValue.authorizationServers
          .filter((server: any) => {
            if (server?.type === 'external') {
              return (
                typeof server?.id === 'string' &&
                server.id.trim().length > 0 &&
                typeof server?.issuer === 'string' &&
                server.issuer.trim().length > 0
              );
            }
            return typeof server?.id === 'string' && server.id.trim().length > 0;
          })
          .map((server: any) => {
            if (server.type === 'external') {
              return externalServerPayload(server);
            }

            if (server.type === 'built-in') {
              const walletProviderTrustLists = server.inheritWalletProviderTrustLists
                ? undefined
                : this.buildWalletProviderTrustLists(server.walletProviderTrustLists);
              return {
                id: server.id.trim(),
                type: 'built-in',
                label: server.label?.trim() || 'Built-in Authorization Server',
                enabled: server.enabled ?? true,
                requireDPoP: server.requireDPoP ?? false,
                walletAttestationRequired:
                  typeof server.walletAttestationRequired === 'boolean'
                    ? server.walletAttestationRequired
                    : undefined,
                walletAttestationStatusCheckMode: statusCheckModeOverride(
                  server.walletAttestationStatusCheckMode
                ),
                walletProviderTrustLists,
                token: {
                  lifetimeSeconds:
                    server.token?.lifetimeSeconds || defaultAccessTokenLifetimeSeconds('built-in'),
                  signingKeyId: server.token?.signingKeyId || undefined,
                  refreshTokenEnabled: server.token?.refreshTokenEnabled ?? true,
                  refreshTokenExpiresInSeconds: server.token?.refreshTokenEnabled
                    ? server.token?.refreshTokenExpiresInSeconds || 2592000
                    : undefined,
                  refreshTokenClaims: sealedRefreshTokenClaims(server.token),
                },
              };
            }

            const walletProviderTrustLists = server.inheritWalletProviderTrustLists
              ? undefined
              : this.buildWalletProviderTrustLists(server.walletProviderTrustLists);
            const base = {
              id: server.id,
              label: server.label,
              type: server.type,
              enabled: server.enabled ?? true,
              requireDPoP: server.requireDPoP ?? false,
              walletInitiatedRedirectUris: redirectUriList(server.walletInitiatedRedirectUris),
              walletAttestationRequired:
                typeof server.walletAttestationRequired === 'boolean'
                  ? server.walletAttestationRequired
                  : undefined,
              walletAttestationStatusCheckMode: statusCheckModeOverride(
                server.walletAttestationStatusCheckMode
              ),
              walletProviderTrustLists,
              token: {
                lifetimeSeconds:
                  server.token?.lifetimeSeconds || defaultAccessTokenLifetimeSeconds(server.type),
                signingKeyId: server.token?.signingKeyId || undefined,
                refreshTokenEnabled: server.token?.refreshTokenEnabled ?? true,
                refreshTokenExpiresInSeconds: server.token?.refreshTokenEnabled
                  ? server.token?.refreshTokenExpiresInSeconds || 2592000
                  : undefined,
                refreshTokenClaims: sealedRefreshTokenClaims(server.token),
              },
            } as Record<string, unknown>;

            if (server.type === 'chained') {
              return {
                ...base,
                upstream: {
                  issuer: server.chained?.issuer,
                  clientId: server.chained?.clientId,
                  // A named secret goes as `{ secretRef }`. A stored literal is shown as
                  // <redacted>, which keeps it; empty means no secret (a public client).
                  clientSecret:
                    server.chained?.clientSecretSource === 'secret'
                      ? { secretRef: `${server.chained?.clientSecretRef ?? ''}`.trim() }
                      : server.chained?.clientSecret || undefined,
                  scopes: server.chained?.scopes,
                },
              };
            }

            return {
              ...base,
              presentationConfigId: server.oid4vp?.presentationConfigId,
              immediateWalletRedirect: server.oid4vp?.immediateWalletRedirect ?? true,
            };
          })
      : [];

    return authorizationServers;
  }

  /**
   * The registration certificate settings to store. A turned-off certificate
   * keeps its JWT, privacy policy and support URI, so it can be turned on again
   * or a new one requested with the same values; with none of them, it is removed.
   */
  private buildRegistrationCertificatePayload(registrationCertificateFormValue: any): any {
    const text = (value: unknown) =>
      typeof value === 'string' && value.trim() ? value.trim() : undefined;
    const jwt = text(registrationCertificateFormValue?.jwt);
    const privacyPolicy = text(registrationCertificateFormValue?.privacyPolicy);
    const supportUri = text(registrationCertificateFormValue?.supportUri);
    const enabled = !!registrationCertificateFormValue?.enabled;
    if (!enabled && !jwt && !privacyPolicy && !supportUri) {
      return null;
    }
    return { enabled, jwt, privacyPolicy, supportUri };
  }

  private buildConfigurationPayload(): UpdateIssuanceDto {
    const formValue = this.form.value;

    const unifiedAuthorizationServers = this.buildUnifiedAuthorizationServers(formValue);
    const registrationCertificate = this.buildRegistrationCertificatePayload(
      // Raw, so a turned-off certificate keeps its disabled fields.
      (this.form.get('registrationCertificate') as FormGroup | null)?.getRawValue()
    );

    return {
      batchSize: formValue.batchSize,
      // The API requires `uri` when a logo is set.
      display: (formValue.display ?? []).map(({ logo, additional, ...display }: any) => ({
        ...additional,
        ...display,
        ...(logo?.uri
          ? {
              logo: {
                ...logo.additional,
                uri: logo.uri,
                ...(logo.alt_text?.trim() ? { alt_text: logo.alt_text.trim() } : {}),
              },
            }
          : {}),
      })),
      dPopRequired: formValue.dPopRequired,
      credentialResponseEncryption: formValue.credentialResponseEncryption ?? false,
      credentialRequestEncryption: formValue.credentialRequestEncryption ?? false,
      notificationEndpointEnabled: formValue.notificationEndpointEnabled ?? true,
      txCodeMaxAttempts: formValue.txCodeMaxAttempts ?? null,
      authorizationServers:
        unifiedAuthorizationServers.length > 0 ? unifiedAuthorizationServers : [],
      walletAttestationRequired: formValue.walletAttestationRequired,
      walletAttestationStatusCheckMode: formValue.walletAttestationStatusCheckMode ?? null,
      walletProviderTrustLists: this.buildWalletProviderTrustLists(
        formValue.walletProviderTrustLists
      ),
      federation: this.buildFederationConfig(formValue.federation),
      registrationCertificate,
      signedMetadata: this.signedMetadata,
    };
  }

  /** Save and Back stay focusable while a save runs, so their tooltip says why they wait. */
  get saveTooltip(): string {
    return this.loading ? 'Saving the issuer settings…' : '';
  }

  hasUnsavedChanges(): boolean {
    return this.form.dirty;
  }

  onSubmit(): void {
    // `disabledInteractive` keeps Save clickable while it looks disabled.
    if (this.loading || this.loadingConfig || this.loadError) return;
    for (let step = 0; step < 3; step++) if (!this.validateStep(step)) return;
    let issuanceDto: UpdateIssuanceDto;
    try {
      issuanceDto = this.buildConfigurationPayload();
    } catch {
      this.stepError = 'Check the highlighted fields in Trust.';
      this.activeStep = 2;
      return;
    }
    this.loading = true;
    this.issuanceConfigService
      .saveConfiguration(issuanceDto)
      .then(
        () => {
          this.form.markAsPristine();
          this.snackBar.open('Configuration saved successfully', 'Close', { duration: 3000 });
          this.router.navigate(['../'], { relativeTo: this.route });
        },
        (error: unknown) => {
          openErrorSnackBar(
            this.snackBar,
            getApiErrorMessage(error, 'Failed to save configuration', { allIssues: true })
          );
        }
      )
      .finally(() => {
        this.loading = false;
      });
  }

  private buildFederationConfig(federationFormValue: unknown): IssuanceConfig['federation'] | null {
    if (!federationFormValue || typeof federationFormValue !== 'object') {
      return null;
    }
    const fVal = federationFormValue as Record<string, unknown>;
    const enabled = (fVal as any)['enabled'];
    const trustAnchors = (fVal as any)['trustAnchors'];
    if (!enabled || !Array.isArray(trustAnchors) || trustAnchors.length === 0) {
      return null;
    }
    const mode = this.normalizeFederationMode(fVal['mode']);
    // `role` and `enforceSigningPolicy` are not sent: EUDIPLO only acts as a
    // leaf entity and always enforces federation checks.
    return {
      ...this.federationEntitySettings,
      mode,
      // An empty entity ID means not set.
      entityId: (fVal['entityId'] as string | null) || undefined,
      cacheTtlSeconds: (fVal['cacheTtlSeconds'] as number) ?? 300,
      trustAnchors: trustAnchors as {
        entityId: string;
        entityConfigurationUri: string;
      }[],
    };
  }

  getFormGroup(controlName: string): FormGroup {
    return this.form.get(controlName) as FormGroup;
  }

  getControl(value: any): FormControl {
    return value as FormControl;
  }

  get displays(): FormArray {
    return this.form.get('display') as FormArray;
  }

  addDisplay(): void {
    const displayGroup = this.fb.group({
      name: ['', Validators.required],
      // The first language no entry has yet, so a new entry does not repeat one.
      locale: [
        firstUnusedLanguage(this.displays.controls.map((entry) => entry.get('locale')?.value)) ??
          DEFAULT_LANGUAGE,
        Validators.required,
      ],
      logo: this.fb.group({
        uri: [''],
        alt_text: [''],
      }),
    });
    this.displays.push(displayGroup);
  }

  removeDisplay(index: number): void {
    this.displays.removeAt(index);
    // A row button changes the form without marking it dirty.
    this.displays.markAsDirty();
    // Remove is offered only while there are two or more languages, so one is always left.
    focusRowAfterRemoval(
      this.injector,
      () => this.displayNames?.map((name) => name.nativeElement),
      index
    );
  }

  get authorizationServers(): FormArray {
    return this.form.get('authorizationServers') as FormArray;
  }

  private createAuthorizationServerGroup(value?: any): FormGroup {
    if (value?.type === 'external') {
      return this.fb.group({
        type: ['external', Validators.required],
        id: [value?.id ?? '', Validators.required],
        issuer: [value?.issuer ?? '', Validators.required],
        label: [value?.label ?? ''],
        enabled: [value?.enabled ?? true],
        sessionBindingClaim: [value?.sessionBindingClaim ?? ''],
      });
    }

    if (value?.type === 'built-in') {
      return this.fb.group({
        type: ['built-in', Validators.required],
        id: [value?.id ?? 'issuer-built-in', Validators.required],
        label: [value?.label ?? 'Built-in Authorization Server', Validators.required],
        enabled: [value?.enabled ?? true],
        requireDPoP: [value?.requireDPoP ?? false],
        ...this.createAuthorizationServerWalletAttestationControls(value),
        token: this.fb.group({
          lifetimeSeconds: [
            value?.token?.lifetimeSeconds ?? defaultAccessTokenLifetimeSeconds('built-in'),
            Validators.min(60),
          ],
          signingKeyId: [value?.token?.signingKeyId ?? ''],
          refreshTokenEnabled: [value?.token?.refreshTokenEnabled ?? true],
          refreshTokenExpiresInSeconds: [
            value?.token?.refreshTokenExpiresInSeconds ?? 2592000,
            Validators.min(1),
          ],
          refreshTokenClaims: [value?.token?.refreshTokenClaims ?? 'session'],
        }),
      });
    }

    return this.fb.group({
      id: [value?.id ?? '', Validators.required],
      label: [value?.label ?? '', Validators.required],
      type: [value?.type ?? 'oid4vp', Validators.required],
      enabled: [value?.enabled ?? true],
      requireDPoP: [value?.requireDPoP ?? false],
      walletInitiatedRedirectUris: [
        value?.walletInitiatedRedirectUris ?? '',
        redirectUrisValidator,
      ],
      ...this.createAuthorizationServerWalletAttestationControls(value),
      oid4vp: this.fb.group({
        presentationConfigId: [value?.oid4vp?.presentationConfigId ?? ''],
        immediateWalletRedirect: [value?.oid4vp?.immediateWalletRedirect ?? true],
      }),
      chained: this.createChainedGroup(value?.chained),
      token: this.fb.group({
        lifetimeSeconds: [
          value?.token?.lifetimeSeconds ?? defaultAccessTokenLifetimeSeconds(value?.type),
          Validators.min(60),
        ],
        signingKeyId: [value?.token?.signingKeyId ?? ''],
        refreshTokenEnabled: [value?.token?.refreshTokenEnabled ?? true],
        refreshTokenExpiresInSeconds: [
          value?.token?.refreshTokenExpiresInSeconds ?? 2592000,
          Validators.min(1),
        ],
        refreshTokenClaims: [value?.token?.refreshTokenClaims ?? 'session'],
      }),
    });
  }

  /**
   * IDs of the authorization servers stored with `refreshTokenClaims:
   * 'token'`, as loaded from the backend; type changes and the JSON view do
   * not change it.
   */
  private storedSealedServerIds = new Set<string>();

  /**
   * Whether saving stops the sealed refresh tokens wallets already hold for
   * this server: it is stored with `refreshTokenClaims: 'token'` and the form
   * now selects the session or turns refresh tokens off.
   */
  stopsSealedRefreshTokens(server: AbstractControl): boolean {
    if (!this.storedSealedServerIds.has(server.get('id')?.value)) return false;
    return (
      server.get('token.refreshTokenEnabled')?.value === false ||
      server.get('token.refreshTokenClaims')?.value !== 'token'
    );
  }

  /** Stored servers with sealed refresh tokens that the form no longer has. */
  removedSealedServerIds(): string[] {
    const present = new Set(
      this.authorizationServers.controls.map((server) => server.get('id')?.value)
    );
    return [...this.storedSealedServerIds].filter((id) => !present.has(id));
  }

  /** The upstream client secrets a chained authorization server may name. */
  readonly secretPicker = new SecretPicker(
    () => UPSTREAM_CLIENT_SECRET_FIELD,
    () => this.revalidateClientSecretRefs()
  );
  /** Chained groups loaded with a stored client secret, which an empty field does not keep. */
  private readonly storedClientSecrets = new WeakSet<AbstractControl>();

  /** After creating a secret in another tab, the user comes back to this one. */
  @HostListener('window:focus')
  onWindowFocus(): void {
    this.secretPicker.returned();
  }

  /**
   * The upstream settings of a chained authorization server. The client secret is a value
   * (`<redacted>` once stored, which keeps it), a secret of the tenant, or empty for a public
   * client.
   */
  private createChainedGroup(value?: {
    issuer?: string;
    clientId?: string;
    clientSecret?: ApiKeyValue;
    clientSecretSource?: 'value' | 'secret';
    clientSecretRef?: string;
    scopes?: string[];
  }): FormGroup {
    const secret = value?.clientSecret;
    const named = secret && typeof secret === 'object' ? secret.secretRef : undefined;
    const group = this.fb.group({
      issuer: [value?.issuer ?? ''],
      clientId: [value?.clientId ?? ''],
      clientSecret: [typeof secret === 'string' ? secret : ''],
      clientSecretSource: [value?.clientSecretSource ?? (named ? 'secret' : 'value')],
      clientSecretRef: [
        value?.clientSecretRef ?? named ?? '',
        (control: AbstractControl) => this.clientSecretRefErrors(control),
      ],
      scopes: [value?.scopes ?? ['openid', 'profile', 'email']],
    });
    if (typeof secret === 'string' && secret === REDACTED) this.storedClientSecrets.add(group);
    const ref = group.controls.clientSecretRef;
    // Whether the secret may be sent depends on the issuer; say so as soon as it may not.
    merge(
      group.controls.issuer.valueChanges,
      group.controls.clientSecretSource.valueChanges
    ).subscribe(() => {
      ref.updateValueAndValidity({ emitEvent: false });
      if (ref.hasError('refused')) ref.markAsTouched();
    });
    ref.valueChanges.subscribe(() => {
      if (ref.hasError('refused')) ref.markAsTouched();
    });
    return group as FormGroup;
  }

  /** Why the backend would refuse the named secret of a chained server, as far as the list tells. */
  private clientSecretRefErrors(control: AbstractControl): ValidationErrors | null {
    const chained = control.parent;
    const server = chained?.parent;
    if (
      !chained ||
      server?.get('type')?.value !== 'chained' ||
      chained.get('clientSecretSource')?.value !== 'secret'
    ) {
      return null;
    }
    return this.secretPicker.errors(
      `${control.value ?? ''}`,
      `${chained.get('issuer')?.value ?? ''}`
    );
  }

  /**
   * Checks the named secrets of the chained servers again, such as after the list or the servers
   * loaded, and shows a refused one at once: its field touched and its server's panel open.
   */
  private revalidateClientSecretRefs(): void {
    for (const server of this.authorizationServers.controls) {
      const ref = server.get(['chained', 'clientSecretRef']);
      if (!ref) continue;
      ref.updateValueAndValidity({ emitEvent: false });
      if (ref.hasError('refused')) {
        ref.markAsTouched();
        this.expandedServers.add(server);
      }
    }
  }

  /** The upstream settings group of a chained authorization server, for the secret fields. */
  chainedGroup(server: AbstractControl): FormGroup {
    return server.get('chained') as FormGroup;
  }

  /** Whether the server was loaded with a stored client secret, which `<redacted>` keeps. */
  keepsStoredClientSecret(server: AbstractControl): boolean {
    return this.storedClientSecrets.has(this.chainedGroup(server));
  }

  /** Message under a chained server's secret field. */
  clientSecretRefError(server: AbstractControl): string {
    return SecretPicker.errorMessage(this.chainedGroup(server).get('clientSecretRef')!);
  }

  addExternalAuthorizationServer(): void {
    this.addAuthorizationServer();
  }

  addAuthorizationServer(): void {
    const server = this.createAuthorizationServerGroup();
    this.authorizationServers.push(server);
    this.expandedServers.add(server);
  }

  addChainedAuthorizationServer(): void {
    this.addAuthorizationServer();
  }

  addBuiltInAuthorizationServer(): void {
    this.addAuthorizationServer();
  }

  onAuthorizationServerTypeChange(
    index: number,
    type: 'external' | 'oid4vp' | 'chained' | 'built-in'
  ): void {
    const current = this.authorizationServers.at(index)?.getRawValue();
    if (!current) {
      return;
    }

    if (type === 'built-in' && this.hasBuiltInAuthorizationServer(index)) {
      this.snackBar.open('Only one built-in authorization server can be configured', 'Close', {
        duration: 3000,
      });
      this.authorizationServers.at(index).get('type')?.setValue('oid4vp', { emitEvent: false });
      type = 'oid4vp';
    }

    const nextValue: any = {
      ...current,
      type,
    };

    if (type === 'external') {
      nextValue.issuer = current.issuer ?? '';
      nextValue.label = current.label ?? '';
      nextValue.sessionBindingClaim = current.sessionBindingClaim ?? DEFAULT_SESSION_BINDING_CLAIM;
    }

    if (type === 'chained' && !nextValue.label) {
      nextValue.label = 'Chained Authorization Server';
    }

    if (type === 'built-in' && !nextValue.label) {
      nextValue.label = 'Built-in Authorization Server';
    }

    // Built-in and hosted servers have different token lifetime defaults; carry over only a
    // lifetime the user changed, not the previous type's default.
    const lifetime = current.token?.lifetimeSeconds;
    const lifetimeEdited = this.authorizationServers.at(index).get('token.lifetimeSeconds')?.dirty;
    const isDefaultLifetime =
      lifetime == null ||
      lifetime === defaultAccessTokenLifetimeSeconds('built-in') ||
      lifetime === defaultAccessTokenLifetimeSeconds('oid4vp');
    if (current.token && !lifetimeEdited && isDefaultLifetime) {
      nextValue.token = {
        ...current.token,
        lifetimeSeconds: defaultAccessTokenLifetimeSeconds(type),
      };
    }

    // The panel is rendered anew for the new group: keep it open and give its Type back the focus.
    const next = this.createAuthorizationServerGroup(nextValue);
    // Only an external server uses its session binding: keep it for a change back.
    if (current.sessionBindingClaim !== undefined && !next.contains('sessionBindingClaim')) {
      next.addControl('sessionBindingClaim', this.fb.control(current.sessionBindingClaim));
    }
    if (this.expandedServers.delete(this.authorizationServers.at(index))) {
      this.expandedServers.add(next);
    }
    const storedId = this.storedServerIds.get(this.authorizationServers.at(index));
    if (storedId) this.trackStoredServer(next, storedId);
    this.authorizationServers.setControl(index, next);
    this.revalidateClientSecretRefs();
    focusAfterRenderIfLost(this.injector, () => this.serverTypes?.get(index)?.nativeElement);
  }

  /**
   * True when `signingKeyId` names no authorization server key chain of the tenant, as a value stored
   * before 10.0 does; the authorization server's token requests then fail. False while unknown.
   */
  signingKeyIdInvalid(signingKeyId: string | null | undefined): boolean {
    return (
      !!signingKeyId &&
      !!this.authorizationServerKeyChains &&
      !this.authorizationServerKeyChains.some((keyChain) => keyChain.id === signingKeyId)
    );
  }

  /** True when `signingKeyId` is set but not among the listed authorization server key chains. */
  signingKeyIdUnlisted(signingKeyId: string | null | undefined): boolean {
    return (
      !!signingKeyId &&
      !(this.authorizationServerKeyChains ?? []).some((keyChain) => keyChain.id === signingKeyId)
    );
  }

  /** Description and ID, as the wizard gives every key the same default description. */
  authorizationServerKeyChainLabel(keyChain: { id: string; description?: string }): string {
    return keyChain.description ? `${keyChain.description} (${keyChain.id})` : keyChain.id;
  }

  accessTokenLifetimeDefault(type: string | undefined): number {
    return defaultAccessTokenLifetimeSeconds(type);
  }

  /** Whether the server is external and has no session binding claim: all its tokens are refused. */
  missesSessionBinding(server: AbstractControl): boolean {
    return (
      server.get('type')?.value === 'external' && !server.get('sessionBindingClaim')?.value?.trim()
    );
  }

  hasBuiltInAuthorizationServer(excludeIndex?: number): boolean {
    return this.authorizationServers.controls.some((control, index) => {
      if (excludeIndex !== undefined && index === excludeIndex) {
        return false;
      }
      return control.get('type')?.value === 'built-in';
    });
  }

  removeAuthorizationServer(index: number): void {
    // The button stays focusable while it is unavailable, and Material does not block its click.
    const blocked = this.serverRemovalBlockedReason(this.authorizationServers.at(index));
    if (blocked) {
      openErrorSnackBar(this.snackBar, blocked);
      return;
    }
    this.authorizationServers.removeAt(index);
    // A row button changes the form without marking it dirty.
    this.authorizationServers.markAsDirty();
    focusRowAfterRemoval(
      this.injector,
      () => this.serverHeaders?.map((header) => header.nativeElement),
      index,
      () => this.addServerButton?.nativeElement
    );
  }

  getAuthorizationServerWalletProviderTrustLists(index: number): FormArray {
    return this.authorizationServers.at(index).get('walletProviderTrustLists') as FormArray;
  }

  addAuthorizationServerWalletProviderTrustList(
    index: number,
    mode: WalletProviderTrustListMode
  ): void {
    this.addTrustListEntry(this.getAuthorizationServerWalletProviderTrustLists(index), mode);
  }

  moveAuthorizationServer(index: number, direction: 'up' | 'down'): void {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= this.authorizationServers.length) {
      return;
    }

    const current = this.authorizationServers.at(index);
    const target = this.authorizationServers.at(targetIndex);
    this.authorizationServers.setControl(index, target);
    this.authorizationServers.setControl(targetIndex, current);
    // A row button changes the form without marking it dirty.
    this.authorizationServers.markAsDirty();

    // The panel moves with its server, which can take focus off the pressed button. At the first
    // or last position that button stays focusable, with the reason in its tooltip.
    focusAfterRenderIfLost(
      this.injector,
      () =>
        (direction === 'up' ? this.moveUpButtons : this.moveDownButtons)?.get(targetIndex)
          ?.nativeElement
    );
  }

  get walletProviderTrustLists(): FormArray {
    return this.form.get('walletProviderTrustLists') as FormArray;
  }

  get federation(): FormGroup {
    return this.form.get('federation') as FormGroup;
  }

  get registrationCertificate(): FormGroup {
    return this.form.get('registrationCertificate') as FormGroup;
  }

  get registrationCertificateEnabled(): boolean {
    return this.registrationCertificate.get('enabled')?.value ?? false;
  }

  /** Names of the entity configuration settings carried over unchanged. */
  get federationEntitySettingNames(): string[] {
    return Object.keys(this.federationEntitySettings);
  }

  get federationEnabled(): boolean {
    return this.federation.get('enabled')?.value ?? false;
  }

  get trustAnchors(): FormArray {
    return this.federation.get('trustAnchors') as FormArray;
  }

  /**
   * Entity IDs of trust anchors this edit adds that are not registered. The backend rejects
   * them; trust anchors of the stored configuration are kept, though not trusted.
   */
  get newUnregisteredTrustAnchors(): string[] {
    const registered = this.federationTrustAnchors.registeredEntityIds();
    if (!registered) return [];
    return this.trustAnchors.controls
      .map((anchor) => `${anchor.get('entityId')?.value ?? ''}`)
      .filter((id) => id && !registered.has(id) && !this.storedTrustAnchorIds.has(id));
  }

  /**
   * Fills in the entity configuration URI of a trust anchor the user picked, unless it holds
   * a URI other than the one derived from the entity ID it replaces.
   */
  onTrustAnchorSelected(
    index: number,
    { anchor, previous }: { anchor: FederationTrustAnchor; previous: string }
  ): void {
    const uri = this.trustAnchors.at(index).get('entityConfigurationUri');
    const current = `${uri?.value ?? ''}`.trim();
    if (!current || (previous && current === entityConfigurationUri(previous)))
      uri?.setValue(entityConfigurationUri(anchor.entityId));
  }

  addTrustAnchor(): void {
    this.trustAnchors.push(
      this.fb.group({
        entityId: ['', Validators.required],
        entityConfigurationUri: ['', Validators.required],
      })
    );
  }

  removeTrustAnchor(index: number): void {
    this.trustAnchors.removeAt(index);
    // A row button changes the form without marking it dirty.
    this.trustAnchors.markAsDirty();
    focusRowAfterRemoval(
      this.injector,
      () => this.trustAnchorSelects?.toArray().flatMap((picker) => picker.focusTarget ?? []),
      index,
      () => this.addTrustAnchorButton?.nativeElement
    );
  }

  addWalletProviderTrustList(mode: WalletProviderTrustListMode): void {
    this.addTrustListEntry(this.walletProviderTrustLists, mode);
  }

  private addTrustListEntry(trustLists: FormArray, mode: WalletProviderTrustListMode): void {
    trustLists.push(this.createWalletProviderTrustListGroup(undefined, mode));
    if (mode === 'managed') void this.loadTrustLists();
  }

  /** True when `trustLists` has a managed entry, which needs the tenant's lists. */
  hasManagedEntry(trustLists: FormArray): boolean {
    return trustLists.controls.some((entry) => entry.get('mode')?.value === 'managed');
  }

  /**
   * Removes entry `index` of `trustLists`. The shared lists and each authorization server's own
   * lists use the same entry template, so focus moves within `section`, the element holding
   * that list's entries and Add buttons: to the entry now in its place, the new last entry, or
   * Add managed trust list.
   */
  removeTrustListEntry(trustLists: FormArray, index: number, section: HTMLElement): void {
    trustLists.removeAt(index);
    // A row button changes the form without marking it dirty.
    trustLists.markAsDirty();
    focusRowAfterRemoval(
      this.injector,
      () => this.entriesIn(section, this.trustListFields),
      index,
      () => this.entriesIn(section, this.addManagedTrustListButtons)[0]
    );
  }

  /**
   * Loads the tenant's trust lists again for the Retry in `section`, the element holding one
   * list's entries. The retry removes the alert with its focused Retry button, so focus moves
   * within that list: to its first managed entry, which the alert is shown for, once the lists
   * are loaded, or to the list's new Retry when they fail again.
   */
  async retryTrustLists(section: HTMLElement): Promise<void> {
    await this.loadTrustLists();
    focusAfterRenderIfLost(
      this.injector,
      () =>
        this.entriesIn(
          section,
          this.trustListsError ? this.trustListRetryButtons : this.managedTrustListFields
        )[0]
    );
  }

  /** The elements of `refs` within `section`, since every list on the page shares the queries. */
  private entriesIn(
    section: HTMLElement,
    refs?: QueryList<ElementRef<HTMLElement>>
  ): HTMLElement[] {
    return (
      refs?.map((ref) => ref.nativeElement).filter((element) => section.contains(element)) ?? []
    );
  }

  /** The control `name` of a trust list entry, for the shared entry template. */
  trustListControl(trustList: AbstractControl, name: string): FormControl {
    return trustList.get(name) as FormControl;
  }

  /**
   * The tenant's wallet providers lists, the only ones a wallet attestation can match. A list
   * stored by 10.x that mixed wallet and attestation providers keeps its provider types until it
   * is split, and still publishes wallet providers.
   */
  get walletProviderTrustListOptions(): TrustList[] {
    return this.trustLists.filter(
      (list) =>
        list.profile === 'wallet-providers' ||
        list.entityConfig?.some((entity) => entity['providerType'] === 'wallet-provider')
    );
  }

  /**
   * Why a stored managed list ID is not among the options, or null when it is
   * or nothing is selected. The select shows the ID with this note, so a
   * stored reference stays visible while the lists load or after they failed.
   */
  managedTrustListNote(id: string | null | undefined): string | null {
    if (!id) return null;
    if (!this.trustListsLoaded) return 'lists not loaded';
    if (this.walletProviderTrustListOptions.some((list) => list.id === id)) return null;
    return this.trustLists.some((list) => list.id === id) ? 'no wallet provider' : 'not found';
  }

  async loadTrustLists(): Promise<void> {
    if (this.trustListsLoading || this.trustListsLoaded) return;
    this.trustListsLoading = true;
    this.trustListsError = '';
    try {
      this.trustLists = await this.fetchTrustLists();
      this.trustListsLoaded = true;
    } catch (error) {
      this.trustListsError = `${asSentence(getApiErrorMessage(error, 'Could not load the trust lists of this tenant'))} Selected lists are kept; retry or add an external trust list.`;
    } finally {
      this.trustListsLoading = false;
    }
  }

  /** Overridden in tests. */
  protected fetchTrustLists(): Promise<TrustList[]> {
    return trustListControllerGetAllTrustLists().then((response) => response.data ?? []);
  }

  private markFormGroupTouched(): void {
    Object.keys(this.form.controls).forEach((key) => {
      const control = this.form.get(key);
      control?.markAsTouched();
    });
  }

  /** Why JSON View cannot be opened right now, or '' when it can; see `jsonViewUnavailableReason`. */
  get jsonViewUnavailableReason(): string {
    return jsonViewUnavailableReason(
      { loading: this.loadingConfig, loadError: this.loadError, saving: this.loading },
      'the issuer settings',
      { plural: true }
    );
  }

  /**
   * Open JSON view dialog to show/edit the complete configuration
   */
  viewAsJson(): void {
    // The button stays clickable while it cannot be used (disabledInteractive).
    if (this.jsonViewUnavailableReason) return;
    let currentConfig: UpdateIssuanceDto;
    try {
      currentConfig = this.buildConfigurationPayload();
    } catch {
      this.stepError = 'Fix the highlighted settings before opening JSON View.';
      return;
    }

    const dialogRef = this.dialog.open(JsonViewDialogComponent, {
      data: {
        title: 'Complete Configuration JSON',
        jsonData: currentConfig,
        readonly: false,
        schema: issuanceConfigSchema,
        resource: { kind: 'IssuanceConfig' },
        settingsNotInForm: issuanceSettingsNotInForm,
      } satisfies JsonViewDialogData,
      disableClose: true,
      minWidth: '60vw',
      maxWidth: '95vw',
      maxHeight: '95vh',
    });

    dialogRef.afterClosed().subscribe(async (result) => {
      if (result) {
        this.loadingConfig = true;
        try {
          await this.applyConfiguration(result);
          // A document from JSON View is a change, although patching does not mark it as one
          this.form.markAsDirty();
        } finally {
          this.loadingConfig = false;
        }
      }
    });
  }
}

/** The API settings of an external authorization server of the form. */
function externalServerPayload(server: any): Record<string, unknown> {
  const issuer = server.issuer.trim();
  const claim = server.sessionBindingClaim?.trim();
  return {
    id: server.id.trim(),
    type: 'external',
    issuer,
    label: server.label?.trim() || issuer,
    enabled: server.enabled ?? true,
    ...(claim ? { sessionBinding: { method: 'access_token_claim', claim } } : {}),
  };
}

/** The redirect URIs of a text with one per line, or undefined when there is none. */
function redirectUriList(text: string | null | undefined): string[] | undefined {
  const uris = (text ?? '').split(/\s+/).filter(Boolean);
  return uris.length ? uris : undefined;
}

/**
 * Each entry is an absolute URI without a fragment, at most 100, as the backend requires. A comma
 * before another scheme is a wrong separator: the backend would take the text as one URI.
 */
function redirectUrisValidator(control: AbstractControl): ValidationErrors | null {
  const uris = redirectUriList(control.value) ?? [];
  if (uris.length > 100) return { tooManyRedirectUris: true };
  const invalid = uris.find(
    (uri) => !URL.canParse(uri) || uri.includes('#') || /[,;][a-z][a-z\d+.-]*:\//i.test(uri)
  );
  return invalid ? { invalidRedirectUri: invalid } : null;
}
