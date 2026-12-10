import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../config-portability/config-ownership-notice.component';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  type OnInit,
  type QueryList,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  type AbstractControl,
  FormArray,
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
import { MatRadioModule } from '@angular/material/radio';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import type { CreateSecretDto, UpdateSecretDto } from '@eudiplo/sdk-core';
import { merge } from 'rxjs';
import {
  firstFieldWithError,
  focusFieldToFix,
  showFieldsToFix,
} from '../../common/field-to-fix.util';
import { focusAfterRenderIfLost, focusRowAfterRemoval } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import {
  type CreatedForForm,
  openedFromForm as isOpenedFromForm,
} from '../../common/return-to-form';
import { ReturnToFormComponent } from '../../common/return-to-form.component';
import type { PageWithUnsavedChanges } from '../../services/unsaved-changes.service';
import { getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { fieldErrorMessage, showIssuesAtFields } from '../../utils/form-errors';
import {
  canNameSecret,
  ENV_NAME_PATTERN,
  MAX_DESTINATIONS,
  SECRET_USE_NOTICE,
  originOf,
  originValidator,
  SECRET_FIELD_GROUPS,
  SECRET_FIELDS,
  type Secret,
  SECRET_ID_PATTERN,
  secretIdRouteValidator,
  clientSecretAloneValidator,
  FIELDS_WITHOUT_ORIGIN,
  type SecretField,
  secretFieldLabel,
  secretFieldText,
  type SecretSourceType,
  type SecretUse,
  secretUsesText,
  SOURCE_LABELS,
  sourcePayload,
  type ValueRequirement,
  narrows,
  VAULT_KEY_PATTERN,
  VAULT_PATH_PATTERN,
  VAULT_SEGMENT_PATTERN,
  valueRequirement,
} from '../secret-form';
import { SecretService } from '../secret.service';
import { DocsLinkComponent } from '../../docs/docs-link.component';

/** Longest stored value the backend accepts: a PEM key or a token fits, a file does not. */
const MAX_VALUE_LENGTH = 16_384;

/** The fields of each source; the others are disabled, so they neither validate nor send. */
const SOURCE_FIELDS: Record<SecretSourceType, string[]> = {
  stored: ['value'],
  env: ['name'],
  vault: ['mount', 'path', 'key', 'version'],
};

@Component({
  selector: 'app-secret-create',
  imports: [
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatRadioModule,
    MatSelectModule,
    MatTooltipModule,
    RouterModule,
    LoadErrorComponent,
    ReturnToFormComponent,
    DocsLinkComponent,
  ],
  templateUrl: './secret-create.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './secret-create.component.scss',
})
export class SecretCreateComponent implements OnInit, PageWithUnsavedChanges {
  /** The fields in two groups: those that can name a secret today, and those that cannot yet. */
  readonly fieldGroups = SECRET_FIELD_GROUPS;
  /** Set when a form in another tab opened this page, which then stays after the create. */
  private openedFromForm = false;
  /** The secret created for such a form; the page shows the way back instead of the form. */
  createdForForm: CreatedForForm | undefined;
  readonly fieldLabel = secretFieldLabel;
  readonly sourceLabels = SOURCE_LABELS;
  readonly sourceTypes: SecretSourceType[] = ['stored', 'env', 'vault'];
  readonly maxDestinations = MAX_DESTINATIONS;
  readonly useNotice = SECRET_USE_NOTICE;

  readonly form = new FormGroup({
    id: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.pattern(SECRET_ID_PATTERN),
        secretIdRouteValidator,
      ],
    }),
    description: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(500)],
    }),
    source: new FormGroup({
      type: new FormControl<SecretSourceType>('stored', { nonNullable: true }),
      value: new FormControl('', {
        nonNullable: true,
        validators: [
          (control: AbstractControl): ValidationErrors | null =>
            this.valueRequired && !control.value ? { required: true } : null,
          Validators.maxLength(MAX_VALUE_LENGTH),
        ],
      }),
      name: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(ENV_NAME_PATTERN)],
      }),
      mount: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.maxLength(255),
          Validators.pattern(VAULT_SEGMENT_PATTERN),
        ],
      }),
      path: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.maxLength(1024),
          Validators.pattern(VAULT_PATH_PATTERN),
        ],
      }),
      key: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.maxLength(255),
          Validators.pattern(VAULT_KEY_PATTERN),
        ],
      }),
      version: new FormControl<number | null>(null, {
        validators: [Validators.min(1), Validators.max(999_999_999), Validators.pattern(/^\d+$/)],
      }),
    }),
    uses: new FormControl<SecretField[]>([], {
      nonNullable: true,
      validators: [Validators.required, clientSecretAloneValidator],
    }),
    /** Only the listed origins, or any address (`allowAnyDestination`). */
    destinationMode: new FormControl<'origins' | 'any'>('origins', { nonNullable: true }),
    destinations: new FormArray<FormControl<string>>([], [Validators.required, uniqueOrigins]),
  });

  create = true;
  /** The secret being edited, once it has loaded; what widening the reach is measured from. */
  loaded: Secret | undefined;
  /** While a save runs, so a second click does not send it again. */
  saving = false;
  /** While the secret to edit loads; saving before would overwrite it with a blank form. */
  loading = false;
  /** Set when the secret to edit could not be loaded; the form stays hidden. */
  loadError = '';

  @ViewChild('pageHeading', { read: ElementRef })
  private readonly pageHeading?: ElementRef<HTMLElement>;
  @ViewChild('formElement', { read: ElementRef })
  private readonly formElement?: ElementRef<HTMLFormElement>;
  @ViewChildren('destinationInput') private readonly destinationInputs?: QueryList<
    ElementRef<HTMLInputElement>
  >;
  @ViewChild('addDestinationButton', { read: ElementRef })
  private readonly addDestinationButton?: ElementRef<HTMLElement>;

  private readonly service = inject(SecretService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly injector = inject(Injector);

  constructor() {
    const { source, uses, destinations, destinationMode } = this.form.controls;
    this.applySourceType(source.controls.type.value);
    destinationMode.valueChanges
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((mode) => this.applyDestinationMode(mode));
    source.controls.type.valueChanges
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((type) => this.applySourceType(type));
    // Whether the value is required depends on the source, the fields and the origins.
    merge(
      source.controls.type.valueChanges,
      uses.valueChanges,
      destinations.valueChanges,
      destinationMode.valueChanges
    )
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => source.controls.value.updateValueAndValidity({ emitEvent: false }));
  }

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.create = false;
      this.form.controls.id.disable();
      this.load(id);
    } else {
      // A new secret lists at least one origin unless it allows any address.
      this.destinations.push(this.destinationControl());
      // A form in another tab links here with the field it needs the secret for.
      const query = this.route.snapshot.queryParamMap;
      this.openedFromForm = !!query && isOpenedFromForm(query);
      const field = query?.get('uses');
      if (field && (SECRET_FIELDS as string[]).includes(field)) {
        this.form.controls.uses.setValue([field as SecretField]);
      }
      this.form.markAsPristine();
    }
  }

  /** The resources that name the secret being edited. */
  get usedBy(): SecretUse[] {
    return this.loaded?.usedBy ?? [];
  }

  /** Those resources in a sentence, such as `webhook endpoint 'shop'`. */
  get usedByText(): string {
    return secretUsesText(this.usedBy);
  }

  /**
   * Whether the change takes away a field, an origin or any address while entries name the
   * secret, which may then stop sending its value.
   */
  get narrowsUse(): boolean {
    if (!this.loaded || this.usedBy.length === 0) return false;
    const { uses, destinations, destinationMode } = this.form.getRawValue();
    const any = destinationMode === 'any';
    return narrows(this.loaded, {
      uses,
      destinations: any ? [] : destinations.map((entry) => entry.trim()).filter(Boolean),
      allowAnyDestination: any,
    });
  }

  /** Whether the value may go to any address, which the form warns about. */
  get allowsAnyDestination(): boolean {
    return this.form.controls.destinationMode.value === 'any';
  }

  /** The chosen fields whose value goes to no origin, such as a client secret, by their labels. */
  get fieldsWithoutOrigin(): string {
    return (this.form.controls.uses.value ?? [])
      .filter((field) => (FIELDS_WITHOUT_ORIGIN as readonly string[]).includes(field))
      .map((field) => secretFieldLabel(field))
      .join(', ');
  }

  get destinations(): FormArray<FormControl<string>> {
    return this.form.controls.destinations;
  }

  get sourceType(): SecretSourceType {
    return this.form.controls.source.controls.type.value;
  }

  /** Why the value must be entered, or undefined when an empty field keeps the stored value. */
  get requirement(): ValueRequirement {
    const { uses, destinations, destinationMode } = this.form.getRawValue();
    const any = destinationMode === 'any';
    return valueRequirement(this.create ? undefined : this.loaded, {
      type: this.sourceType,
      uses,
      destinations: any ? [] : destinations.map((entry) => entry.trim()).filter(Boolean),
      allowAnyDestination: any,
    });
  }

  get valueRequired(): boolean {
    // Read while the form is built, before `form` exists.
    return !this.form || this.requirement !== undefined;
  }

  /** Whether saving deletes the stored value, because the secret now reads it from elsewhere. */
  get dropsStoredValue(): boolean {
    return this.loaded?.source.type === 'stored' && this.sourceType !== 'stored';
  }

  /** Name of the page the back link and Cancel lead to: the secret being edited, or the list. */
  get backLabel(): string {
    if (this.create) return 'Secrets';
    return this.loaded?.id ?? 'Secret';
  }

  retryLoad(): void {
    this.load(this.route.snapshot.paramMap.get('id')!, true);
  }

  private load(id: string, retry = false): void {
    this.loading = true;
    this.loadError = '';
    this.service
      .getById(id)
      .then(
        (secret) => {
          this.fill(secret);
          // The Retry button is gone with the error card.
          if (retry) focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
        },
        (error) => {
          console.error('Load error:', error);
          this.loadError = getApiErrorMessage(error, 'Failed to load secret');
        }
      )
      .finally(() => (this.loading = false));
  }

  private fill(secret: Secret): void {
    this.loaded = secret;
    this.destinations.clear();
    for (const origin of secret.destinations ?? []) {
      this.destinations.push(this.destinationControl(origin));
    }
    const source = secret.source;
    this.form.patchValue({
      id: secret.id,
      description: secret.description ?? '',
      uses: [...secret.uses],
      destinationMode: secret.allowAnyDestination ? 'any' : 'origins',
      source: {
        type: source.type,
        value: '',
        name: source.type === 'env' ? source.name : '',
        mount: source.type === 'vault' ? source.mount : '',
        path: source.type === 'vault' ? source.path : '',
        key: source.type === 'vault' ? source.key : '',
        version: source.type === 'vault' ? (source.version ?? null) : null,
      },
    });
    this.form.markAsPristine();
  }

  addDestination(): void {
    if (this.destinations.length >= MAX_DESTINATIONS) return;
    this.destinations.push(this.destinationControl());
    focusAfterRenderIfLost(
      this.injector,
      () => this.destinationInputs?.last?.nativeElement,
      () => this.addDestinationButton?.nativeElement
    );
  }

  removeDestination(index: number): void {
    this.destinations.removeAt(index);
    // A row button changes the form without marking it dirty.
    this.destinations.markAsDirty();
    focusRowAfterRemoval(
      this.injector,
      () => this.destinationInputs?.map((input) => input.nativeElement),
      index,
      () => this.addDestinationButton?.nativeElement
    );
  }

  /** Save stays focusable while a save runs, so its tooltip says why it waits. */
  get saveTooltip(): string {
    return this.saving ? 'Saving the secret…' : '';
  }

  /** Message under a field: the backend's issue, else the local validator's message. */
  fieldError(control: string | (string | number)[], localMessage = ''): string {
    const target = this.form.get(control);
    const own = Object.entries(target?.errors ?? {}).find(
      ([key, error]) => key !== 'server' && typeof error === 'string'
    )?.[1] as string | undefined;
    return fieldErrorMessage(target, own ?? localMessage);
  }

  /**
   * The names of the chosen fields, as the closed select shows them; a field that cannot name a
   * secret yet says so, since the closed select no longer shows its group.
   */
  get selectedFieldLabels(): string {
    return this.form.controls.uses.value.map(secretFieldText).join(', ');
  }

  /** Whether fields are chosen and none of them can name a secret yet, so nothing can use it. */
  get onlyUnnameableFields(): boolean {
    const uses = this.form.controls.uses.value;
    return uses.length > 0 && !uses.some(canNameSecret);
  }

  /** Message under the value field: too long, or empty when it must be entered. */
  get valueError(): string {
    if (this.form.get(['source', 'value'])?.hasError('maxlength')) {
      return 'At most 16,384 characters';
    }
    switch (this.requirement) {
      case 'widened':
        return 'Enter the value again: the secret may now reach a field or origin it could not before';
      case 'no-stored-value':
        return 'Enter a value: the secret has no stored value yet';
      default:
        return 'Enter the value';
    }
  }

  hasUnsavedChanges(): boolean {
    return this.form.dirty;
  }

  onSubmit(): void {
    // `disabledInteractive` keeps Save clickable while it looks disabled.
    if (this.saving || this.loading || this.loadError) return;
    if (this.form.invalid) {
      const { id, description, source, uses, destinationMode, destinations } = this.form.controls;
      showFieldsToFix(this.form, {
        snackBar: this.snackBar,
        injector: this.injector,
        container: () => this.formElement?.nativeElement,
        // The destinations bind `[formControlName]="i"`, which `firstInvalidField` misses.
        field: () => firstFieldWithError(this.formElement?.nativeElement),
        // A listed-twice origin is an error of the list, which no field shows: focus the repeat.
        fallback: () =>
          this.duplicateDestinationInput() ??
          (this.destinations.hasError('required')
            ? this.addDestinationButton?.nativeElement
            : undefined),
        sections: [
          { name: 'Secret', controls: [id, description] },
          { name: 'Source', controls: [source] },
          { name: 'Fields', controls: [uses] },
          { name: 'Destinations', controls: [destinationMode, destinations] },
        ],
      });
      return;
    }
    if (
      this.dropsStoredValue &&
      !confirm(
        `Saving deletes the stored value of "${this.loaded!.id}". The secret then names the ${SOURCE_LABELS[this.sourceType].toLowerCase()} as its source. The stored value cannot be recovered. Continue?`
      )
    ) {
      return;
    }
    const usedBy = this.usedBy;
    if (
      this.narrowsUse &&
      !confirm(
        `${this.usedByText} ${usedBy.length === 1 ? 'names' : 'name'} this secret. This change limits the fields or addresses the secret may be used for, so ${usedBy.length === 1 ? 'it' : 'they'} may stop sending the secret's value. Continue?`
      )
    ) {
      return;
    }
    this.saving = true;
    const body = this.buildPayload();
    if (this.create) {
      const id = this.form.controls.id.value.trim();
      this.service
        // The value is required on create, so the stored source carries one.
        .create({ ...body, id } as CreateSecretDto)
        .then(
          () => {
            this.form.markAsPristine();
            // The form that needs the secret waits in its own tab; this one does not move.
            if (this.openedFromForm) {
              this.createdForForm = { id, heading: `Secret "${id}" created` };
              return;
            }
            this.snackBar.open('Secret created', 'Close', { duration: 3000 });
            return this.router.navigate(['../', id], { relativeTo: this.route });
          },
          (error) => this.saveFailed(error, 'create')
        )
        .finally(() => (this.saving = false));
    } else {
      const id = this.loaded!.id;
      this.service
        .replace(id, body)
        .then(
          () => {
            this.form.markAsPristine();
            this.snackBar.open('Secret updated', 'Close', { duration: 3000 });
            return this.router.navigate(['../../', id], { relativeTo: this.route });
          },
          (error) => this.saveFailed(error, 'update')
        )
        .finally(() => (this.saving = false));
    }
  }

  private saveFailed(error: unknown, verb: 'create' | 'update'): void {
    const failed = `Failed to ${verb} secret`;
    openErrorSnackBar(
      this.snackBar,
      // Once the reason stands under its field, the snackbar only points there.
      this.showSourceRefusal(error)
        ? `${failed}. Check the highlighted fields.`
        : showIssuesAtFields(this.form, error, failed)
    );
    console.error(`Secret ${verb} error:`, error);
  }

  /**
   * The backend refuses a source it may not read with `source: <reference> is refused: <reason>`,
   * such as a variable without the tenant's prefix. The reason, without the reference the user
   * never typed, then stands under the field that names the source until it is edited, and that
   * field takes the focus. Returns whether it does; a stored source has no such field.
   */
  private showSourceRefusal(error: unknown): boolean {
    const message = (error as { message?: unknown } | null)?.message;
    if (typeof message !== 'string' || !message.startsWith('source:')) return false;
    const names: Partial<Record<SecretSourceType, string>> = { env: 'name', vault: 'path' };
    const name = names[this.sourceType];
    const control = name ? this.form.controls.source.get(name) : null;
    const reason = sourceRefusalReason(message.slice('source:'.length).trim());
    if (!name || !control?.enabled || !reason) return false;
    control.setErrors({ ...control.errors, server: reason });
    control.markAsTouched();
    focusFieldToFix(this.injector, () => this.formElement?.nativeElement, {
      field: () =>
        this.formElement?.nativeElement.querySelector<HTMLElement>(`[formcontrolname="${name}"]`),
    });
    return true;
  }

  private buildPayload(): UpdateSecretDto {
    const value = this.form.getRawValue();
    const any = value.destinationMode === 'any';
    const destinations = value.destinations
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => originOf(entry) ?? entry);
    return {
      description: value.description.trim() || null,
      uses: value.uses,
      // The backend takes either the origins or any address, never both.
      destinations: any || !destinations.length ? null : destinations,
      allowAnyDestination: any,
      source: sourcePayload(value.source),
    };
  }

  /** Disables the origins while any address is allowed, so they neither validate nor send. */
  private applyDestinationMode(mode: 'origins' | 'any'): void {
    if (mode === 'any') this.destinations.disable({ emitEvent: false });
    else this.destinations.enable({ emitEvent: false });
  }

  /** The input of the first origin that repeats an earlier one, if any. */
  private duplicateDestinationInput(): HTMLElement | undefined {
    const index = duplicateIndex(this.destinations.getRawValue());
    return index === undefined ? undefined : this.destinationInputs?.get(index)?.nativeElement;
  }

  /** Enables the fields of the chosen source and disables the others. */
  private applySourceType(type: SecretSourceType): void {
    const source = this.form.controls.source;
    for (const [sourceType, names] of Object.entries(SOURCE_FIELDS)) {
      for (const name of names) {
        const control = source.get(name)!;
        if (sourceType === type) control.enable({ emitEvent: false });
        else control.disable({ emitEvent: false });
      }
    }
  }

  private destinationControl(value = ''): FormControl<string> {
    return new FormControl(value, {
      nonNullable: true,
      validators: [Validators.required, originValidator],
    });
  }
}

/**
 * The reason of a refused source without the reference in front of it: `${env:CRM_KEY} is
 * refused: <reason>` gives `<reason>`, written with a capital letter. A message of another form
 * stays as it is.
 */
function sourceRefusalReason(message: string): string {
  const reason = /^\$\{[^}]*\} is refused: (.+)$/s.exec(message)?.[1]?.trim() ?? message;
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}

/** The index of the first entry that names the same origin as an earlier one. */
function duplicateIndex(entries: readonly string[]): number | undefined {
  const seen = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const text = entry.trim();
    if (!text) continue;
    const origin = originOf(text) ?? text;
    if (seen.has(origin)) return index;
    seen.add(origin);
  }
  return undefined;
}

/** Refuses an origin that is listed twice. */
function uniqueOrigins(control: AbstractControl): ValidationErrors | null {
  return duplicateIndex(control.value as string[]) === undefined
    ? null
    : { duplicate: 'An origin is listed twice' };
}
