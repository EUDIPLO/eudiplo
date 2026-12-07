import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Secret } from '../secrets/secret-form';
import { ApiKeyValueFieldsComponent } from './api-key-value-fields.component';
import type { AuthFormValue } from './auth-display.util';

const crm = {
  id: 'crm-key',
  description: 'CRM API key',
  source: { type: 'stored' },
  uses: ['WebhookEndpoint:auth.config.value'],
  destinations: ['https://crm.example'],
  allowAnyDestination: false,
} as Secret;

@Component({
  imports: [ApiKeyValueFieldsComponent],
  // The tests change the state directly, as the form does.
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <app-api-key-value-fields
      [valueSource]="valueSource"
      [headerValue]="headerValue"
      [valueType]="valueType"
      [secretRef]="secretRef"
      [secrets]="secrets"
      [secretsLoading]="secretsLoading"
      [secretsError]="secretsError"
      [options]="options"
      [unlisted]="unlisted"
      [chosen]="undefined"
      fieldLabel="Webhook endpoint: API key"
      field="WebhookEndpoint:auth.config.value"
      [valueLabel]="valueLabel"
      [valueRequired]="valueRequired"
      [valueHint]="valueHint"
      [valueChoiceLabel]="valueChoiceLabel"
      [secretChoiceLabel]="secretChoiceLabel"
      (retry)="retries = retries + 1"
    />
  `,
})
class HostComponent {
  valueSource = new FormControl<AuthFormValue['authValueSource']>('secret', {
    nonNullable: true,
  });
  headerValue: FormControl<string | null> | undefined = new FormControl<string | null>('');
  secretRef = new FormControl('', { nonNullable: true });
  secrets: Secret[] | undefined;
  secretsLoading = false;
  secretsError = '';
  options: Secret[] = [];
  unlisted: { id: string; reason: string } | undefined;
  valueType: 'password' | 'text' = 'password';
  valueLabel = 'Header value';
  valueRequired = false;
  valueHint = 'Stored encrypted. It is never shown again.';
  valueChoiceLabel = 'Enter a value';
  secretChoiceLabel = 'Use a secret';
  retries = 0;
}

function render(state: Partial<HostComponent>) {
  TestBed.configureTestingModule({ imports: [HostComponent], providers: [provideRouter([])] });
  const fixture = TestBed.createComponent(HostComponent);
  Object.assign(fixture.componentInstance, state);
  fixture.detectChanges();
  return { fixture, host: fixture.componentInstance, page: fixture.nativeElement as HTMLElement };
}

describe('ApiKeyValueFieldsComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('says that the secrets load', () => {
    const { page } = render({ secretsLoading: true });

    expect(page.querySelector('output')?.textContent).toBe('Loading secrets…');
    expect(page.querySelector('mat-select')).toBeNull();
    expect(page.querySelector('input[matinput]')).toBeNull();
  });

  it('takes the ID as text after a failed load, and shows the select once Retry loaded them', () => {
    const { fixture, host, page } = render({ secretsError: 'Failed to load the secrets: down' });

    expect(page.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load the secrets: down. Enter the ID of the secret.'
    );
    expect(page.querySelector('input[placeholder="crm-api-key"]')).not.toBeNull();
    const retry = [...page.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Retry'
    )!;
    retry.click();
    expect(host.retries).toBe(1);

    // The form clears the error and loads, then lists the secrets.
    Object.assign(host, { secretsError: '', secretsLoading: true });
    fixture.detectChanges();
    expect(page.querySelector('output')?.textContent).toBe('Loading secrets…');
    Object.assign(host, { secretsLoading: false, secrets: [crm], options: [crm] });
    fixture.detectChanges();
    expect(page.querySelector('mat-select')).not.toBeNull();
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(page.querySelector('input[placeholder="crm-api-key"]')).toBeNull();
  });

  it.each([
    ['may not be used by this field', 'kms-token (may not be used by this field)'],
    ['not found', 'gone-key (not found)'],
  ])('keeps an unlisted ID selectable and says why: %s', async (reason, label) => {
    const id = label.split(' ')[0];
    const { fixture, host, page } = render({
      secrets: [crm],
      options: [crm],
      unlisted: { id, reason },
    });
    host.secretRef.setValue(id);
    fixture.detectChanges();

    page.querySelector<HTMLElement>('mat-select .mat-mdc-select-trigger')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const options = [...document.querySelectorAll('mat-option')].map((option) =>
      option.textContent?.replace(/\s+/g, ' ').trim()
    );
    expect(options).toEqual(['crm-key CRM API key', label]);
  });

  it('labels the value field in the case of its neighbours', () => {
    const { page } = render({
      valueSource: new FormControl<AuthFormValue['authValueSource']>('value', {
        nonNullable: true,
      }),
      valueLabel: 'Header Value',
    });

    expect(page.querySelector('mat-label')?.textContent?.trim()).toBe('Header Value');
    expect(page.querySelector('input[type="password"]')).not.toBeNull();
  });

  it('shows the value as text when the form asks, such as for a secret reference', () => {
    const { page } = render({
      valueSource: new FormControl<AuthFormValue['authValueSource']>('value', {
        nonNullable: true,
      }),
      valueType: 'text',
    });

    expect(page.querySelector('input[type="password"]')).toBeNull();
    expect(page.querySelector('input[autocomplete="new-password"]')?.getAttribute('type')).toBe(
      'text'
    );
  });

  it('marks the value as required only when the form says so', () => {
    const marker = (page: HTMLElement) => page.querySelector('mat-form-field .required-marker');
    const optional = render({ valueSource: valueSource('value') });
    expect(marker(optional.page)).toBeNull();
    // An optional value stays valid while empty.
    expect(optional.host.headerValue?.valid).toBe(true);
    TestBed.resetTestingModule();

    const required = render({ valueSource: valueSource('value'), valueRequired: true });
    // No validator of the field's own: one would stay on the control after the input is gone.
    expect(required.host.headerValue?.valid).toBe(true);
    expect(marker(required.page)?.textContent).toContain('(required)');
  });

  it('offers a value without a field to enter it, such as a secret EUDIPLO generates', () => {
    const { page } = render({
      valueSource: valueSource('value'),
      headerValue: undefined,
      valueHint: 'EUDIPLO generates the secret.',
      valueChoiceLabel: 'Generate a secret',
      secretChoiceLabel: 'Use a secret of the tenant',
    });

    expect(
      [...page.querySelectorAll('mat-radio-button')].map((radio) => radio.textContent?.trim())
    ).toEqual(['Generate a secret', 'Use a secret of the tenant']);
    expect(page.querySelector('input')?.getAttribute('type')).toBe('radio');
    expect(page.querySelector('input[type="password"]')).toBeNull();
    expect(page.querySelector('p.hint')?.textContent?.trim()).toBe('EUDIPLO generates the secret.');
  });

  it('marks the secret as required, in the select and in the ID field', () => {
    const label = (page: HTMLElement) =>
      page.querySelector('mat-form-field mat-label')?.textContent?.replace(/\s+/g, ' ').trim();
    const select = render({ secrets: [crm], options: [crm] });
    expect(label(select.page)).toBe('Secret * (required)');
    TestBed.resetTestingModule();

    const byId = render({ secretsError: 'Failed to load the secrets: down' });
    expect(label(byId.page)).toBe('Secret ID * (required)');
  });
});

function valueSource(value: AuthFormValue['authValueSource']) {
  return new FormControl<AuthFormValue['authValueSource']>(value, { nonNullable: true });
}
