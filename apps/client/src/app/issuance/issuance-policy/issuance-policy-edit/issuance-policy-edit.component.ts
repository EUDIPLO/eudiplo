import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  OnInit,
  ViewChild,
} from '@angular/core';
import {
  type AbstractControl,
  FormControl,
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
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import type { PresentationConfig, TrustList } from '@eudiplo/sdk-core';
import { showFieldsToFix } from '../../../common/field-to-fix.util';
import { focusAfterRenderIfLost } from '../../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../../common/load-error.component';
import {
  loadSource,
  reportSourceFailures,
  type SourceLoadState,
} from '../../../common/load-source';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../../config-portability/config-ownership-notice.component';
import { PresentationManagementService } from '../../../presentation/presentation-config/presentation-management.service';
import { JwtService } from '../../../services/jwt.service';
import type { PageWithUnsavedChanges } from '../../../services/unsaved-changes.service';
import { TrustListService } from '../../../trust-list/trust-list.service';
import { getApiErrorMessage, hasHttpStatus } from '../../../utils/error-message';
import { openErrorSnackBar } from '../../../utils/error-snackbar';
import { fieldErrorMessage, showIssuesAtFields } from '../../../utils/form-errors';
import {
  ISSUANCE_MODES,
  type IssuanceMode,
  type IssuancePolicyRules,
  KEY_STORAGE_LEVELS,
  POLICY_ID_PATTERN,
  POLICY_OID_PATTERN,
} from '../issuance-policy-rules';
import { type IssuancePolicy, IssuancePolicyService } from '../issuance-policy.service';

/** The sources of the options of the form's selects. */
type PolicySource = 'presentationConfigs' | 'trustLists';

/** The boolean rules, each a switch of the form. */
const BOOLEAN_RULES = [
  'walletAttestationRequired',
  'keyAttestationRequired',
  'statusManagementRequired',
] as const;

/** Accepts an OID as the backend does, around spaces that saving trims; an empty value passes. */
function oidValidator(control: AbstractControl): ValidationErrors | null {
  const value = `${control.value ?? ''}`.trim();
  return !value || POLICY_OID_PATTERN.test(value) ? null : { oid: true };
}

/** A value with its object keys sorted, so two rule sets compare by content. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, member: unknown) =>
    member && typeof member === 'object' && !Array.isArray(member)
      ? Object.fromEntries(
          Object.entries(member as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
        )
      : member
  );
}

@Component({
  selector: 'app-issuance-policy-edit',
  imports: [
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    MatSlideToggleModule,
    MatSnackBarModule,
    MatTooltipModule,
    ReactiveFormsModule,
    RouterModule,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    LoadErrorComponent,
  ],
  templateUrl: './issuance-policy-edit.component.html',
  styleUrl: './issuance-policy-edit.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class IssuancePolicyEditComponent implements OnInit, PageWithUnsavedChanges {
  readonly keyStorageLevels = KEY_STORAGE_LEVELS;
  readonly issuanceModes = ISSUANCE_MODES;

  readonly form = new FormGroup({
    id: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(255),
        Validators.pattern(POLICY_ID_PATTERN),
      ],
    }),
    oid: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(255), oidValidator],
    }),
    description: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(1000)],
    }),
    rules: new FormGroup({
      requiredPresentationConfigId: new FormControl('', { nonNullable: true }),
      walletAttestationRequired: new FormControl(false, { nonNullable: true }),
      acceptedWalletProviderTrustListIds: new FormControl<string[]>([], { nonNullable: true }),
      keyAttestationRequired: new FormControl(false, { nonNullable: true }),
      acceptedKeyStorageLevels: new FormControl<string[]>([], { nonNullable: true }),
      maxCredentialLifetimeSeconds: new FormControl<number | null>(null, {
        validators: [Validators.min(1), Validators.pattern(/^\d+$/)],
      }),
      statusManagementRequired: new FormControl(false, { nonNullable: true }),
      issuanceMode: new FormControl<IssuanceMode | ''>('', { nonNullable: true }),
    }),
  });

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly service = inject(IssuancePolicyService);
  private readonly presentations = inject(PresentationManagementService);
  private readonly trustListService = inject(TrustListService);
  private readonly jwt = inject(JwtService);
  private readonly injector = inject(Injector);

  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;
  /** Holds the fields; Save focuses the first invalid one. */
  @ViewChild('formElement', { read: ElementRef })
  private readonly formElement?: ElementRef<HTMLFormElement>;

  /** ID of the policy being edited; unset when creating one. */
  policyId: string | null = null;
  /** The policy as stored, to send only what changed. */
  private stored?: IssuancePolicy;
  loading = false;
  /** Set when the policy to edit could not be loaded, so no empty form is shown. */
  loadError = '';
  /** While a save runs, so a second click does not send it again. */
  saving = false;

  /**
   * Verification configs are read with presentation:read; without it the
   * required presentation is typed as an ID.
   */
  readonly canReadPresentationConfigs = this.jwt.hasRole('presentation:read');
  presentationConfigs: PresentationConfig[] = [];
  trustLists: TrustList[] = [];
  readonly loadState: Record<PolicySource, SourceLoadState> = {
    presentationConfigs: 'loading',
    trustLists: 'loading',
  };

  private readonly sources: Record<PolicySource, () => ReturnType<typeof loadSource>> = {
    presentationConfigs: () =>
      loadSource(this.loadState, 'presentationConfigs', 'verification configs', async () => {
        this.presentationConfigs = await this.presentations.loadConfigurations();
      }),
    trustLists: () =>
      loadSource(this.loadState, 'trustLists', 'trust lists', async () => {
        this.trustLists = (await this.trustListService.getAll()) ?? [];
      }),
  };

  get isEditMode(): boolean {
    return !!this.policyId;
  }

  ngOnInit(): void {
    const sources: PolicySource[] = this.canReadPresentationConfigs
      ? ['presentationConfigs', 'trustLists']
      : ['trustLists'];
    void Promise.all(sources.map((source) => this.sources[source]())).then((failures) =>
      reportSourceFailures(this.snackBar, failures)
    );

    this.policyId = this.route.snapshot.paramMap.get('id');
    if (this.policyId) {
      this.form.controls.id.disable();
      void this.load();
    }
  }

  /** Loads the options of one select again, keeping what the user entered. */
  async retrySource(source: PolicySource): Promise<void> {
    reportSourceFailures(this.snackBar, [await this.sources[source]()]);
  }

  async load(): Promise<void> {
    if (!this.policyId) return;
    const retrying = this.loadError !== '';
    this.loading = true;
    this.loadError = '';
    try {
      const policy = await this.service.getById(this.policyId);
      this.stored = policy;
      const rules = policy.rules ?? {};
      this.form.patchValue({
        id: policy.id,
        oid: policy.oid,
        description: policy.description ?? '',
        rules: {
          requiredPresentationConfigId: rules.requiredPresentationConfigId ?? '',
          walletAttestationRequired: rules.walletAttestationRequired ?? false,
          acceptedWalletProviderTrustListIds: rules.acceptedWalletProviderTrustListIds ?? [],
          keyAttestationRequired: rules.keyAttestationRequired ?? false,
          acceptedKeyStorageLevels: rules.acceptedKeyStorageLevels ?? [],
          maxCredentialLifetimeSeconds: rules.maxCredentialLifetimeSeconds ?? null,
          statusManagementRequired: rules.statusManagementRequired ?? false,
          issuanceMode: rules.issuanceMode ?? '',
        },
      });
    } catch (error) {
      this.loadError = getApiErrorMessage(error, 'Failed to load the issuance policy');
    } finally {
      this.loading = false;
    }
    // The retry removed the error card with its focused Retry button.
    if (retrying && !this.loadError)
      focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
  }

  /** The stored presentation config ID stays an option while the list misses it. */
  get presentationConfigOptions(): { id: string; label: string }[] {
    const options = this.presentationConfigs.map((config) => ({
      id: config.id,
      label: config.description ? `${config.description} (${config.id})` : config.id,
    }));
    const selected = this.form.controls.rules.controls.requiredPresentationConfigId.value;
    if (selected && !options.some((option) => option.id === selected))
      options.push({ id: selected, label: selected });
    return options;
  }

  /** The selected trust lists stay options while the list misses them. */
  get trustListOptions(): { id: string; label: string }[] {
    const options = this.trustLists.map((list) => ({
      id: list.id,
      label: list.description ? `${list.description} (${list.id})` : list.id,
    }));
    for (const id of this.form.controls.rules.controls.acceptedWalletProviderTrustListIds.value)
      if (!options.some((option) => option.id === id)) options.push({ id, label: id });
    return options;
  }

  /** The offered key storage levels; a stored level the forms do not offer stays an option. */
  get keyStorageLevelOptions(): { value: string; label: string }[] {
    const options = [...this.keyStorageLevels];
    for (const value of this.form.controls.rules.controls.acceptedKeyStorageLevels.value)
      if (!options.some((option) => option.value === value)) options.push({ value, label: value });
    return options;
  }

  /**
   * True when the accepted levels leave out every level a credential config can require, so no
   * configuration under the policy can meet it.
   */
  get keyStorageLevelsUnreachable(): boolean {
    const accepted = this.form.controls.rules.controls.acceptedKeyStorageLevels.value;
    return (
      accepted.length > 0 &&
      !accepted.some((value) => this.keyStorageLevels.some((level) => level.value === value))
    );
  }

  /** The hint of the chosen issuance mode. */
  get issuanceModeHint(): string {
    const mode = this.form.controls.rules.controls.issuanceMode.value;
    return (
      this.issuanceModes.find((option) => option.value === mode)?.hint ??
      'Not set: credentials are issued as their attribute provider decides.'
    );
  }

  /** True when the chosen mode cannot be named by a credential configuration yet. */
  get reservedModeChosen(): boolean {
    return this.form.controls.rules.controls.issuanceMode.value === 'deferred-with-approval';
  }

  /**
   * The rules as the backend takes them: a rule left empty is left out. A switch that is off
   * keeps an explicit `false` the stored policy had, so an unchanged form does not change the
   * rules.
   */
  private buildRules(): IssuancePolicyRules {
    const value = this.form.controls.rules.getRawValue();
    const before = this.stored?.rules ?? {};
    const rules: IssuancePolicyRules = {};
    const presentation = value.requiredPresentationConfigId.trim();
    if (presentation) rules.requiredPresentationConfigId = presentation;
    for (const rule of BOOLEAN_RULES) {
      if (value[rule]) rules[rule] = true;
      else if (before[rule] === false) rules[rule] = false;
    }
    if (value.acceptedWalletProviderTrustListIds.length)
      rules.acceptedWalletProviderTrustListIds = value.acceptedWalletProviderTrustListIds;
    if (value.acceptedKeyStorageLevels.length)
      rules.acceptedKeyStorageLevels = value.acceptedKeyStorageLevels;
    if (
      value.maxCredentialLifetimeSeconds !== null &&
      `${value.maxCredentialLifetimeSeconds}` !== ''
    )
      rules.maxCredentialLifetimeSeconds = Number(value.maxCredentialLifetimeSeconds);
    if (value.issuanceMode) rules.issuanceMode = value.issuanceMode;
    return rules;
  }

  /**
   * Whether saving starts a new version: the backend counts a change of the OID or the
   * rules, not of the description.
   */
  get startsNewVersion(): boolean {
    if (!this.stored) return false;
    return (
      this.form.controls.oid.value.trim() !== this.stored.oid ||
      canonical(this.buildRules()) !== canonical(this.stored.rules ?? {})
    );
  }

  /** Save stays focusable while a save runs, so its tooltip says why it waits. */
  get saveTooltip(): string {
    return this.saving ? 'Saving the issuance policy…' : '';
  }

  hasUnsavedChanges(): boolean {
    return this.form.dirty;
  }

  async onSubmit(): Promise<void> {
    // `disabledInteractive` keeps Save clickable while it looks disabled.
    if (this.saving) return;
    if (this.form.invalid) {
      this.showFieldsToFix();
      return;
    }
    this.saving = true;
    try {
      const saved = await this.save();
      this.form.markAsPristine();
      this.snackBar.open(
        this.policyId
          ? `Issuance policy updated (version ${saved.version})`
          : 'Issuance policy created',
        'Close',
        { duration: 3000 }
      );
      await this.router.navigate(['/issuance-policies', saved.id]);
    } catch (error) {
      this.showSaveError(error);
    } finally {
      this.saving = false;
    }
  }

  private showFieldsToFix(): void {
    const { id, oid, description, rules } = this.form.controls;
    showFieldsToFix(this.form, {
      snackBar: this.snackBar,
      injector: this.injector,
      container: () => this.formElement?.nativeElement,
      sections: [
        { name: 'Policy', controls: [id, oid, description] },
        { name: 'Rules', controls: [rules] },
      ],
    });
  }

  /** Creates the policy, or updates it with only what changed. */
  private save(): Promise<IssuancePolicy> {
    const value = this.form.getRawValue();
    const oid = value.oid.trim();
    const description = value.description.trim() || null;
    const rules = this.buildRules();
    if (!this.policyId || !this.stored) {
      return this.service.create({ id: value.id.trim(), oid, description, rules });
    }
    // Only what changed, so a description alone keeps the version.
    const body: Parameters<IssuancePolicyService['update']>[1] = {};
    if (oid !== this.stored.oid) body.oid = oid;
    if (description !== (this.stored.description ?? null)) body.description = description;
    if (canonical(rules) !== canonical(this.stored.rules ?? {})) body.rules = rules;
    return this.service.update(this.policyId, body);
  }

  private showSaveError(error: unknown): void {
    // A 400 names each rule a credential config or the issuer settings contradict.
    const message = showIssuesAtFields(
      this.form,
      error,
      this.policyId
        ? 'Failed to update the issuance policy'
        : 'Failed to create the issuance policy'
    );
    if (this.policyId && hasHttpStatus(error, 409)) {
      // Someone else changed the policy meanwhile: offer its stored state.
      openErrorSnackBar(this.snackBar, message, 'Reload policy')
        .onAction()
        .subscribe(() => void this.reloadStored());
      return;
    }
    openErrorSnackBar(this.snackBar, message);
  }

  /** Loads the stored policy again, replacing the changes the backend refused. */
  async reloadStored(): Promise<void> {
    await this.load();
    if (this.loadError) return;
    this.form.markAsPristine();
    // The snackbar's action held the focus; continue from the heading.
    focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
  }

  /** Message under a field: the backend's issue, else the local validator's message. */
  fieldError(path: string, localMessage = ''): string {
    return fieldErrorMessage(this.form.get(path), localMessage);
  }

  get idError(): string {
    const control = this.form.controls.id;
    if (control.hasError('required')) return 'ID is required';
    if (control.hasError('pattern')) return "Use only letters, digits, '.', '_' and '-'";
    if (control.hasError('maxlength')) return 'Use at most 255 characters';
    return this.fieldError('id');
  }

  get oidError(): string {
    const control = this.form.controls.oid;
    if (control.hasError('required')) return 'OID is required';
    if (control.hasError('maxlength')) return 'Use at most 255 characters';
    if (control.hasError('oid'))
      return 'Enter a dotted decimal OID starting with 0, 1 or 2, such as 1.3.6.1.4.1.99999.1';
    return this.fieldError('oid');
  }

  get descriptionError(): string {
    if (this.form.controls.description.hasError('maxlength')) return 'Use at most 1000 characters';
    return this.fieldError('description');
  }

  get lifetimeError(): string {
    const control = this.form.controls.rules.controls.maxCredentialLifetimeSeconds;
    if (control.hasError('min') || control.hasError('pattern'))
      return 'Enter a whole number of seconds, at least 1';
    return this.fieldError('rules.maxCredentialLifetimeSeconds');
  }
}
