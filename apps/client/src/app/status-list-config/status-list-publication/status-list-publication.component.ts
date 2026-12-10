import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  inject,
  Injector,
  OnInit,
  ViewChild,
} from '@angular/core';
import {
  type AbstractControl,
  FormBuilder,
  type FormControl,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { parseSecretReference } from '@eudiplo/config-format/config-values.js';
import type { StatusListPublicationTargetDto, StatusListResponseDto } from '@eudiplo/sdk-core';
import importTenantSchema from '../../../../../../schemas/ImportTenantDto.schema.json';

import { ApiKeyValueFieldsComponent } from '../../common/api-key-value-fields.component';
import { showFieldsToFix } from '../../common/field-to-fix.util';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { ReadOnlyNoticeComponent } from '../../common/read-only-notice.component';
import { missingRoleReason, RoleLockDirective } from '../../common/role-lock.directive';
import { WAIT_FOR_CHANGE } from '../../common/reset-defaults';
import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../config-portability/config-ownership-notice.component';
import { JwtService } from '../../services/jwt.service';
import { ISSUANCE_WRITE_ROLES } from '../../services/resource-roles';
import type { PageWithUnsavedChanges } from '../../services/unsaved-changes.service';
import { StatusListManagementService } from '../../status-list-management/status-list-management.service';
import { urlOrigin } from '../../secrets/secret-form';
import { SecretPicker } from '../../secrets/secret-picker';
import { getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { fieldErrorMessage, showIssuesAtFields } from '../../utils/form-errors';
import { StatusListConfigService } from '../status-list-config.service';
import { DocsLinkComponent } from '../../docs/docs-link.component';

/** What the backend shows for a stored secret, and what keeps it when sent back. */
const REDACTED = '<redacted>';

/** The key prefix the backend uses when none is set. */
const DEFAULT_PREFIX = 'status-lists/';

/** Changing publicBaseUrl, and endpoint or bucket while lists are served from the target. */
const TENANT_ADMIN = 'tenant:admin' as const;

/**
 * The API's patterns, read from the committed schema so the form accepts what the API accepts.
 * The URL checks and the `.`/`..` rule are refinements the schema does not carry
 * (`status-list-publication.schema.ts` in the backend).
 */
const s3TargetSchema = importTenantSchema.properties.statusListPublication.oneOf[0].properties;
const BUCKET_PATTERN = new RegExp(s3TargetSchema.bucket.pattern);
const PREFIX_PATTERN = new RegExp(s3TargetSchema.prefix.pattern);

function httpUrl(control: AbstractControl): ValidationErrors | null {
  const value = (control.value as string | null)?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? null : { url: true };
  } catch {
    return { url: true };
  }
}

function publicBaseUrl(control: AbstractControl): ValidationErrors | null {
  const value = (control.value as string | null)?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    const ok =
      url.protocol === 'https:' &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password &&
      !value.endsWith('/');
    return ok ? null : { publicBaseUrl: true };
  } catch {
    return { publicBaseUrl: true };
  }
}

function keyPrefix(control: AbstractControl): ValidationErrors | null {
  const value = (control.value as string | null) ?? '';
  if (!value) return null;
  if (!PREFIX_PATTERN.test(value)) return { prefix: true };
  return value.split('/').some((part) => /^\.+$/.test(part)) ? { prefix: true } : null;
}

/**
 * The tenant's status list publication target: the S3-compatible bucket EUDIPLO pushes every
 * signed status list token to, so verifiers can fetch them without this instance. One page
 * reads, sets and removes it, as the status list default settings page does for its settings.
 */
@Component({
  selector: 'app-status-list-publication',
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatTooltipModule,
    RouterLink,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    LoadErrorComponent,
    ReadOnlyNoticeComponent,
    RoleLockDirective,
    ApiKeyValueFieldsComponent,
    DocsLinkComponent,
  ],
  templateUrl: './status-list-publication.component.html',
  styleUrl: './status-list-publication.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StatusListPublicationComponent implements OnInit, PageWithUnsavedChanges {
  /** Setting and removing the target needs issuance:manage; reading it needs less. */
  readonly writeRoles = ISSUANCE_WRITE_ROLES;
  readonly defaultPrefix = DEFAULT_PREFIX;
  /**
   * An operator secret a bound grant of the secret policy may give the tenant. The tenant's own
   * references (`EUDIPLO_<TENANT>__…`, `<mount>/eudiplo/<tenant>/`) are refused here: the field
   * sends its value out, so it uses them only through a secret of the tenant.
   */
  readonly referenceExample = '${vault:kv/operator/s3#secret}';

  private readonly fb = inject(FormBuilder);
  private readonly service = inject(StatusListConfigService);
  private readonly lists = inject(StatusListManagementService);
  private readonly jwtService = inject(JwtService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly injector = inject(Injector);
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('pageHeading', { read: ElementRef })
  private readonly pageHeading?: ElementRef<HTMLElement>;
  @ViewChild('saveButton', { read: ElementRef })
  private readonly saveButton?: ElementRef<HTMLButtonElement>;
  @ViewChild('formElement', { read: ElementRef })
  private readonly formElement?: ElementRef<HTMLFormElement>;

  readonly form = this.fb.nonNullable.group({
    endpoint: ['', [Validators.required, httpUrl]],
    region: ['', [Validators.required, Validators.pattern(/\S/)]],
    bucket: ['', [Validators.required, Validators.pattern(BUCKET_PATTERN)]],
    prefix: ['', [keyPrefix]],
    forcePathStyle: [false],
    accessKeyId: ['', [Validators.required, Validators.pattern(/\S/)]],
    secretAccessKey: ['', [(control: AbstractControl) => this.secretRequired(control)]],
    /** Whether the secret access key is entered here or names a secret of the tenant. */
    secretSource: ['value' as 'value' | 'secret'],
    secretRef: ['', [(control: AbstractControl) => this.secretRefErrors(control)]],
    publicBaseUrl: ['', [publicBaseUrl]],
  });

  /** The tenant's secrets the secret access key may name. */
  readonly secretPicker = new SecretPicker(
    () => 'Tenant:statusListPublication.secretAccessKey',
    () => this.revalidateSecretRef(),
    () => this.cdr.markForCheck()
  );
  isLoading = true;
  isSaving = false;
  loadError = '';
  /** The target as the backend stores it, the secret redacted; null without one. */
  stored: StatusListPublicationTargetDto | null = null;
  /**
   * Status lists whose credentials reference the target's URLs; null when the lists could not
   * be loaded, so the backend alone decides what may change.
   */
  servedCount: number | null = null;
  /** Lists whose last push to the target failed, with the newest reason; empty when unknown. */
  failedPushes: { count: number; error: string } = { count: 0, error: '' };

  /** A caller without the write role reads the form, disabled, with a notice why. */
  get readOnly(): boolean {
    return !this.jwtService.hasRole(this.writeRoles);
  }

  get isTenantAdmin(): boolean {
    return this.jwtService.hasRole(TENANT_ADMIN);
  }

  /** Endpoint and bucket are where verifiers fetch tokens of served lists from. */
  get locationLocked(): boolean {
    return !!this.servedCount && !this.isTenantAdmin;
  }

  /** Served lists keep their URIs, so where the target serves them cannot change for anyone. */
  get urisLocked(): boolean {
    return !!this.servedCount;
  }

  /** The secret the backend keeps while endpoint and bucket stay as stored. */
  get storedSecretKept(): boolean {
    const stored = this.stored;
    if (stored?.secretAccessKey !== REDACTED) return false;
    const { endpoint, bucket } = this.form.getRawValue();
    return endpoint.trim() === stored.endpoint && bucket.trim() === stored.bucket;
  }

  /** A stored secret that a change of endpoint or bucket would leave behind. */
  get storedSecretDropped(): boolean {
    return this.stored?.secretAccessKey === REDACTED && !this.storedSecretKept;
  }

  /** A secret reference holds no secret, so the field shows it as written. */
  get secretIsReference(): boolean {
    const value = this.form.controls.secretAccessKey.value;
    return !!value && parseSecretReference(value)?.ok === true;
  }

  get secretSourceControl(): FormControl<'value' | 'secret'> {
    return this.form.controls.secretSource;
  }

  get secretRefControl(): FormControl<string> {
    return this.form.controls.secretRef;
  }

  get secretRefError(): string {
    return fieldErrorMessage(
      this.secretRefControl,
      SecretPicker.errorMessage(this.secretRefControl)
    );
  }

  /** The secret is sent to the origin of the endpoint. */
  get secretHint(): string {
    const origin = urlOrigin(this.form.controls.endpoint.value);
    return origin
      ? `Sent to ${origin}, the origin of the endpoint: the secret must allow it.`
      : 'Sent to the origin of the endpoint: the secret must allow it.';
  }

  readonly publicBaseUrlLockReason = `${missingRoleReason(TENANT_ADMIN)}: the URL decides which server answers for the status of new credentials.`;

  /** "1 status list is" or "N status lists are". */
  get servedLists(): string {
    return this.servedCount === 1 ? '1 status list is' : `${this.servedCount} status lists are`;
  }

  get locationLockReason(): string {
    return `${this.servedLists} served from this target. ${missingRoleReason(TENANT_ADMIN)} to change where it writes.`;
  }

  /** Why prefix and public base URL cannot change while lists are served. */
  get uriLockReason(): string {
    return `${this.servedLists} served from this target: credentials contain URIs that depend on it.`;
  }

  get removeTooltip(): string {
    if (this.isSaving) return WAIT_FOR_CHANGE;
    if (this.servedCount) {
      return `${this.servedLists} served from this target: credentials reference its URLs. Delete those lists once their credentials have expired.`;
    }
    return '';
  }

  get saveTooltip(): string {
    return this.isSaving ? WAIT_FOR_CHANGE : '';
  }

  ngOnInit(): void {
    const { endpoint, bucket, secretAccessKey, secretSource } = this.form.controls;
    endpoint.valueChanges.subscribe(() => {
      secretAccessKey.updateValueAndValidity({ emitEvent: false });
      this.revalidateSecretRef();
    });
    bucket.valueChanges.subscribe(() =>
      secretAccessKey.updateValueAndValidity({ emitEvent: false })
    );
    secretSource.valueChanges.subscribe(() => {
      secretAccessKey.updateValueAndValidity({ emitEvent: false });
      this.revalidateSecretRef();
    });
    if (!this.readOnly) this.secretPicker.init();
    void this.load();
  }

  /** Back from creating a secret in another tab, the list loads again. */
  @HostListener('window:focus')
  onWindowFocus(): void {
    this.secretPicker.returned();
  }

  hasUnsavedChanges(): boolean {
    return this.form.dirty;
  }

  async load(): Promise<void> {
    const retrying = this.loadError !== '';
    this.isLoading = true;
    this.loadError = '';
    this.cdr.markForCheck();
    try {
      const [target, lists] = await Promise.all([
        this.service.getPublicationTarget(),
        this.lists.getLists().catch((error: unknown) => {
          // Only the locks depend on the lists; the backend still refuses what they would lock.
          console.warn('Could not load the status lists:', getApiErrorMessage(error, ''));
          return null;
        }),
      ]);
      this.stored = target;
      this.servedCount = lists ? countServed(lists) : null;
      this.failedPushes = lists ? failedPushes(lists) : { count: 0, error: '' };
    } catch (error) {
      console.error('Load error:', getApiErrorMessage(error, ''));
      this.loadError = getApiErrorMessage(error, 'Failed to load the publication target');
      return;
    } finally {
      this.isLoading = false;
      this.cdr.markForCheck();
    }
    this.patchForm();
    if (retrying) focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
  }

  async onSave(): Promise<void> {
    // `disabledInteractive` keeps the button clickable while it looks disabled.
    if (this.isSaving || this.loadError || this.readOnly) return;
    if (this.form.invalid) {
      const controls = this.form.controls;
      showFieldsToFix(this.form, {
        snackBar: this.snackBar,
        injector: this.injector,
        container: () => this.formElement?.nativeElement,
        sections: [
          {
            name: 'Storage',
            controls: [controls.endpoint, controls.region, controls.bucket, controls.prefix],
          },
          {
            name: 'Credentials',
            controls: [controls.accessKeyId, controls.secretAccessKey, controls.secretRef],
          },
          { name: 'Public URL', controls: [controls.publicBaseUrl] },
        ],
      });
      this.cdr.markForCheck();
      return;
    }

    this.isSaving = true;
    this.cdr.markForCheck();
    try {
      this.stored = await this.service.setPublicationTarget(this.buildTarget());
    } catch (error) {
      openErrorSnackBar(
        this.snackBar,
        showIssuesAtFields(this.form, error, 'Failed to save the publication target', (path) =>
          // With a secret, an issue of the secret access key belongs under the secret's field.
          path.startsWith('secretAccessKey') && this.secretSourceControl.value === 'secret'
            ? 'secretRef'
            : path
        )
      );
      return;
    } finally {
      this.isSaving = false;
      this.cdr.markForCheck();
      focusAfterRenderIfLost(this.injector, () => this.saveButton?.nativeElement);
    }
    this.patchForm();
    this.snackBar.open(
      'Publication target saved. Status lists will be pushed to it; each list shows whether its push succeeded.',
      'Close',
      {
        duration: 3000,
      }
    );
  }

  async onRemove(): Promise<void> {
    if (this.isSaving || !this.stored || this.servedCount || this.readOnly) return;
    const question =
      `Remove the publication target ${this.stored.endpoint}, bucket ${this.stored.bucket}? ` +
      `Status list tokens are no longer pushed there; tokens already pushed stay in the bucket ` +
      `and expire. Verifiers fetch status lists from this instance again.` +
      (this.form.dirty ? ' Your unsaved changes are discarded.' : '');
    if (!confirm(question)) return;

    this.isSaving = true;
    this.cdr.markForCheck();
    try {
      await this.service.removePublicationTarget();
    } catch (error) {
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, 'Failed to remove the publication target')
      );
      return;
    } finally {
      this.isSaving = false;
      this.cdr.markForCheck();
      focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    }
    this.stored = null;
    this.patchForm();
    this.snackBar.open('Publication target removed', 'Close', { duration: 3000 });
  }

  /** The message under a field: the backend's issue for it, else the local one. */
  error(name: keyof typeof this.form.controls): string {
    const control = this.form.controls[name];
    return fieldErrorMessage(control, this.localError(name, control));
  }

  private localError(name: string, control: AbstractControl): string {
    if (control.hasError('required')) {
      return name === 'secretAccessKey' && this.storedSecretDropped
        ? 'Enter the secret again: the stored one is kept only while endpoint and bucket stay the same'
        : 'Required';
    }
    if (control.hasError('url')) return 'Enter an http or https URL';
    if (control.hasError('publicBaseUrl')) {
      return 'Enter an https URL without query, fragment, credentials or trailing slash';
    }
    if (control.hasError('prefix')) {
      return "Leave empty or enter path segments of letters, digits and !_.*'()- that end in /";
    }
    if (control.hasError('pattern')) {
      return name === 'bucket'
        ? 'Enter 3 to 63 lowercase letters, digits, dots and hyphens'
        : 'Required';
    }
    return '';
  }

  /** Empty keeps the stored secret while it can be kept; otherwise one is needed. */
  private secretRequired(control: AbstractControl): ValidationErrors | null {
    const value = (control.value as string | null) ?? '';
    if (value || control.parent?.get('secretSource')?.value === 'secret') return null;
    // The form is built before `stored` is set; the first patch validates again.
    return this.stored && this.storedSecretKept ? null : { required: true };
  }

  /** A named secret must exist, be meant for this field and allow the endpoint's origin. */
  private secretRefErrors(control: AbstractControl): ValidationErrors | null {
    const form = control.parent;
    if (form?.get('secretSource')?.value !== 'secret') return null;
    return this.secretPicker.errors(
      `${control.value ?? ''}`,
      `${form.get('endpoint')?.value ?? ''}`
    );
  }

  private revalidateSecretRef(): void {
    const ref = this.form.controls.secretRef;
    ref.updateValueAndValidity({ emitEvent: false });
    if (ref.hasError('refused') && ref.value) ref.markAsTouched();
    this.cdr.markForCheck();
  }

  /** The request body: what the form holds, the stored secret kept by `<redacted>`. */
  private buildTarget(): StatusListPublicationTargetDto {
    const value = this.form.getRawValue();
    const target: StatusListPublicationTargetDto = {
      type: 's3',
      endpoint: value.endpoint.trim(),
      region: value.region.trim(),
      bucket: value.bucket.trim(),
      accessKeyId: value.accessKeyId.trim(),
      secretAccessKey:
        value.secretSource === 'secret'
          ? { secretRef: value.secretRef.trim() }
          : value.secretAccessKey || REDACTED,
    };
    if (value.prefix) target.prefix = value.prefix;
    if (value.forcePathStyle) target.forcePathStyle = true;
    if (value.publicBaseUrl.trim()) target.publicBaseUrl = value.publicBaseUrl.trim();
    return target;
  }

  /** Shows the stored target, or an empty form without one; no unsaved changes afterwards. */
  private patchForm(): void {
    const stored = this.stored;
    const secret = stored?.secretAccessKey;
    this.form.reset({
      endpoint: stored?.endpoint ?? '',
      region: stored?.region ?? '',
      bucket: stored?.bucket ?? '',
      // Shown as stored: an empty field means the default prefix.
      prefix: stored?.prefix ?? '',
      forcePathStyle: stored?.forcePathStyle ?? false,
      accessKeyId: stored?.accessKeyId ?? '',
      // A redacted secret stays empty, which keeps it; a reference is shown as written.
      secretAccessKey: typeof secret === 'string' && secret !== REDACTED ? secret : '',
      secretSource: typeof secret === 'object' ? 'secret' : 'value',
      secretRef: typeof secret === 'object' ? secret.secretRef : '',
      publicBaseUrl: stored?.publicBaseUrl ?? '',
    });
    this.applyLocks();
    this.form.controls.secretAccessKey.updateValueAndValidity({ emitEvent: false });
    // Shows on load when the secrets, loaded first, refuse the stored one.
    this.revalidateSecretRef();
  }

  /** Disables the fields the caller may not change; their stored values are still sent. */
  private applyLocks(): void {
    if (this.readOnly) {
      this.form.disable({ emitEvent: false });
      return;
    }
    this.form.enable({ emitEvent: false });
    const { publicBaseUrl, prefix, endpoint, bucket } = this.form.controls;
    if (!this.isTenantAdmin || this.urisLocked) publicBaseUrl.disable({ emitEvent: false });
    if (this.urisLocked) prefix.disable({ emitEvent: false });
    if (this.locationLocked) {
      endpoint.disable({ emitEvent: false });
      bucket.disable({ emitEvent: false });
    }
  }
}

/**
 * Lists created while the target had a public URL carry URIs at the target, where the JWT and
 * the CWT have their own; lists served by this instance use one URI for both.
 */
export function countServed(lists: readonly StatusListResponseDto[]): number {
  return lists.filter((list) => list.uri !== list.cwtUri).length;
}

/** The lists whose last push failed, and the reason of the first of them. */
function failedPushes(lists: readonly StatusListResponseDto[]): {
  count: number;
  error: string;
} {
  const failed = lists.filter((list) => list.publication.error);
  return { count: failed.length, error: failed[0]?.publication.error ?? '' };
}
