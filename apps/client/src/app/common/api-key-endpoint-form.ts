import {
  Directive,
  ElementRef,
  HostListener,
  inject,
  Injector,
  type OnInit,
  ViewChild,
} from '@angular/core';
import {
  type AbstractControl,
  FormControl,
  FormGroup,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import type { WebhookEndpointEntity } from '@eudiplo/sdk-core';
import type { MatDialog } from '@angular/material/dialog';
import type { MatSnackBar } from '@angular/material/snack-bar';
import type { ActivatedRoute, Router } from '@angular/router';

import { JsonViewDialogComponent } from '../issuance/credential-config/credential-config-create/json-view-dialog/json-view-dialog.component';
import { getApiErrorMessage } from '../utils/error-message';
import { openErrorSnackBar } from '../utils/error-snackbar';
import { fieldErrorMessage, showIssuesAtFields } from '../utils/form-errors';
import { httpUrlValidator } from '../utils/http-url-validator';
import type { SchemaValidation } from '../utils/schemas';
import { showFieldsToFix } from './field-to-fix.util';
import {
  type AuthFormValue,
  authControlPath,
  buildAuthConfig,
  clearAuthFieldIssuesOnTypeChange,
  type LooseAuth,
  toAuthFormValue,
} from './auth-display.util';
import { JwtService } from '../services/jwt.service';
import {
  type Secret,
  SECRET_ID_PATTERN,
  type SecretField,
  secretFieldLabel,
  secretUseRefusal,
} from '../secrets/secret-form';
import { SECRET_ROLES, SecretService } from '../secrets/secret.service';
import type { PageWithUnsavedChanges } from '../services/unsaved-changes.service';
import { focusAfterRenderIfLost } from './focus-if-lost.util';
import { jsonViewUnavailableReason } from './json-view';

/** The events of a webhook endpoint; `null` for the default events. */
type WebhookEvents = WebhookEndpointEntity['events'];

/** The fields of an endpoint that is called with an optional API key. */
interface ApiKeyEndpointBody {
  name: string;
  description?: string;
  url: string;
  auth: ReturnType<typeof buildAuthConfig>;
  /** Only webhook endpoints: the events sent to them, `null` for the default events. */
  events?: WebhookEvents;
}

/** What the form needs from the service of a webhook endpoint or attribute provider. */
export interface ApiKeyEndpointService {
  getById(id: string): Promise<{
    id: string;
    name: string;
    description?: string | null;
    url: string;
    auth?: unknown;
    events?: WebhookEvents;
  }>;
  create(body: ApiKeyEndpointBody & { id: string }): Promise<unknown>;
  update(id: string, body: ApiKeyEndpointBody): Promise<unknown>;
}

/**
 * Create and edit form of an endpoint the backend calls with an optional API
 * key: webhook endpoints and attribute providers.
 */
@Directive()
export abstract class ApiKeyEndpointFormComponent implements OnInit, PageWithUnsavedChanges {
  readonly form = new FormGroup({
    id: new FormControl('', [Validators.required]),
    name: new FormControl('', [Validators.required]),
    description: new FormControl(''),
    url: new FormControl('', [Validators.required, httpUrlValidator]),
    authType: new FormControl<AuthFormValue['authType']>('none', [Validators.required]),
    authHeaderName: new FormControl(''),
    authHeaderValue: new FormControl('', [
      (control: AbstractControl): ValidationErrors | null =>
        this.form && this.usesApiKey('value') && !control.value ? { required: true } : null,
    ]),
    authValueSource: new FormControl<AuthFormValue['authValueSource']>('value', {
      nonNullable: true,
    }),
    authSecretRef: new FormControl('', {
      nonNullable: true,
      validators: [(control: AbstractControl) => this.secretRefErrors(control.value as string)],
    }),
    /** Only shown for webhook endpoints; empty means the default events. */
    events: new FormControl<NonNullable<WebhookEvents>>([], { nonNullable: true }),
  });
  create = true;
  /** While a save runs, so a second click does not send it again. */
  saving = false;
  /** While the endpoint to edit loads; saving before would overwrite it with a blank form. */
  loading = false;
  /** Set when the endpoint to edit could not be loaded; the form stays hidden. */
  loadError = '';
  /** The loaded endpoint's name, or its ID without one; the page it was opened from shows it. */
  loadedTitle = '';

  /** The endpoint in messages, such as "webhook endpoint". */
  protected abstract readonly noun: string;
  /** Title of the card with the ID, name, description and URL. */
  protected abstract readonly detailsTitle: string;
  /** Title of the JSON view. */
  protected abstract readonly jsonTitle: string;
  /** Schema the JSON view checks the endpoint against: the create DTO of its kind. */
  protected abstract readonly jsonSchema: SchemaValidation;
  /** Whether the endpoint chooses the events it receives (webhook endpoints). */
  protected readonly choosesEvents: boolean = false;
  /** The field whose secrets this endpoint may name as its API key. */
  abstract readonly secretField: SecretField;

  /** Whether the caller may list the tenant's secrets; without it, the form takes an ID. */
  readonly canListSecrets = inject(JwtService).hasRole(SECRET_ROLES);
  /** The tenant's secrets, once loaded; undefined while they load or could not be loaded. */
  secrets: Secret[] | undefined;
  /** While the secrets load. */
  secretsLoading = false;
  /** Set when the secrets could not be loaded; the form then takes the ID as text. */
  secretsError = '';
  /** Whether the loaded endpoint has a stored API key value, which an empty field keeps. */
  loadedStoredValue = false;
  /** Set when the user opened the secret create page in a new tab; returning reloads the list. */
  creatingSecret = false;
  private readonly secretService = inject(SecretService);

  /** Holds the fields; Save focuses the first invalid one. */
  @ViewChild('formElement', { read: ElementRef })
  private readonly formElement?: ElementRef<HTMLFormElement>;
  /** Takes the focus after a successful Retry, which removed the focused Retry button. */
  @ViewChild('pageHeading', { read: ElementRef })
  private readonly pageHeading?: ElementRef<HTMLElement>;
  private readonly injector = inject(Injector);

  constructor(
    private readonly service: ApiKeyEndpointService,
    private readonly router: Router,
    private readonly route: ActivatedRoute,
    private readonly snackBar: MatSnackBar,
    private readonly dialog: MatDialog
  ) {
    clearAuthFieldIssuesOnTypeChange(this.form);
    // Whether a secret may be sent to the URL depends on the URL; say so as soon as it is not.
    const secretRef = this.form.controls.authSecretRef;
    this.form.controls.url.valueChanges.subscribe(() => {
      secretRef.updateValueAndValidity({ emitEvent: false });
      if (secretRef.hasError('refused')) secretRef.markAsTouched();
    });
    secretRef.valueChanges.subscribe(() => {
      if (secretRef.hasError('refused')) secretRef.markAsTouched();
    });
  }

  ngOnInit(): void {
    if (this.canListSecrets) this.loadSecrets();
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.create = false;
      this.load(id);
    }
  }

  retryLoad(): void {
    this.load(this.route.snapshot.paramMap.get('id')!);
  }

  private load(id: string): void {
    const retrying = this.loadError !== '';
    this.loading = true;
    this.loadError = '';
    this.service
      .getById(id)
      .then(
        (endpoint) => {
          this.loadedTitle = endpoint.name || endpoint.id;
          const auth = toAuthFormValue(endpoint.auth as LooseAuth);
          this.loadedStoredValue = auth.authType === 'apiKey' && auth.authValueSource === 'value';
          this.form.patchValue({
            id: endpoint.id,
            name: endpoint.name,
            description: endpoint.description || '',
            url: endpoint.url,
            ...auth,
            events: endpoint.events ?? [],
          });
          this.form.controls.id.disable();
          // The retry removed the error card with its focused Retry button.
          if (retrying) {
            focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
          }
        },
        (error) => {
          console.error('Load error:', error);
          this.loadError = getApiErrorMessage(error, `Failed to load ${this.noun}`);
        }
      )
      .finally(() => (this.loading = false));
  }

  /** After creating a secret in another tab, the user comes back to this one. */
  @HostListener('window:focus')
  onWindowFocus(): void {
    if (!this.creatingSecret || !this.canListSecrets) return;
    this.creatingSecret = false;
    this.loadSecrets();
  }

  /** Loads the tenant's secrets for the select; after a failure the form takes an ID. */
  loadSecrets(): void {
    this.secretsLoading = true;
    this.secretsError = '';
    this.secretService
      .getAll()
      .then(
        (secrets) => {
          this.secrets = secrets;
          this.form.controls.authSecretRef.updateValueAndValidity({ emitEvent: false });
        },
        (error) => {
          console.error('Load error:', error);
          this.secrets = undefined;
          this.secretsError = getApiErrorMessage(error, 'Failed to load the secrets');
        }
      )
      .finally(() => (this.secretsLoading = false));
  }

  /** Whether the endpoint sends an API key, given as a value or as a secret. */
  usesApiKey(source: AuthFormValue['authValueSource']): boolean {
    const { authType, authValueSource } = this.form.controls;
    return authType.value === 'apiKey' && authValueSource.value === source;
  }

  /** The name of the field, such as "Webhook endpoint: API key". */
  get secretFieldLabel(): string {
    return secretFieldLabel(this.secretField);
  }

  /** Whether the form offers the secrets in a select: they could be listed. */
  get selectsSecret(): boolean {
    return this.secrets !== undefined;
  }

  /** The secrets this form's field may use, the choices of the select. */
  get secretOptions(): Secret[] {
    return (this.secrets ?? []).filter((secret) =>
      (secret.uses as readonly string[]).includes(this.secretField)
    );
  }

  /** The chosen secret when it is listed, whether the field may use it or not. */
  get chosenSecret(): Secret | undefined {
    const id = this.form.controls.authSecretRef.value.trim();
    return this.secrets?.find((secret) => secret.id === id);
  }

  /**
   * The chosen ID when the select has no option for it, such as a secret the field may no longer
   * use or that no longer exists; it stays selectable and says why.
   */
  get unlistedSecretRef(): { id: string; reason: string } | undefined {
    const id = this.form.controls.authSecretRef.value.trim();
    if (!id || !this.secrets || this.secretOptions.some((secret) => secret.id === id)) {
      return undefined;
    }
    return { id, reason: this.chosenSecret ? 'may not be used by this field' : 'not found' };
  }

  /** Why the backend would refuse the chosen secret, as far as the loaded list tells. */
  private secretRefErrors(value: string): ValidationErrors | null {
    if (!this.form || !this.usesApiKey('secret')) return null;
    const id = value.trim();
    if (!id) return { required: true };
    if (!SECRET_ID_PATTERN.test(id)) return { pattern: true };
    if (!this.secrets) return null;
    const secret = this.secrets.find((candidate) => candidate.id === id);
    if (!secret) return { refused: `Secret "${id}" does not exist in this tenant` };
    const refusal = secretUseRefusal(secret, this.secretField, this.form.controls.url.value ?? '');
    return refusal ? { refused: refusal } : null;
  }

  /** Message under the secret field: what is wrong with the ID or the chosen secret. */
  get secretRefError(): string {
    const control = this.form.controls.authSecretRef;
    const own = control.getError('refused') as string | undefined;
    const local = control.hasError('required')
      ? 'Choose the secret'
      : control.hasError('pattern')
        ? 'Use lowercase letters, digits, _ and -, starting with a letter or digit'
        : (own ?? '');
    return this.fieldError('authSecretRef', local);
  }

  /** Message under the API key value: required unless a stored value is kept. */
  get headerValueError(): string {
    const local = this.form.controls.authHeaderValue.hasError('required')
      ? 'Enter the API key'
      : '';
    return this.fieldError('authHeaderValue', local);
  }

  /** Save stays focusable while a save runs, so its tooltip says why it waits. */
  get saveTooltip(): string {
    return this.saving ? `Saving the ${this.noun}…` : '';
  }

  hasUnsavedChanges(): boolean {
    return this.form.dirty;
  }

  onSubmit(): void {
    // `disabledInteractive` keeps Save clickable while it looks disabled.
    if (this.saving || this.loading || this.loadError) return;
    // The chosen secret is checked against the list, which is still on its way.
    if (this.usesApiKey('secret') && this.secretsLoading) {
      openErrorSnackBar(
        this.snackBar,
        'The secrets are still loading. Save again once they are there.'
      );
      return;
    }
    if (this.form.invalid) {
      const {
        id,
        name,
        description,
        url,
        authType,
        authHeaderName,
        authHeaderValue,
        authValueSource,
        authSecretRef,
        events,
      } = this.form.controls;
      showFieldsToFix(this.form, {
        snackBar: this.snackBar,
        injector: this.injector,
        container: () => this.formElement?.nativeElement,
        sections: [
          { name: this.detailsTitle, controls: [id, name, description, url] },
          {
            name: 'Authentication',
            controls: [authType, authHeaderName, authHeaderValue, authValueSource, authSecretRef],
          },
          // No local validator: the section lists issues the backend set on the field.
          ...(this.choosesEvents ? [{ name: 'Events', controls: [events] }] : []),
        ],
      });
      return;
    }
    this.saving = true;

    const { id, ...body } = this.buildPayload();
    const [verb, request, next] = this.create
      ? // Like the other create flows, a new endpoint opens on its own page.
        (['create', this.service.create({ id, ...body }), ['../', id]] as const)
      : (() => {
          const routeId = this.route.snapshot.paramMap.get('id')!;
          return ['update', this.service.update(routeId, body), ['../../', routeId]] as const;
        })();
    const label = this.noun.charAt(0).toUpperCase() + this.noun.slice(1);
    request
      .then(() => {
        this.form.markAsPristine();
        this.snackBar.open(`${label} ${verb}d successfully`, 'Close', { duration: 3000 });
        this.router.navigate([...next], { relativeTo: this.route });
      })
      .catch((error) => {
        openErrorSnackBar(
          this.snackBar,
          showIssuesAtFields(this.form, error, `Failed to ${verb} ${this.noun}`, (path) =>
            // With a secret, an issue of the API key belongs under the secret's field.
            path === 'auth.config.value' && this.usesApiKey('secret')
              ? 'authSecretRef'
              : authControlPath(path)
          )
        );
        console.error(`${label} ${verb} error:`, error);
      })
      .finally(() => (this.saving = false));
  }

  /** Message under the URL field: which of its local checks failed, or the backend's issue. */
  get urlError(): string {
    const local = this.form.controls.url.hasError('required')
      ? 'URL is required'
      : 'Enter an absolute http or https URL, such as https://example.com/path';
    return this.fieldError('url', local);
  }

  /** Message under a field: the backend's issue, else the local validator's message. */
  fieldError(name: string, localMessage = ''): string {
    return fieldErrorMessage(this.form.get(name), localMessage);
  }

  /** Why JSON View cannot be opened right now, or '' when it can; its tooltip. */
  get jsonViewUnavailableReason(): string {
    return jsonViewUnavailableReason(
      { loading: this.loading, loadError: this.loadError, saving: this.saving },
      `the ${this.noun}`
    );
  }

  viewAsJson(): void {
    // The button stays clickable while it cannot be used (disabledInteractive).
    if (this.jsonViewUnavailableReason) return;
    const dialogRef = this.dialog.open(JsonViewDialogComponent, {
      data: {
        title: this.jsonTitle,
        jsonData: this.buildPayload(),
        readonly: false,
        schema: this.jsonSchema,
      },
      disableClose: true,
      minWidth: '60vw',
      maxWidth: '95vw',
      maxHeight: '95vh',
    });

    dialogRef.afterClosed().subscribe((result) => {
      if (result) {
        this.loadFromJson(result);
      }
    });
  }

  private buildPayload(): ApiKeyEndpointBody & { id: string } {
    const value = this.form.getRawValue();
    return {
      id: value.id ?? '',
      name: value.name ?? '',
      description: value.description || undefined,
      url: value.url?.trim() ?? '',
      auth: buildAuthConfig({
        authType: value.authType ?? 'none',
        authHeaderName: value.authHeaderName ?? '',
        authHeaderValue: value.authHeaderValue ?? '',
        authValueSource: value.authValueSource,
        authSecretRef: value.authSecretRef,
      }),
      // Empty goes back to the default events, also on an update.
      ...(this.choosesEvents ? { events: value.events.length ? value.events : null } : {}),
    };
  }

  private loadFromJson(json: Partial<ApiKeyEndpointBody & { id: string }>): void {
    this.form.patchValue({
      id: json.id || '',
      name: json.name || '',
      description: json.description || '',
      url: json.url || '',
      ...toAuthFormValue(json.auth as LooseAuth),
      events: json.events ?? [],
    });
    // The fields changed without being typed in; the page says there are unsaved changes.
    this.form.markAsDirty();
  }
}
