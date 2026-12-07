import { inject } from '@angular/core';
import type { AbstractControl, ValidationErrors } from '@angular/forms';

import { JwtService } from '../services/jwt.service';
import { getApiErrorMessage } from '../utils/error-message';
import {
  type Secret,
  SECRET_ID_PATTERN,
  type SecretField,
  secretFieldLabel,
  secretUseRefusal,
} from './secret-form';
import { SECRET_ROLES, SecretService } from './secret.service';

/**
 * The secrets a form offers for one field that may name a secret, such as the API key of a
 * webhook endpoint or the upstream client secret of a chained authorization server. With
 * `secrets:manage` the form lists them in a select; without it, or when the list cannot be
 * loaded, the form takes the ID as text. Create it in an injection context.
 */
export class SecretPicker {
  /** Whether the caller may list the tenant's secrets. */
  readonly canList = inject(JwtService).hasRole(SECRET_ROLES);
  /** The tenant's secrets, once loaded; undefined while they load or could not be loaded. */
  secrets: Secret[] | undefined;
  loading = false;
  /** Set when the secrets could not be loaded; the form then takes the ID as text. */
  error = '';
  /** Set when the user opened the secret create page in a new tab; returning reloads the list. */
  creating = false;
  private readonly service = inject(SecretService);

  /**
   * @param field The field, read when needed, since a subclass may set it after construction.
   * @param loaded Called after the secrets loaded, to check the chosen IDs again.
   * @param changed Called after every load, also a failed one, for a host that renders OnPush.
   */
  constructor(
    private readonly field: () => SecretField,
    private readonly loaded: () => void = () => undefined,
    private readonly changed: () => void = () => undefined
  ) {}

  /** The field the secrets must list in their `uses`. */
  get fieldName(): SecretField {
    return this.field();
  }

  /** The field's name, such as "Webhook endpoint: API key". */
  get fieldLabel(): string {
    return secretFieldLabel(this.field());
  }

  /** Loads the secrets when the caller may list them. */
  init(): void {
    if (this.canList) this.load();
  }

  load(): void {
    this.loading = true;
    this.error = '';
    this.service
      .getAll()
      .then(
        (secrets) => {
          this.secrets = secrets;
          this.loaded();
        },
        (error) => {
          console.error('Load error:', error);
          this.secrets = undefined;
          this.error = getApiErrorMessage(error, 'Failed to load the secrets');
        }
      )
      .finally(() => {
        this.loading = false;
        this.changed();
      });
  }

  /** After creating a secret in another tab, the user returns: the list loads again. */
  returned(): void {
    if (!this.creating || !this.canList) return;
    this.creating = false;
    this.load();
  }

  /** The secrets the field may use, the choices of the select. */
  get options(): Secret[] {
    const field = this.field();
    return (this.secrets ?? []).filter((secret) =>
      (secret.uses as readonly string[]).includes(field)
    );
  }

  /** The secret with this ID when it is listed, whether the field may use it or not. */
  chosen(id: string): Secret | undefined {
    const trimmed = id.trim();
    return this.secrets?.find((secret) => secret.id === trimmed);
  }

  /**
   * The ID when the select has no option for it, such as a secret the field may no longer use
   * or that no longer exists; it stays selectable and says why.
   */
  unlisted(id: string): { id: string; reason: string } | undefined {
    const trimmed = id.trim();
    if (!trimmed || !this.secrets || this.options.some((secret) => secret.id === trimmed)) {
      return undefined;
    }
    return {
      id: trimmed,
      reason: this.chosen(trimmed) ? 'may not be used by this field' : 'not found',
    };
  }

  /**
   * Why the backend would refuse this ID for a value sent to `url`, as far as the loaded list
   * tells: missing, malformed, unknown, not for this field, or not for the URL's origin.
   */
  errors(id: string, url: string): ValidationErrors | null {
    const trimmed = id.trim();
    if (!trimmed) return { required: true };
    if (!SECRET_ID_PATTERN.test(trimmed)) return { pattern: true };
    if (!this.secrets) return null;
    const secret = this.chosen(trimmed);
    if (!secret) return { refused: `Secret "${trimmed}" does not exist in this tenant` };
    const refusal = secretUseRefusal(secret, this.field(), url);
    return refusal ? { refused: refusal } : null;
  }

  /** The local message under the secret field for the control's errors. */
  static errorMessage(control: AbstractControl): string {
    if (control.hasError('required')) return 'Choose the secret';
    if (control.hasError('pattern')) {
      return 'Use lowercase letters, digits, _ and -, starting with a letter or digit';
    }
    return (control.getError('refused') as string | undefined) ?? '';
  }
}
