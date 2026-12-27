import { CommonModule } from '@angular/common';
import {
  Component,
  ElementRef,
  inject,
  Injector,
  OnDestroy,
  OnInit,
  ViewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  type AbstractControl,
  FormBuilder,
  FormGroup,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatStepper, MatStepperModule } from '@angular/material/stepper';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { merge } from 'rxjs';
import { CertificateInputComponent } from '../../utils/certificate-input/certificate-input.component';
import { certificatePem, readCertificates } from '../../utils/certificate-validator';
import { KeyChainService } from '../key-chain.service';
import { KeyChainCreateDto, KeyChainImportDto, KmsProviderInfoDto } from '@eudiplo/sdk-core';
import { asSentence, getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { type CreatedForForm, openedFromForm } from '../../common/return-to-form';
import { ReturnToFormComponent } from '../../common/return-to-form.component';
import { showFieldsToFix } from '../../common/field-to-fix.util';
import { keyUsages, type KeyUsageType } from '../key-usage';
import type { PageWithUnsavedChanges } from '../../services/unsaved-changes.service';
import { ROTATION_DAYS_ERROR, rotationDaysValidators } from '../rotation-days';
import { DocsLinkComponent } from '../../docs/docs-link.component';

export type KeyChainTypeSelection = 'internalChain' | 'externalCaChain' | 'standalone';
export type AccessSourceSelection = 'selfSigned' | 'external';
export type SigningAlgorithm = NonNullable<KeyChainCreateDto['alg']>;

/** Signing algorithms with the curve each one selects. */
const SIGNING_ALGORITHM_LABELS: Record<SigningAlgorithm, string> = {
  ES256: 'ES256 (ECDSA P-256)',
  ES384: 'ES384 (ECDSA P-384)',
  ES512: 'ES512 (ECDSA P-521)',
};

/** Whether the external certificate comes with its key, or is requested for a key EUDIPLO creates. */
type ExternalCertificateSource = 'import' | 'csr';

/**
 * Refuses blank text in a pasted key or certificate chain, which `Validators.required` lets
 * through. Use it next to `Validators.required`, which marks the field as required.
 */
function requiredText(control: AbstractControl): ValidationErrors | null {
  return typeof control.value === 'string' && control.value.trim() ? null : { required: true };
}

@Component({
  selector: 'app-key-create-wizard',
  standalone: true,
  imports: [
    CommonModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    MatRadioModule,
    MatSelectModule,
    MatSlideToggleModule,
    MatSnackBarModule,
    MatStepperModule,
    MatTooltipModule,
    ReactiveFormsModule,
    ReturnToFormComponent,
    RouterModule,
    DocsLinkComponent,
    CertificateInputComponent,
  ],
  templateUrl: './key-create-wizard.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './key-create-wizard.component.scss',
})
export class KeyCreateWizardComponent implements OnInit, OnDestroy, PageWithUnsavedChanges {
  @ViewChild('stepper') stepper!: MatStepper;

  /** Set when the user left the wizard, so a running request does not pull them back. */
  private destroyed = false;

  // Form groups for each step
  usageForm: FormGroup;
  caSourceForm: FormGroup;
  accessSourceForm: FormGroup;
  configForm: FormGroup;
  readonly rotationDaysError = ROTATION_DAYS_ERROR;

  isSubmitting = false;
  /** Holds the fields of the Configure step; Create focuses the first invalid one. */
  @ViewChild('configFormElement', { read: ElementRef })
  private readonly configFormElement?: ElementRef<HTMLFormElement>;
  private readonly injector = inject(Injector);
  isLoadingKmsProviders = false;
  /** Set when a form in another tab opened the wizard to get the key chain it misses. */
  openedFromForm = false;
  /** The key chain created for that form; the wizard then says to return to the form's tab. */
  createdForForm: CreatedForForm | null = null;
  availableKmsProviders: KmsProviderInfoDto[] = [];
  defaultKmsProvider = 'db';

  // Usage options with descriptions
  usageOptions = [
    {
      value: 'attestation' as KeyUsageType,
      label: 'Credential Signing (Attestation)',
      icon: keyUsages.attestation.icon,
      description: 'Create a key for signing verifiable credentials (SD-JWT VC, mDOC).',
      hint: 'Create one key per credential config (e.g., diplomas, membership cards)',
    },
    {
      value: 'statusList' as KeyUsageType,
      label: 'Status List Signing',
      icon: keyUsages.statusList.icon,
      description: 'Create a key for signing revocation/suspension status lists.',
      hint: 'Create one per credential config to manage its lifecycle separately',
    },
    {
      value: 'access' as KeyUsageType,
      label: 'Access Certificate',
      icon: keyUsages.access.icon,
      description:
        'Prove your identity as an issuer/verifier to EUDI wallets, and as a client to authentic sources.',
      hint: 'Self-signed for development; with the registrar:manage role, request a trusted one from the EUDI Hub on the key page',
    },
    {
      value: 'authorizationServer' as KeyUsageType,
      label: 'Authorization Server',
      icon: keyUsages.authorizationServer.icon,
      description:
        'Create a key that signs the OAuth access tokens of your authorization servers. EUDIPLO creates one when the tenant has none.',
      hint: 'Choose it as the signing key of an authorization server; no certificate is involved',
    },
    {
      value: 'trustList' as KeyUsageType,
      label: 'Trust List Signing',
      icon: keyUsages.trustList.icon,
      description: 'Create a key for signing trust lists.',
      hint: 'For trust framework operators only',
    },
    {
      value: 'federation' as KeyUsageType,
      label: 'OpenID Federation Entity Key',
      icon: keyUsages.federation.icon,
      description:
        'Create a key that signs the entity configuration of your OpenID Federation entity.',
      hint: 'Only needed when this tenant takes part in an OpenID Federation',
    },
  ];

  // Key chain type options (shown for attestation and status list keys)
  keyChainTypeOptions = [
    {
      value: 'internalChain' as KeyChainTypeSelection,
      label: 'Key Chain with Root CA',
      recommended: true,
      icon: 'account_tree',
      description: 'Create a key chain with embedded root CA and a signing key under it.',
      hint: 'Suited for production. Verifiers trust its root CA, which stays the same when the signing key rotates.',
      features: [
        'Optional rotation (on by default)',
        'Embedded root CA',
        'Full lifecycle management',
      ],
    },
    {
      value: 'standalone' as KeyChainTypeSelection,
      label: 'Standalone Key',
      icon: 'key',
      description: 'Create a self-signed standalone key.',
      hint: 'For simple setups or external PKI integration.',
      features: ['Self-signed certificate', 'Manual certificate management', 'Simple setup'],
    },
    {
      value: 'externalCaChain' as KeyChainTypeSelection,
      label: 'External CA Chain',
      icon: 'verified',
      description: 'Import your CA key and certificate to issue the signing certificate.',
      hint: 'EUDIPLO creates the signing key under your CA and can rotate it, while your CA certificate stays the trust anchor.',
      features: [
        'External CA certificate',
        'Optional rotation (on by default)',
        'CA key remains managed',
      ],
    },
  ];

  // Access source options (shown for access keys)
  /** Where the key of a certificate from an external CA comes from. */
  readonly certificateSources: {
    value: ExternalCertificateSource;
    label: string;
    icon: string;
    description: string;
  }[] = [
    {
      value: 'import',
      label: 'Import key and certificate',
      icon: 'upload_file',
      description: 'Import a key and the certificate chain issued for it.',
    },
    {
      value: 'csr',
      label: 'Request with a CSR',
      icon: 'outgoing_mail',
      description: 'Create the key in EUDIPLO and request its certificate with a CSR.',
    },
  ];

  accessSourceOptions = [
    {
      value: 'selfSigned' as AccessSourceSelection,
      label: 'Self-Signed Certificate',
      icon: 'key',
      description: 'Create a self-signed access certificate for development or testing.',
      hint: 'Quick setup for development and testing. For a trusted certificate, request one from the EUDI Hub on the key page afterwards, which needs the registrar:manage role.',
    },
    {
      value: 'external' as AccessSourceSelection,
      label: 'External Certificate',
      icon: 'upload_file',
      description: 'Use a certificate issued by an external CA or PKI.',
      hint: 'Import a key with its certificate chain, or create the key here and request its certificate from your CA with a CSR.',
    },
  ];

  constructor(
    private readonly fb: FormBuilder,
    private readonly keyChainService: KeyChainService,
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly snackBar: MatSnackBar
  ) {
    // Step 1: Usage selection
    this.usageForm = this.fb.group({
      usage: ['', Validators.required],
    });

    // Step 2a: Key chain type selection (internal chain vs standalone, for attestation and status lists)
    this.caSourceForm = this.fb.group({
      keyChainType: ['internalChain', Validators.required],
    });

    // Step 2b: Access source selection (self-signed vs external)
    this.accessSourceForm = this.fb.group({
      accessSource: ['selfSigned', Validators.required],
    });

    // Step 3: Configuration
    this.configForm = this.fb.group({
      // Description for the key chain
      description: [''],
      // KMS provider for key storage/signing
      kmsProvider: ['db', Validators.required],
      // Signing algorithm; starts at the provider's default
      alg: ['ES256' as SigningAlgorithm, Validators.required],
      // Rotation settings (only for internal and external CA chains)
      rotationEnabled: [true],
      rotationIntervalDays: [30, rotationDaysValidators],
      certValidityDays: [365, rotationDaysValidators],
      // Validators.required marks the fields as required (asterisk, aria-required); requiredText
      // also refuses blank text.
      externalPrivateKey: ['', [Validators.required, requiredText]],
      externalCertificate: ['', [Validators.required, requiredText]],
      useExternalCertificate: [false],
      externalCertificateSource: ['import' as ExternalCertificateSource],
    });

    // Fields of the hidden Rotation Policy card must not block the form.
    this.usageForm.valueChanges.subscribe(() => this.syncRotationControls());
    this.caSourceForm.valueChanges.subscribe(() => this.syncRotationControls());
    this.configForm
      .get('rotationEnabled')!
      .valueChanges.subscribe(() => this.syncRotationControls());
    this.syncRotationControls();

    // The key and certificate fields are required only while the wizard imports them.
    merge(
      this.usageForm.valueChanges,
      this.caSourceForm.valueChanges,
      this.accessSourceForm.valueChanges,
      this.configForm.valueChanges
    ).subscribe(() => this.syncKeyMaterialValidators());
    this.syncKeyMaterialValidators();

    // Each provider offers its own algorithms: keep the chosen one if the new
    // provider offers it, else use the provider's default.
    this.configForm.get('kmsProvider')!.valueChanges.subscribe((provider: string) => {
      const alg = this.configForm.value.alg as SigningAlgorithm;
      if (!this.algorithmsOf(provider).includes(alg)) {
        this.configForm.patchValue(
          { alg: this.defaultAlgorithmOf(provider) },
          { emitEvent: false }
        );
      }
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }

  /**
   * The steps before Configure hold choices only; Configure holds what was typed, pasted or
   * read from a selected file.
   */
  hasUnsavedChanges(): boolean {
    return this.configForm.dirty;
  }

  /**
   * Enables the pasted key and certificate chain, which are required, only while the Configure
   * step shows them. A disabled control does not count for the form's validity, so a hidden
   * field keeps no error from blocking it, including the certificate input's own.
   */
  private syncKeyMaterialValidators(): void {
    for (const name of ['externalPrivateKey', 'externalCertificate']) {
      const control = this.configForm.get(name)!;
      if (this.importsExternalKey === control.enabled) continue;
      if (this.importsExternalKey) control.enable({ emitEvent: false });
      else control.disable({ emitEvent: false });
    }
  }

  /** Enables the interval and validity fields only while the Rotation Policy card shows them. */
  private syncRotationControls(): void {
    const toggle = (name: string, enabled: boolean) => {
      const control = this.configForm.get(name)!;
      if (enabled) control.enable({ emitEvent: false });
      else control.disable({ emitEvent: false });
    };
    toggle('certValidityDays', this.isInternalChain);
    toggle('rotationIntervalDays', this.rotationEnabled);
  }

  ngOnInit(): void {
    // Links that need one kind of key, such as the issuer settings, preselect its usage.
    const requestedUsage = this.route.snapshot.queryParamMap.get('usage');
    if (this.usageOptions.some((option) => option.value === requestedUsage)) {
      this.usageForm.get('usage')!.setValue(requestedUsage);
    }
    this.openedFromForm = openedFromForm(this.route.snapshot.queryParamMap);
    void this.loadKmsProviders();
  }

  /**
   * Load available KMS providers and preselect backend default provider.
   */
  async loadKmsProviders(): Promise<void> {
    this.isLoadingKmsProviders = true;
    try {
      const response = await this.keyChainService.getProviders();
      this.availableKmsProviders = response.providers || [];
      this.defaultKmsProvider = response.default || 'db';

      const requestedProvider = this.route.snapshot.queryParamMap.get('kmsProvider');
      const requestedIsValid =
        requestedProvider != null &&
        this.availableKmsProviders.some((p) => p.name === requestedProvider);

      const selected =
        (requestedIsValid ? requestedProvider : null) ||
        this.availableKmsProviders.find((p) => p.name === this.defaultKmsProvider)?.name ||
        this.availableKmsProviders[0]?.name ||
        'db';

      this.configForm.patchValue({ kmsProvider: selected });
      this.configForm.patchValue({ alg: this.defaultAlgorithmOf(selected) }, { emitEvent: false });
    } catch (error) {
      console.error('Failed to load KMS providers:', error);
      this.availableKmsProviders = [];
      this.defaultKmsProvider = 'db';
      this.configForm.patchValue({ kmsProvider: 'db' });
      openErrorSnackBar(
        this.snackBar,
        `${asSentence(getApiErrorMessage(error, 'Failed to load KMS providers'))} Falling back to db with ES256.`
      );
    } finally {
      this.isLoadingKmsProviders = false;
    }
  }

  get selectedUsage(): KeyUsageType | null {
    return this.usageForm.get('usage')?.value || null;
  }

  get selectedKeyChainType(): KeyChainTypeSelection {
    return this.caSourceForm.get('keyChainType')?.value || 'internalChain';
  }

  get selectedAccessSource(): AccessSourceSelection {
    return this.accessSourceForm.get('accessSource')?.value || 'selfSigned';
  }

  get showKeyChainTypeStep(): boolean {
    // Attestation and status list keys choose their key chain type, and with it rotation
    return this.selectedUsage === 'attestation' || this.selectedUsage === 'statusList';
  }

  get showAccessSourceStep(): boolean {
    return this.selectedUsage === 'access';
  }

  get showConfigStep(): boolean {
    return !!this.selectedUsage;
  }

  get isInternalChain(): boolean {
    return (
      this.showKeyChainTypeStep &&
      (this.selectedKeyChainType === 'internalChain' ||
        this.selectedKeyChainType === 'externalCaChain')
    );
  }

  get isExternalCaChain(): boolean {
    return this.showKeyChainTypeStep && this.selectedKeyChainType === 'externalCaChain';
  }

  get rotationEnabled(): boolean {
    // Rotation is optional for internal and external CA chains
    return this.isInternalChain && !!this.configForm.value.rotationEnabled;
  }

  /** Algorithms a provider offers for new key chains; ES256 while providers are unknown. */
  private algorithmsOf(providerName: string): SigningAlgorithm[] {
    const provider = this.availableKmsProviders.find((p) => p.name === providerName);
    return (provider?.capabilities.supportedAlgs ?? ['ES256']).filter(
      (alg): alg is SigningAlgorithm => alg in SIGNING_ALGORITHM_LABELS
    );
  }

  /** A provider's default algorithm, or the first it offers. */
  private defaultAlgorithmOf(providerName: string): SigningAlgorithm {
    const offered = this.algorithmsOf(providerName);
    const preferred = this.availableKmsProviders.find((p) => p.name === providerName)?.capabilities
      .defaultAlg;
    return offered.find((alg) => alg === preferred) ?? offered[0] ?? 'ES256';
  }

  /** Algorithms the selected provider offers for new key chains. */
  get algorithmOptions(): { value: SigningAlgorithm; label: string }[] {
    return this.algorithmsOf(this.configForm.value.kmsProvider).map((value) => ({
      value,
      label: SIGNING_ALGORITHM_LABELS[value],
    }));
  }

  /**
   * True when EUDIPLO generates the key, so the user picks its algorithm. An
   * imported key brings its own curve.
   */
  get showAlgorithm(): boolean {
    return !this.importsExternalKey;
  }

  get isExternalCertificate(): boolean {
    return (
      (this.selectedUsage === 'access' && this.selectedAccessSource === 'external') ||
      this.isExternalCaChain ||
      (!!this.selectedUsage &&
        this.selectedUsage !== 'access' &&
        // Federation and authorization server keys are published as JWKs; they need no certificate.
        this.selectedUsage !== 'federation' &&
        this.selectedUsage !== 'authorizationServer' &&
        !this.isInternalChain &&
        this.configForm.value.useExternalCertificate)
    );
  }

  /**
   * The key is created in EUDIPLO and its certificate requested with a CSR
   * on the key's page, instead of importing a key with its certificate.
   * An External CA Chain always imports the CA key.
   */
  get requestsCertificate(): boolean {
    return (
      this.isExternalCertificate &&
      !this.isExternalCaChain &&
      this.configForm.value.externalCertificateSource === 'csr'
    );
  }

  /** The key and certificate chain are pasted or loaded into the form. */
  get importsExternalKey(): boolean {
    return this.isExternalCertificate && !this.requestsCertificate;
  }

  /**
   * Get the appropriate next step label based on current selection.
   */
  getNextStepLabel(): string {
    if (!this.selectedUsage) return 'Next';
    if (this.showKeyChainTypeStep || this.showAccessSourceStep) return 'Next';
    return 'Configure Key';
  }

  /**
   * Handle usage selection and advance to next step.
   */
  onUsageNext(): void {
    this.stepper.next();
  }

  /**
   * Handle access source selection and advance to next step.
   */
  onAccessSourceNext(): void {
    this.stepper.next();
  }

  /** Create stays focusable while the key chain is created, so its tooltip says why it waits. */
  get createTooltip(): string {
    if (!this.isSubmitting) return '';
    return this.importsExternalKey ? 'Importing the key chain…' : 'Creating the key chain…';
  }

  /**
   * Create the key chain based on wizard selections.
   */
  async createKey(): Promise<void> {
    // `disabledInteractive` keeps Create clickable while it looks disabled.
    if (this.isSubmitting) return;
    if (this.configForm.invalid) {
      const control = (name: string) => this.configForm.get(name);
      showFieldsToFix(this.configForm, {
        snackBar: this.snackBar,
        injector: this.injector,
        container: () => this.configFormElement?.nativeElement,
        sections: [
          { name: 'Basic Settings', controls: ['kmsProvider', 'alg'].map(control) },
          {
            name: 'Certificate',
            controls: ['externalPrivateKey', 'externalCertificate'].map(control),
          },
          {
            name: 'Rotation Policy',
            controls: ['rotationIntervalDays', 'certValidityDays'].map(control),
          },
        ],
      });
      return;
    }
    this.isSubmitting = true;

    try {
      const usage = this.selectedUsage!;
      const description = this.configForm.value.description?.trim();

      if (this.importsExternalKey) {
        await this.importExternalKey(usage, description);
        return;
      }

      const createDto = this.createRequest(usage, description);

      const result = await this.keyChainService.create(createDto);
      this.configForm.markAsPristine();

      // The key cannot sign before its certificate is stored, which its page requests.
      if (this.requestsCertificate) {
        this.snackBar.open(
          this.openedFromForm
            ? 'Key created. Create its CSR on this page and store the certificate your CA issues, then return to the tab with your form.'
            : 'Key created. Create its CSR on this page and store the certificate your CA issues.',
          'Close',
          { duration: this.openedFromForm ? 12000 : 8000 }
        );
        this.router.navigate(['/keys', result.id], {
          queryParams: { certificate: 'request' },
        });
      } else if (this.openedFromForm) {
        this.returnToForm(result.id, `Key chain "${createDto.description}" created`);
      } else {
        // Show success message with next steps
        this.showSuccessMessage(usage);
        this.router.navigate(['/keys', result.id]);
      }
    } catch (error) {
      console.error('Error creating key chain:', error);
      const fallback = this.importsExternalKey
        ? 'Failed to import key chain'
        : 'Failed to create key chain';
      openErrorSnackBar(this.snackBar, getApiErrorMessage(error, fallback));
    } finally {
      this.isSubmitting = false;
    }
  }

  /** The request that creates the key chain the wizard describes, without key material. */
  private createRequest(usage: KeyUsageType, description?: string): KeyChainCreateDto {
    return {
      usageType: usage,
      type: usage === 'access' || !this.isInternalChain ? 'standalone' : 'internalChain',
      description: description || this.getDefaultDescription(),
      kmsProvider: this.configForm.value.kmsProvider || this.defaultKmsProvider || 'db',
      alg: this.configForm.value.alg || undefined,
      rotationPolicy: this.rotationPolicy(),
    };
  }

  /** Imports the pasted key and certificate chain and opens the imported key chain. */
  private async importExternalKey(usage: KeyUsageType, description?: string): Promise<void> {
    const importDto: KeyChainImportDto = {
      ...this.parseExternalPrivateKey(),
      usageType: usage,
      // Without type, the backend guesses from rotationPolicy and the certificate.
      type: this.isExternalCaChain ? 'internalChain' : 'standalone',
      description: description || this.getDefaultDescription(),
      kmsProvider: this.configForm.value.kmsProvider || this.defaultKmsProvider || 'db',
      crt: this.parseCertificateChain(this.configForm.value.externalCertificate),
      // certValidityDays also sets the validity of the first signing certificate.
      rotationPolicy: this.isExternalCaChain ? this.rotationPolicy() : undefined,
    };
    const result = await this.keyChainService.import(importDto);
    this.configForm.markAsPristine();
    if (this.openedFromForm) {
      this.returnToForm(result.id, `Key chain "${importDto.description}" imported`);
      return;
    }
    this.snackBar.open(
      this.isExternalCaChain
        ? 'CA imported and signing key created.'
        : 'Key and certificate imported.',
      'Close',
      { duration: 5000 }
    );
    this.router.navigate(['/keys', result.id]);
  }

  /** The rotation policy of the Rotation Policy card; the interval only with rotation. */
  private rotationPolicy(): NonNullable<KeyChainCreateDto['rotationPolicy']> {
    return {
      enabled: this.rotationEnabled,
      intervalDays: this.rotationEnabled ? this.configForm.value.rotationIntervalDays : undefined,
      certValidityDays: this.configForm.value.certValidityDays,
    };
  }

  /**
   * Shows the new key chain in place of the wizard and says to return to the
   * form that opened it, without offering pages that would take this tab away.
   * A user who left the wizard meanwhile gets the outcome in a snackbar and
   * stays where they are.
   */
  private returnToForm(id: string, heading: string): void {
    if (this.destroyed) {
      this.snackBar.open(`${heading}.`, 'Close', { duration: 5000 });
      return;
    }
    this.createdForForm = { id, heading };
  }

  private showSuccessMessage(usage: KeyUsageType): void {
    if (usage === 'attestation') {
      if (this.isInternalChain) {
        this.snackBar
          .open(
            'Key chain created with embedded root CA! Next: Create a status list key.',
            'Create Status List Key',
            { duration: 8000 }
          )
          .onAction()
          .subscribe(() => {
            this.router.navigate(['/keys/create'], { queryParams: { usage: 'statusList' } });
          });
      } else {
        this.snackBar.open(
          'Standalone key created! You can configure certificates in the key details.',
          'View Key',
          { duration: 5000 }
        );
      }
    } else if (usage === 'statusList') {
      this.snackBar.open(
        'Status list key created! Your credential config setup is complete.',
        'View Key',
        { duration: 5000 }
      );
    } else if (usage === 'access') {
      this.snackBar.open(
        'Access certificate created! You can use this for wallet communication.',
        'View Key',
        { duration: 5000 }
      );
    } else if (usage === 'trustList') {
      this.snackBar
        .open(
          'Trust list key created! You can now configure your trust list.',
          'Go to Trust List',
          { duration: 5000 }
        )
        .onAction()
        .subscribe(() => {
          this.router.navigate(['/trust-list']);
        });
    } else if (usage === 'authorizationServer') {
      this.snackBar.open(
        'Authorization server key created! Choose it as the signing key of an authorization server in the issuance configuration.',
        'Close',
        { duration: 5000 }
      );
    } else if (usage === 'federation') {
      this.snackBar.open(
        'Federation key created! Your trust anchor needs its public key for the subordinate statement.',
        'View Key',
        { duration: 5000 }
      );
    }
  }

  /**
   * Generate a default description based on selections.
   */
  getDefaultDescription(): string {
    const usage = this.selectedUsage;

    if (usage === 'trustList') return 'Trust List Signing Key';
    if (usage === 'statusList') return 'Status List Signing Key';
    if (usage === 'attestation') return 'Credential Signing Key';
    if (usage === 'access') return 'Access Certificate';
    if (usage === 'federation') return 'OpenID Federation Entity Key';
    if (usage === 'authorizationServer') return 'Authorization Server Key';
    return 'Key';
  }

  /**
   * Get summary text for review.
   */
  getSummary(): { label: string; value: string }[] {
    const summary = [];
    const usage = this.usageOptions.find((u) => u.value === this.selectedUsage);

    summary.push({ label: 'Usage', value: usage?.label || '' });

    if (this.showKeyChainTypeStep) {
      const keyChainType = this.keyChainTypeOptions.find(
        (c) => c.value === this.selectedKeyChainType
      );
      summary.push({ label: 'Key Chain Type', value: keyChainType?.label || '' });
    }

    if (this.selectedUsage === 'access') {
      summary.push({ label: 'Certificate', value: this.getCertificateSourceLabel() });
    }

    if (this.configForm.value.description) {
      summary.push({ label: 'Description', value: this.configForm.value.description });
    }

    const selectedKmsProvider = this.configForm.value.kmsProvider;
    if (selectedKmsProvider) {
      const providerInfo = this.availableKmsProviders.find((p) => p.name === selectedKmsProvider);
      summary.push({
        label: 'KMS Provider',
        value: providerInfo ? `${providerInfo.name} (${providerInfo.type})` : selectedKmsProvider,
      });
    }

    const algorithm = this.algorithmSummary();
    if (algorithm) summary.push({ label: 'Algorithm', value: algorithm });

    if (this.isInternalChain) {
      summary.push({
        label: 'Type',
        value: this.isExternalCaChain
          ? 'External CA Chain (Your CA + Signing Key)'
          : 'Internal Chain (Root CA + Signing Key)',
      });
      if (this.rotationEnabled) {
        summary.push({
          label: 'Rotation Interval',
          value: `${this.configForm.value.rotationIntervalDays} days`,
        });
      } else {
        summary.push({ label: 'Rotation', value: 'Off' });
      }
      summary.push({
        label: 'Certificate Validity',
        value: `${this.configForm.value.certValidityDays} days`,
      });
    } else {
      summary.push({
        label: 'Type',
        value: this.getKeyTypeLabel(),
      });
    }

    return summary;
  }

  /** The summary's algorithm, unless an imported key brings its own. */
  private algorithmSummary(): string | undefined {
    if (!this.showAlgorithm) return undefined;
    const alg = this.configForm.value.alg as SigningAlgorithm;
    return SIGNING_ALGORITHM_LABELS[alg] ?? alg;
  }

  private getCertificateSourceLabel(): string {
    if (this.selectedAccessSource === 'external') return 'External Certificate';
    return 'Self-Signed';
  }

  private getKeyTypeLabel(): string {
    if (this.selectedUsage === 'federation' || this.selectedUsage === 'authorizationServer') {
      return 'Standalone key (published as JWK)';
    }
    if (this.requestsCertificate) return 'Standalone (Certificate requested with a CSR)';
    return this.isExternalCertificate
      ? 'Standalone (External Certificate)'
      : 'Standalone (Self-signed)';
  }

  private parseExternalPrivateKey(): Pick<KeyChainImportDto, 'key' | 'keyPem'> {
    const value = this.configForm.value.externalPrivateKey.trim();
    if (value.includes('-----BEGIN PRIVATE KEY-----')) {
      return { keyPem: value };
    }

    try {
      const key = JSON.parse(value);
      if (!key || typeof key !== 'object' || !key.kty || !key.x || !key.y || !key.crv || !key.d) {
        throw new Error('Invalid private JWK');
      }
      return { key: key as NonNullable<KeyChainImportDto['key']> };
    } catch {
      throw new Error('The external private key must be a valid EC private JWK or PKCS#8 PEM key.');
    }
  }

  private parseCertificateChain(value: string): string[] {
    const certificates = readCertificates(value);
    if (!certificates) {
      throw new Error('Enter X.509 certificates as PEM or Base64 DER, or load certificate files.');
    }
    return certificates.map(certificatePem);
  }

  async onPrivateKeyFileSelected(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const control = this.configForm.get('externalPrivateKey')!;
    control.setValue(await file.text());
    // A selected file fills the field without marking it dirty.
    control.markAsDirty();
  }
}
