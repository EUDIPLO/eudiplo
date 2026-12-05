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
import type { CreateSecretDto, SecretResponseDto, UpdateSecretDto } from '@eudiplo/sdk-core';
import { merge } from 'rxjs';
import { firstFieldWithError, showFieldsToFix } from '../../common/field-to-fix.util';
import { focusAfterRenderIfLost, focusRowAfterRemoval } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import type { PageWithUnsavedChanges } from '../../services/unsaved-changes.service';
import { getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { fieldErrorMessage, showIssuesAtFields } from '../../utils/form-errors';
import {
  ENV_NAME_PATTERN,
  MAX_DESTINATIONS,
  NOT_IN_USE_NOTICE,
  originOf,
  originValidator,
  SECRET_FIELDS,
  SECRET_ID_PATTERN,
  type SecretField,
  secretFieldLabel,
  type SecretSourceType,
  SOURCE_LABELS,
  sourcePayload,
  type ValueRequirement,
  VAULT_KEY_PATTERN,
  VAULT_PATH_PATTERN,
  VAULT_SEGMENT_PATTERN,
  valueRequirement,
} from '../secret-form';
import { SecretService } from '../secret.service';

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
  ],
  templateUrl: './secret-create.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './secret-create.component.scss',
})
export class SecretCreateComponent implements OnInit, PageWithUnsavedChanges {
  readonly fields = SECRET_FIELDS;
  readonly fieldLabel = secretFieldLabel;
  readonly sourceLabels = SOURCE_LABELS;
  readonly sourceTypes: SecretSourceType[] = ['stored', 'env', 'vault'];
  readonly maxDestinations = MAX_DESTINATIONS;
  readonly notInUse = NOT_IN_USE_NOTICE;

  readonly form = new FormGroup({
    id: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(SECRET_ID_PATTERN)],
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
      validators: [Validators.required],
    }),
    destinations: new FormArray<FormControl<string>>([], [uniqueOrigins]),
  });

  create = true;
  /** The secret being edited, once it has loaded; what widening the reach is measured from. */
  loaded: SecretResponseDto | undefined;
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
    const { source, uses, destinations } = this.form.controls;
    this.applySourceType(source.controls.type.value);
    source.controls.type.valueChanges
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((type) => this.applySourceType(type));
    // Whether the value is required depends on the source, the fields and the origins.
    merge(source.controls.type.valueChanges, uses.valueChanges, destinations.valueChanges)
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => source.controls.value.updateValueAndValidity({ emitEvent: false }));
  }

  ngOnInit(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.create = false;
      this.form.controls.id.disable();
      this.load(id);
    }
  }

  get destinations(): FormArray<FormControl<string>> {
    return this.form.controls.destinations;
  }

  get sourceType(): SecretSourceType {
    return this.form.controls.source.controls.type.value;
  }

  /** Why the value must be entered, or undefined when an empty field keeps the stored value. */
  get requirement(): ValueRequirement {
    const { uses, destinations } = this.form.getRawValue();
    return valueRequirement(this.create ? undefined : this.loaded, {
      type: this.sourceType,
      uses,
      destinations: destinations.map((entry) => entry.trim()).filter(Boolean),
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

  private fill(secret: SecretResponseDto): void {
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

  /** The names of the chosen fields, as the closed select shows them. */
  get selectedFieldLabels(): string {
    const uses = (this.form.get('uses')?.value ?? []) as string[];
    return uses.map((field) => secretFieldLabel(field)).join(', ');
  }

  /** Message under the value field: too long, or empty when it must be entered. */
  get valueError(): string {
    if (this.form.get(['source', 'value'])?.hasError('maxlength')) {
      return 'At most 16,384 characters';
    }
    switch (this.requirement) {
      case 'widened':
        return 'Enter the value again: the secret is now meant for a field or origin it was not meant for before';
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
      const { id, description, source, uses, destinations } = this.form.controls;
      showFieldsToFix(this.form, {
        snackBar: this.snackBar,
        injector: this.injector,
        container: () => this.formElement?.nativeElement,
        // The destinations bind `[formControlName]="i"`, which `firstInvalidField` misses.
        field: () => firstFieldWithError(this.formElement?.nativeElement),
        // A listed-twice origin is an error of the list, which no field shows: focus the repeat.
        fallback: () => this.duplicateDestinationInput(),
        sections: [
          { name: 'Secret', controls: [id, description] },
          { name: 'Source', controls: [source] },
          { name: 'Fields', controls: [uses] },
          { name: 'Destinations', controls: [destinations] },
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
    openErrorSnackBar(
      this.snackBar,
      showIssuesAtFields(this.form, error, `Failed to ${verb} secret`)
    );
    console.error(`Secret ${verb} error:`, error);
  }

  private buildPayload(): UpdateSecretDto {
    const value = this.form.getRawValue();
    const destinations = value.destinations
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => originOf(entry) ?? entry);
    return {
      description: value.description.trim() || null,
      uses: value.uses,
      destinations: destinations.length ? destinations : null,
      source: sourcePayload(value.source),
    };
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
