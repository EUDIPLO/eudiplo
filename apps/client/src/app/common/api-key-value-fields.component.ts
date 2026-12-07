import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { type FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatRadioModule } from '@angular/material/radio';
import { MatSelectModule } from '@angular/material/select';
import { type Params, RouterModule } from '@angular/router';
import { MatTooltipModule } from '@angular/material/tooltip';

import type { Secret } from '../secrets/secret-form';
import type { AuthFormValue } from './auth-display.util';
import { fromFormQueryParams } from './return-to-form';

/**
 * The API key fields of a webhook endpoint or attribute provider form: a value entered here, or
 * a secret of the tenant, chosen from a select when the secrets could be listed and by its ID
 * otherwise. The form owns the controls and says what is wrong with them.
 */
@Component({
  selector: 'app-api-key-value-fields',
  imports: [
    ReactiveFormsModule,
    RouterModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatRadioModule,
    MatSelectModule,
    MatTooltipModule,
  ],
  template: `
    <mat-radio-group
      [formControl]="valueSource"
      class="key-sources"
      [attr.aria-label]="sourceLabel"
    >
      <mat-radio-button value="value">{{ valueChoiceLabel }}</mat-radio-button>
      <mat-radio-button value="secret">{{ secretChoiceLabel }}</mat-radio-button>
    </mat-radio-group>

    @if (valueSource.value === 'value' && !headerValue) {
      <!-- No value to enter, such as a client secret that EUDIPLO generates -->
      <p class="hint">{{ valueHint }}</p>
    } @else if (valueSource.value === 'value' && headerValue) {
      <mat-form-field appearance="outline" subscriptSizing="dynamic">
        <!-- Not the required attribute: it would add a validator that outlives this input. -->
        <mat-label
          >{{ valueLabel }}
          @if (valueRequired) {
            <span class="required-marker"
              ><span aria-hidden="true">&nbsp;*</span
              ><span class="visually-hidden"> (required)</span></span
            >
          }
        </mat-label>
        <input
          matInput
          [formControl]="headerValue"
          [type]="valueType"
          autocomplete="new-password"
          placeholder="secret-value"
        />
        <mat-icon matSuffix aria-hidden="true">lock</mat-icon>
        @if (loadedStoredValue) {
          <mat-hint>{{ keptHint }}</mat-hint>
        } @else {
          <mat-hint>{{ valueHint }}</mat-hint>
        }
        <mat-error>{{ headerValueError }}</mat-error>
      </mat-form-field>
    } @else if (secrets) {
      <div class="secret-row">
        <mat-form-field appearance="outline" subscriptSizing="dynamic" class="grow">
          <mat-label
            >Secret<span class="required-marker"
              ><span aria-hidden="true">&nbsp;*</span
              ><span class="visually-hidden"> (required)</span></span
            ></mat-label
          >
          <mat-select [formControl]="secretRef">
            <mat-select-trigger>{{ secretRef.value }}</mat-select-trigger>
            @for (secret of options; track secret.id) {
              <mat-option [value]="secret.id">
                {{ secret.id }}
                @if (secret.description) {
                  <span class="secret-description">{{ secret.description }}</span>
                }
              </mat-option>
            }
            @if (unlisted) {
              <mat-option [value]="unlisted.id"
                >{{ unlisted.id }} ({{ unlisted.reason }})</mat-option
              >
            }
          </mat-select>
          @if (chosen?.allowAnyDestination) {
            <mat-hint>{{ anyDestinationHint }}</mat-hint>
          } @else if (chosen?.destinations?.length) {
            <mat-hint>Sent only to {{ chosen?.destinations?.join(', ') }}.</mat-hint>
          } @else {
            <mat-hint>The secrets this field may use.</mat-hint>
          }
          <mat-error>{{ secretRefError }}</mat-error>
        </mat-form-field>
        <button
          matButton
          type="button"
          class="reload"
          [disabled]="secretsLoading"
          disabledInteractive
          [matTooltip]="secretsLoading ? 'Loading the secrets…' : 'Load the secrets again'"
          aria-label="Reload secrets"
          (click)="retry.emit()"
        >
          <mat-icon>refresh</mat-icon>
          Reload
        </button>
      </div>
      <p class="hint" [attr.role]="options.length === 0 ? 'status' : null">
        @if (options.length === 0) {
          No secret may be used by this field yet.
        }
        <a
          [routerLink]="['/secrets', 'create']"
          [queryParams]="createQueryParams"
          target="_blank"
          rel="noopener"
          (click)="createOpened.emit()"
          aria-label="Create a secret (opens in a new tab)"
          >Create a secret</a
        >
        that {{ fieldLabel }} may use. Back here, the list reloads.
      </p>
      @if (secretHint) {
        <p class="hint">{{ secretHint }}</p>
      }
    } @else if (secretsLoading) {
      <p class="hint"><output>Loading secrets…</output></p>
    } @else {
      @if (secretsError) {
        <p class="hint warning" role="alert">
          {{ secretsError }}. Enter the ID of the secret.
          <button matButton type="button" (click)="retry.emit()">Retry</button>
        </p>
      }
      <mat-form-field appearance="outline" subscriptSizing="dynamic">
        <mat-label
          >Secret ID<span class="required-marker"
            ><span aria-hidden="true">&nbsp;*</span
            ><span class="visually-hidden"> (required)</span></span
          ></mat-label
        >
        <input matInput [formControl]="secretRef" [placeholder]="idPlaceholder" />
        <mat-hint
          >The ID of a secret that {{ fieldLabel }} may use. Someone with the secrets:manage role
          defines secrets.</mat-hint
        >
        <mat-error>{{ secretRefError }}</mat-error>
      </mat-form-field>
      @if (secretHint) {
        <p class="hint">{{ secretHint }}</p>
      }
    }
  `,
  styleUrl: './api-key-value-fields.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class ApiKeyValueFieldsComponent {
  @Input({ required: true }) valueSource!: FormControl<AuthFormValue['authValueSource']>;
  /** The value field; without it, the value choice has no field, only {@link valueHint}. */
  @Input() headerValue: FormControl<string | null> | undefined;
  /** `text` shows the value, such as a secret reference, which holds no secret itself. */
  @Input() valueType: 'password' | 'text' = 'password';
  @Input({ required: true }) secretRef!: FormControl<string>;
  /** Whether the loaded endpoint has a stored value, which the empty field keeps. */
  @Input() loadedStoredValue = false;
  /**
   * Whether the form refuses an empty value, which marks the field as required: an API key
   * must be entered, an upstream client secret is optional. A secret, once chosen as the
   * source, must always be named.
   */
  @Input() valueRequired = false;
  /** The tenant's secrets, or undefined when they could not be listed. */
  @Input() secrets: Secret[] | undefined;
  @Input() secretsLoading = false;
  @Input() secretsError = '';
  /** The secrets this field may use. */
  @Input() options: Secret[] = [];
  /** The chosen ID when no option has it, with the reason. */
  @Input() unlisted: { id: string; reason: string } | undefined;
  /** The chosen secret, when listed. */
  @Input() chosen: Secret | undefined;
  @Input() headerValueError = '';
  @Input() secretRefError = '';
  /** The field's name, such as "Webhook endpoint: API key". */
  @Input() fieldLabel = '';
  /** The field, such as `WebhookEndpoint:auth.config.value`. */
  @Input() field = '';
  /** Label of the value field, in the case of its neighbours, such as "Header value". */
  @Input() valueLabel = 'Header value';
  /** Hint under a new value. */
  @Input() valueHint = 'Stored encrypted. It is never shown again.';
  /** Hint under a stored value, which the field keeps. */
  @Input() keptHint = 'Kept unless you enter a new key; enter it again for a new URL.';
  /** Further hint for a secret, such as which origins it must list. */
  @Input() secretHint = '';
  /** Label of the choice that gives the value here. */
  @Input() valueChoiceLabel = 'Enter a value';
  /** Label of the choice that names a secret of the tenant. */
  @Input() secretChoiceLabel = 'Use a secret';
  /** Name of the choice between a value and a secret. */
  @Input() sourceLabel = 'How the API key is given';
  /** Hint under a chosen secret that may go to any address. */
  @Input() anyDestinationHint = 'Sent to any address, including this URL.';
  /** Placeholder of the secret ID field. */
  @Input() idPlaceholder = 'crm-api-key';
  /** Loads the secrets again. */
  @Output() readonly retry = new EventEmitter<void>();
  /** The user opened the secret create page in a new tab; the form reloads on return. */
  @Output() readonly createOpened = new EventEmitter<void>();

  /** The create page preselects this field and offers the way back to this tab. */
  get createQueryParams(): Params {
    return fromFormQueryParams(this.field ? { uses: this.field } : {});
  }
}
