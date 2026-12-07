import { TestBed } from '@angular/core/testing';
import { MatSelect } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import type { SecretResponseDto } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { SecretService } from '../secret.service';
import { SecretCreateComponent } from './secret-create.component';

const webhook = 'WebhookEndpoint:auth.config.value' as const;
const provider = 'AttributeProvider:auth.config.value' as const;

const stored: SecretResponseDto = {
  id: 'crm-key',
  description: 'API key of the CRM',
  source: { type: 'stored' },
  uses: [webhook],
  destinations: ['https://crm.example'],
  allowAnyDestination: false,
  valueUpdatedAt: '2026-12-01T10:00:00.000Z',
};

const shop = {
  kind: 'WebhookEndpoint',
  id: 'shop',
  description: "webhook endpoint 'shop'",
} as const;

async function render(
  id: string | null,
  service: Partial<SecretService>,
  query: Record<string, string> = {},
  ownership?: Partial<ConfigOwnershipService>
) {
  const snackBar = { open: vi.fn() };
  const navigate = vi.fn().mockResolvedValue(true);
  await TestBed.configureTestingModule({
    imports: [SecretCreateComponent],
    providers: [
      provideRouter([]),
      { provide: SecretService, useValue: service },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: {
            paramMap: convertToParamMap(id ? { id } : {}),
            queryParamMap: convertToParamMap(query),
          },
        },
      },
      { provide: MatSnackBar, useValue: snackBar },
      ...(ownership ? [{ provide: ConfigOwnershipService, useValue: ownership }] : []),
    ],
  }).compileComponents();
  TestBed.inject(Router).navigate = navigate;
  const fixture = TestBed.createComponent(SecretCreateComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const page = fixture.nativeElement as HTMLElement;
  return { fixture, page, component: fixture.componentInstance, snackBar, navigate };
}

/** Renders the edit page of `secret` once it has loaded. */
async function renderEdit(
  secret: SecretResponseDto,
  service: Partial<SecretService> = {},
  ownership?: Partial<ConfigOwnershipService>
) {
  const rendered = await render(
    secret.id,
    { getById: vi.fn().mockResolvedValue(secret), ...service },
    {},
    ownership
  );
  await vi.waitFor(() => expect(rendered.component.loaded).toBeDefined());
  rendered.fixture.detectChanges();
  return rendered;
}

describe('SecretCreateComponent', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('locks Update of a file-managed secret and says why', async () => {
    const replace = vi.fn();
    // Every secret comes from a tenant folder.
    const get = vi.fn(async () => ({ ownership: 'file-managed', source: 'folder:acme' }) as never);
    const { fixture, page, component } = await renderEdit(stored, { replace }, { get });
    const update = [...page.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(
      (button) => button.textContent?.trim() === 'Update'
    )!;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(update.getAttribute('aria-disabled')).toBe('true');
      expect(page.querySelector('app-config-ownership-notice')?.textContent).toContain(
        'Managed by a configuration bundle'
      );
    });
    expect(update.classList).toContain('config-managed-action');
    expect(get).toHaveBeenCalledWith('Secret', 'crm-key');

    component.form.patchValue({ description: 'changed' });
    update.click();
    expect(replace).not.toHaveBeenCalled();
  });

  it('shows no lock notice and no lock on Create, which has no resource yet', async () => {
    const get = vi.fn(async () => ({ ownership: 'file-managed' }) as never);
    const { fixture, page } = await render(null, {}, {}, { get });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.querySelector('app-config-ownership-notice')).toBeNull();
    const create = [...page.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(
      (button) => button.textContent?.trim() === 'Create'
    )!;
    expect(create.classList).not.toContain('config-managed-action');
    expect(get).not.toHaveBeenCalled();
  });

  it('refuses the ID create, whose page would be the create form, and says why', async () => {
    const { component } = await render(null, {});
    const { id } = component.form.controls;
    id.setValue('create');
    id.markAsTouched();
    expect(id.hasError('reserved')).toBe(true);
    expect(component.fieldError('id')).toBe(
      '"create" cannot be an ID: /secrets/create opens the create form, so the secret would have no page'
    );
    // `edit` still has its page: /secrets/edit matches the secret's route.
    id.setValue('edit');
    expect(id.valid).toBe(true);
  });

  it('marks chosen fields that cannot name a secret yet, and says when only such are chosen', async () => {
    const { fixture, page, component } = await render(null, {});
    const hint = () =>
      [...page.querySelectorAll('mat-hint')].find((element) =>
        element.textContent?.includes('None of these fields can name a secret yet')
      );
    // A field of a newer backend, which this client does not know.
    const future = 'Future:field' as never;

    component.form.controls.uses.setValue([future]);
    fixture.detectChanges();
    expect(component.selectedFieldLabels).toBe('Future:field (cannot name a secret yet)');
    expect(hint()).toBeDefined();

    component.form.controls.uses.setValue([future, webhook]);
    fixture.detectChanges();
    expect(component.selectedFieldLabels).toBe(
      'Future:field (cannot name a secret yet), Webhook endpoint: API key'
    );
    expect(hint()).toBeUndefined();
  });

  it('says that a PKCS#11 PIN and a client secret need Any address while only origins are allowed', async () => {
    const { fixture, page, component } = await render(null, {});
    const notice = () =>
      [...page.querySelectorAll('.notice')].find((element) =>
        element.textContent?.includes('sent to no address with an origin')
      );

    component.form.controls.uses.setValue([webhook]);
    fixture.detectChanges();
    expect(notice()).toBeUndefined();

    component.form.controls.uses.setValue([webhook, 'KmsConfig:providers.*.pin']);
    fixture.detectChanges();
    expect(notice()?.textContent).toContain('KMS provider (PKCS#11): PIN is');

    component.form.controls.uses.setValue(['Client:secret', 'KmsConfig:providers.*.pin']);
    fixture.detectChanges();
    expect(notice()?.textContent?.replace(/\s+/g, ' ')).toContain(
      'API client: client secret, KMS provider (PKCS#11): PIN are sent to no address'
    );

    component.form.controls.destinationMode.setValue('any');
    fixture.detectChanges();
    expect(notice()).toBeUndefined();
  });

  it('creates a stored secret with a password field and opens its page', async () => {
    const create = vi.fn().mockResolvedValue(stored);
    const { page, component, navigate, snackBar } = await render(null, { create });

    const value = page.querySelector<HTMLInputElement>('input[formControlName="value"]')!;
    expect(value.type).toBe('password');
    expect(page.textContent).toContain('One line. Stored encrypted. It is never shown again.');
    expect(page.querySelector('.info-box[role="note"]')?.textContent).toContain(
      'Webhook endpoints and attribute providers can name a secret'
    );

    component.form.patchValue({
      id: 'crm-key',
      description: ' API key of the CRM ',
      uses: [webhook],
      source: { value: 's3cret' },
    });
    // A new secret starts with one origin row.
    expect(component.destinations.length).toBe(1);
    component.destinations.at(0).setValue('https://CRM.example:443/');
    component.onSubmit();

    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith({
      id: 'crm-key',
      description: 'API key of the CRM',
      uses: [webhook],
      destinations: ['https://crm.example'],
      allowAnyDestination: false,
      source: { type: 'stored', value: 's3cret' },
    });
    expect(snackBar.open).toHaveBeenCalledWith('Secret created', 'Close', { duration: 3000 });
    expect(navigate).toHaveBeenCalledWith(['../', 'crm-key'], expect.anything());
  });

  it('requires an ID, a field and a value before it sends a new secret', async () => {
    const create = vi.fn();
    const { component, snackBar } = await render(null, { create });

    component.onSubmit();

    expect(create).not.toHaveBeenCalled();
    const { id, uses, source } = component.form.controls;
    expect(id.hasError('required')).toBe(true);
    expect(uses.hasError('required')).toBe(true);
    expect(source.controls.value.hasError('required')).toBe(true);
    expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(
      'Check the highlighted fields in Secret, Source, Fields, Destinations.'
    );

    id.setValue('CRM key');
    expect(id.hasError('pattern')).toBe(true);
  });

  it('sends only the fields of the chosen source', async () => {
    const create = vi.fn().mockResolvedValue(stored);
    const { component } = await render(null, { create });
    const { source } = component.form.controls;

    component.form.patchValue({ id: 'vault-key', uses: [webhook] });
    source.controls.type.setValue('vault');
    expect(source.controls.value.disabled).toBe(true);
    source.patchValue({ mount: 'kv', path: 'eudiplo/crm', key: 'api_key', version: 2 });
    component.form.controls.destinationMode.setValue('any');
    component.onSubmit();

    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toEqual({
      id: 'vault-key',
      description: null,
      uses: [webhook],
      destinations: null,
      allowAnyDestination: true,
      source: { type: 'vault', mount: 'kv', path: 'eudiplo/crm', key: 'api_key', version: 2 },
    });
  });

  it('shows the backend reason when the source is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const create = vi.fn().mockRejectedValue({
      statusCode: 400,
      message: 'source: the secret policy grants the tenant no environment variable',
    });
    const { component, snackBar } = await render(null, { create });

    component.form.patchValue({ id: 'env-key', uses: [webhook] });
    component.form.controls.source.patchValue({ type: 'env' });
    component.form.controls.source.patchValue({ name: 'CRM_API_KEY' });
    component.destinations.at(0).setValue('https://crm.example');
    component.onSubmit();

    await vi.waitFor(() =>
      expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(
        'Failed to create secret. Check the highlighted fields.'
      )
    );
    // A reason without a reference in front of it stands under the field as it is.
    expect(component.form.controls.source.controls.name.getError('server')).toBe(
      'The secret policy grants the tenant no environment variable'
    );
    expect(component.saving).toBe(false);
  });

  it('keeps a refused stored source in the snackbar, since no field names it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const create = vi.fn().mockRejectedValue({
      statusCode: 400,
      message: 'source: only a tenant defines secrets of its own',
    });
    const { component, snackBar } = await render(null, { create });
    component.form.patchValue({ id: 'crm-key', uses: [webhook], source: { value: 's3cret' } });
    component.destinations.at(0).setValue('https://crm.example');
    component.onSubmit();

    await vi.waitFor(() =>
      expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(
        'Failed to create secret: source: only a tenant defines secrets of its own'
      )
    );
    const { source } = component.form.controls;
    for (const name of ['value', 'name', 'mount', 'path', 'key'] as const) {
      expect(source.controls[name].hasError('server'), name).toBe(false);
      expect(source.controls[name].touched, name).toBe(false);
    }
  });

  it('edits a stored secret without showing or sending its value', async () => {
    const replace = vi.fn().mockResolvedValue(stored);
    const { page, component, navigate } = await renderEdit(stored, { replace });

    const value = page.querySelector<HTMLInputElement>('input[formControlName="value"]')!;
    expect(value.value).toBe('');
    expect(value.placeholder).toBe('Leave empty to keep the stored value');
    expect(page.textContent).toContain('To add a field or an origin, enter the value again.');
    expect(component.form.controls.id.disabled).toBe(true);
    expect(page.querySelector('h1')?.textContent?.trim()).toBe('Edit Secret');

    component.form.patchValue({ description: 'CRM key' });
    component.onSubmit();

    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(replace).toHaveBeenCalledWith('crm-key', {
      description: 'CRM key',
      uses: [webhook],
      destinations: ['https://crm.example'],
      allowAnyDestination: false,
      source: { type: 'stored' },
    });
    expect(navigate).toHaveBeenCalledWith(['../../', 'crm-key'], expect.anything());
  });

  it('requires the value again once the edit adds a field or an origin', async () => {
    const replace = vi.fn().mockResolvedValue(stored);
    const { fixture, page, component } = await renderEdit(stored, { replace });
    const value = component.form.controls.source.controls.value;

    // Narrowing keeps the stored value.
    component.destinations.at(0).setValue('https://crm.example');
    expect(value.valid).toBe(true);

    component.form.controls.uses.setValue([webhook, provider]);
    fixture.detectChanges();
    expect(component.requirement).toBe('widened');
    expect(value.hasError('required')).toBe(true);
    expect(page.textContent).toContain('Enter the value again');

    component.onSubmit();
    expect(replace).not.toHaveBeenCalled();

    // Back to the loaded fields, the empty value keeps the stored one again.
    component.form.controls.uses.setValue([webhook]);
    expect(value.valid).toBe(true);

    // An origin more widens too; removing it again narrows.
    component.addDestination();
    component.destinations.at(1).setValue('https://other.example');
    expect(value.hasError('required')).toBe(true);
    component.removeDestination(1);
    expect(value.valid).toBe(true);

    // Any address widens a secret that listed its origins.
    component.form.controls.destinationMode.setValue('any');
    expect(component.requirement).toBe('widened');
    expect(value.hasError('required')).toBe(true);

    value.setValue('n3w');
    component.onSubmit();
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls[0][1]).toMatchObject({
      destinations: null,
      allowAnyDestination: true,
      source: { type: 'stored', value: 'n3w' },
    });
  });

  it('says before saving that a new source deletes the stored value', async () => {
    const replace = vi.fn().mockResolvedValue(stored);
    const { fixture, page, component } = await renderEdit(stored, { replace });
    const { source } = component.form.controls;

    source.controls.type.setValue('env');
    source.controls.name.setValue('CRM_API_KEY');
    fixture.detectChanges();
    expect(page.textContent).toContain('Saving deletes the stored value. It cannot be recovered.');

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    component.onSubmit();
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining('Saving deletes the stored value')
    );
    expect(replace).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    component.onSubmit();
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls[0][1].source).toEqual({ type: 'env', name: 'CRM_API_KEY' });
  });

  it('asks for a value when a secret read from elsewhere becomes a stored one', async () => {
    const { component } = await renderEdit({
      ...stored,
      source: { type: 'env', name: 'CRM_API_KEY' },
      valueUpdatedAt: null,
    });

    component.form.controls.source.controls.type.setValue('stored');

    expect(component.requirement).toBe('no-stored-value');
    expect(component.form.controls.source.controls.value.hasError('required')).toBe(true);
  });

  it('keeps the form hidden while the secret cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fixture, page, component } = await render('crm-key', {
      getById: vi.fn().mockRejectedValue({ statusCode: 404, message: 'not found' }),
    });
    await vi.waitFor(() => expect(component.loadError).not.toBe(''));
    fixture.detectChanges();

    expect(page.querySelector('form')).toBeNull();
    expect(page.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load secret: not found'
    );
  });

  it('asks before unsaved changes are lost, but not after a save', async () => {
    const create = vi.fn().mockResolvedValue(stored);
    const { component, navigate } = await render(null, { create });
    expect(component.hasUnsavedChanges()).toBe(false);

    component.form.controls.id.markAsDirty();
    component.form.patchValue({ id: 'crm-key', uses: [webhook], source: { value: 's3cret' } });
    component.destinations.at(0).setValue('https://crm.example');
    expect(component.hasUnsavedChanges()).toBe(true);

    component.onSubmit();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(component.hasUnsavedChanges()).toBe(false);
  });
  it('refuses Vault parts the backend refuses and says what a valid one looks like', async () => {
    const create = vi.fn();
    const { fixture, page, component } = await render(null, { create });
    const { source } = component.form.controls;
    component.form.patchValue({ id: 'vault-key', uses: [webhook] });
    source.controls.type.setValue('vault');
    source.patchValue({ mount: 'kv/v2', path: '/eudiplo/crm/', key: 'api/key' });

    component.onSubmit();
    fixture.detectChanges();

    expect(create).not.toHaveBeenCalled();
    expect(source.controls.mount.hasError('pattern')).toBe(true);
    expect(source.controls.path.hasError('pattern')).toBe(true);
    expect(source.controls.key.hasError('pattern')).toBe(true);
    const errors = [...page.querySelectorAll('mat-error')].map((e) => e.textContent?.trim());
    expect(errors).toContain(
      'One segment, no /: letters, digits and . _ ~ + = , : -, at most 255 characters'
    );
    expect(errors).toContain(
      'Segments separated by single /, no / at the start or end: letters, digits and . _ ~ + = , : -, at most 1,024 characters'
    );
    expect(errors).toContain('Use letters, digits, . _ and -, at most 255 characters');

    source.patchValue({ mount: 'kv', path: 'eudiplo/acme/crm', key: 'api_key' });
    expect(source.valid).toBe(true);
  });

  it('refuses an origin listed twice and focuses the repeat', async () => {
    const create = vi.fn();
    const { fixture, page, component } = await render(null, { create });
    component.form.patchValue({ id: 'crm-key', uses: [webhook], source: { value: 's3cret' } });
    component.addDestination();
    fixture.detectChanges();
    component.destinations.at(0).setValue('https://crm.example');
    component.destinations.at(1).setValue('https://crm.example/');

    expect(component.destinations.errors).toEqual({ duplicate: 'An origin is listed twice' });
    component.onSubmit();
    fixture.detectChanges();

    expect(create).not.toHaveBeenCalled();
    expect(page.querySelector('p.hint.warning[role="alert"]')?.textContent).toContain(
      'An origin is listed twice'
    );
    const inputs = page.querySelectorAll<HTMLInputElement>(
      'input[placeholder="https://crm.example"]'
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(inputs[1]));
  });

  it('says that a value is too long and names the chosen fields by their labels', async () => {
    const create = vi.fn();
    const { component } = await render(null, { create });

    component.form.patchValue({
      id: 'crm-key',
      uses: [webhook],
      source: { value: 'v'.repeat(16_385) },
    });
    component.onSubmit();

    expect(create).not.toHaveBeenCalled();
    expect(component.valueError).toBe('At most 16,384 characters');
    expect(component.selectedFieldLabels).toBe('Webhook endpoint: API key');
  });

  it('adds at most 20 origins', async () => {
    const { component } = await render(null, {});
    for (let i = 0; i < 21; i++) component.addDestination();

    expect(component.destinations.length).toBe(20);
  });

  it('loads the secret to edit again on Retry and then shows the form', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const getById = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 500, message: 'Database unavailable' })
      .mockResolvedValue(stored);
    const { fixture, page, component } = await render('crm-key', { getById });
    await vi.waitFor(() => expect(component.loadError).not.toBe(''));
    fixture.detectChanges();
    expect(page.querySelector('form')).toBeNull();

    const retry = [...page.querySelectorAll<HTMLButtonElement>('app-load-error button')].find(
      (button) => button.textContent?.includes('Retry')
    )!;
    retry.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.querySelector<HTMLInputElement>('input[formControlName="id"]')?.value).toBe(
        'crm-key'
      );
    });
    expect(getById).toHaveBeenCalledTimes(2);
    expect(component.loadError).toBe('');
  });
  it('sends the value to any address only when chosen, and warns while it is', async () => {
    const create = vi.fn().mockResolvedValue(stored);
    const { fixture, page, component } = await render(null, { create });
    expect(component.form.controls.destinationMode.value).toBe('origins');
    component.form.patchValue({ id: 'crm-key', uses: [webhook], source: { value: 's3cret' } });

    // Only these origins needs at least one.
    component.removeDestination(0);
    component.onSubmit();
    fixture.detectChanges();
    expect(create).not.toHaveBeenCalled();
    expect(component.destinations.hasError('required')).toBe(true);
    expect(page.textContent).toContain('Add at least one origin, or choose Any address.');

    component.form.controls.destinationMode.setValue('any');
    fixture.detectChanges();
    expect(component.destinations.disabled).toBe(true);
    expect(page.querySelector('.notice.warning')?.textContent).toContain(
      'Whoever may write a field that names this secret then chooses where the value is sent.'
    );
    component.onSubmit();
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({
      destinations: null,
      allowAnyDestination: true,
    });
  });

  it('opens a secret that allows any address with that choice', async () => {
    const { component } = await renderEdit({
      ...stored,
      destinations: null,
      allowAnyDestination: true,
    } as never);

    expect(component.form.controls.destinationMode.value).toBe('any');
    expect(component.destinations.disabled).toBe(true);
    // Narrowing to origins keeps the stored value.
    component.form.controls.destinationMode.setValue('origins');
    component.addDestination();
    component.destinations.at(0).setValue('https://crm.example');
    expect(component.requirement).toBeUndefined();
  });
  it('creates a secret for a form in another tab and says to return there', async () => {
    const create = vi.fn().mockResolvedValue(stored);
    const { fixture, page, component, navigate } = await render(
      null,
      { create },
      { from: 'form', uses: provider }
    );
    // The field the form needs the secret for is chosen already.
    expect(component.form.controls.uses.value).toEqual([provider]);
    expect(component.hasUnsavedChanges()).toBe(false);

    component.form.patchValue({ id: 'crm-key', source: { value: 's3cret' } });
    component.destinations.at(0).setValue('https://crm.example');
    component.onSubmit();
    await vi.waitFor(() => expect(component.createdForForm).toBeDefined());
    fixture.detectChanges();

    expect(navigate).not.toHaveBeenCalled();
    expect(page.querySelector('form')).toBeNull();
    const card = page.querySelector('app-return-to-form');
    expect(card?.textContent).toContain('Secret "crm-key" created');
    expect(card?.querySelector('a')?.getAttribute('href')).toBe('/secrets/crm-key');
  });

  it('ignores a field in the link that does not take a secret', async () => {
    const { component } = await render(null, {}, { from: 'form', uses: 'Nothing:here' });

    expect(component.form.controls.uses.value).toEqual([]);
  });

  it('names the entries that use the secret, and asks before taking away what they rely on', async () => {
    const replace = vi.fn().mockResolvedValue(stored);
    const { fixture, page, component } = await renderEdit(
      { ...stored, uses: [webhook, provider], usedBy: [shop] },
      { replace }
    );
    expect(page.querySelector('.used-by')?.textContent).toContain(
      "Named by webhook endpoint 'shop'."
    );
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);

    // A description alone asks nothing.
    component.form.patchValue({ description: 'CRM key' });
    expect(component.narrowsUse).toBe(false);

    // A field less, an origin less, or origins instead of any address may stop the entries.
    component.form.controls.uses.setValue([webhook]);
    fixture.detectChanges();
    expect(component.narrowsUse).toBe(true);
    component.onSubmit();
    expect(confirm).toHaveBeenCalledWith(
      "webhook endpoint 'shop' names this secret. This change limits the fields or addresses the secret may be used for, so it may stop sending the secret's value. Continue?"
    );
    expect(replace).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    component.onSubmit();
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
  });

  it('asks nothing when no entry names the secret, and says so', async () => {
    const replace = vi.fn().mockResolvedValue(stored);
    const { page, component } = await renderEdit({ ...stored, usedBy: [] }, { replace });
    const confirm = vi.spyOn(window, 'confirm');
    expect(page.querySelector('.used-by')?.textContent).toContain(
      'Nothing names this secret: no webhook endpoint, attribute provider, authorization server, KMS provider, API client or status list publication target.'
    );

    component.destinations.at(0).setValue('https://other.example');
    component.form.controls.source.controls.value.setValue('n3w');
    component.onSubmit();

    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(confirm).not.toHaveBeenCalled();
  });

  it('names every entry by its description, in the note and in the question', async () => {
    const { page, component } = await renderEdit({
      ...stored,
      uses: [webhook, provider],
      usedBy: [
        shop,
        { kind: 'IssuanceConfig', id: 'login', description: "authorization server 'login'" },
      ],
    });
    expect(page.querySelector('.used-by')?.textContent).toContain(
      "Named by webhook endpoint 'shop', authorization server 'login'. Taking away a field or an origin may stop them from sending the value."
    );
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);

    component.form.controls.uses.setValue([webhook]);
    component.onSubmit();

    expect(confirm).toHaveBeenCalledWith(
      "webhook endpoint 'shop', authorization server 'login' name this secret. This change limits the fields or addresses the secret may be used for, so they may stop sending the secret's value. Continue?"
    );
  });

  it('puts a refused source under the field that names it and focuses that field', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // The backend names the reference, which the user never typed, before the reason.
    const refusal = (reference: string, reason: string) => ({
      statusCode: 400,
      error: 'Bad Request',
      message: `source: ${reference} is refused: ${reason}`,
    });
    const envReason = 'It is not a variable of this tenant';
    const create = vi
      .fn()
      .mockRejectedValueOnce(refusal('${env:OTHER_KEY}', 'it is not a variable of this tenant'));
    const { fixture, page, component, snackBar } = await render(null, { create });
    const { source } = component.form.controls;
    component.form.patchValue({ id: 'crm-key', uses: [webhook] });
    component.destinations.at(0).setValue('https://crm.example');
    source.controls.type.setValue('env');
    source.controls.name.setValue('OTHER_KEY');
    fixture.detectChanges();

    component.onSubmit();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    fixture.detectChanges();
    await fixture.whenStable();

    // The snackbar points to the field instead of repeating the reason.
    expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(
      'Failed to create secret. Check the highlighted fields.'
    );
    expect(source.controls.name.getError('server')).toBe(envReason);
    expect(source.controls.name.touched).toBe(true);
    const name = page.querySelector<HTMLInputElement>('input[formControlName="name"]')!;
    expect(name.closest('mat-form-field')?.querySelector('mat-error')?.textContent).toBe(envReason);
    await vi.waitFor(() => expect(document.activeElement).toBe(name));

    // Editing the field takes the backend's reason away.
    source.controls.name.setValue('EUDIPLO_ACME__CRM_API_KEY');
    expect(source.controls.name.valid).toBe(true);

    // A Vault source shows the reason under the path.
    const vaultReason = 'It is not below eudiplo/acme/';
    create.mockRejectedValueOnce(
      refusal('${vault:kv/other/crm#api_key}', 'it is not below eudiplo/acme/')
    );
    source.controls.type.setValue('vault');
    source.patchValue({ mount: 'kv', path: 'other/crm', key: 'api_key' });
    fixture.detectChanges();
    component.onSubmit();
    await vi.waitFor(() => expect(source.controls.path.getError('server')).toBe(vaultReason));
    fixture.detectChanges();
    await fixture.whenStable();
    const path = page.querySelector<HTMLInputElement>('input[formControlName="path"]')!;
    expect(path.closest('mat-form-field')?.querySelector('mat-error')?.textContent).toBe(
      vaultReason
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(path));
    expect(source.controls.mount.getError('server')).toBeNull();
  });

  it('leaves the fields alone when the refusal is not about the source', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const create = vi
      .fn()
      .mockRejectedValue({ statusCode: 409, message: "Secret 'crm-key' already exists" });
    const { component, snackBar } = await render(null, { create });
    const { source } = component.form.controls;
    component.form.patchValue({ id: 'crm-key', uses: [webhook] });
    component.destinations.at(0).setValue('https://crm.example');
    source.controls.type.setValue('env');
    source.controls.name.setValue('CRM_API_KEY');

    component.onSubmit();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());

    expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(
      "Failed to create secret: Secret 'crm-key' already exists"
    );
    expect(source.controls.name.valid).toBe(true);
  });

  it('marks the value as required only while it must be entered', async () => {
    const created = await render(null, {});
    const value = () =>
      created.page.querySelector<HTMLInputElement>('input[formControlName="value"]')!;
    expect(value().closest('mat-form-field')?.querySelector('.required-marker')).not.toBeNull();
    TestBed.resetTestingModule();

    // An empty field keeps the stored value, until the secret may reach a field more.
    const { fixture, page, component } = await renderEdit(stored);
    const stored$ = () => page.querySelector<HTMLInputElement>('input[formControlName="value"]')!;
    expect(stored$().closest('mat-form-field')?.querySelector('.required-marker')).toBeNull();
    expect(component.form.controls.source.controls.value.valid).toBe(true);

    component.form.controls.uses.setValue([webhook, provider]);
    fixture.detectChanges();
    expect(component.form.controls.source.controls.value.hasError('required')).toBe(true);
    expect(stored$().closest('mat-form-field')?.querySelector('.required-marker')).not.toBeNull();
  });

  it('offers every field as one that can name a secret, without an empty group', async () => {
    const { fixture, component } = await render(null, {});
    expect(component.fieldGroups.map((group) => [group.label, group.fields.length])).toEqual([
      ['Can name a secret', 13],
    ]);
    expect(component.fieldGroups[0].fields.slice(0, 6)).toEqual([
      webhook,
      provider,
      'IssuanceConfig:authorizationServers.*.upstream.clientSecret',
      'Client:secret',
      'Tenant:statusListPublication.secretAccessKey',
      'KmsConfig:providers.*.vaultToken',
    ]);

    fixture.debugElement.query(By.directive(MatSelect)).componentInstance.open();
    fixture.detectChanges();
    await fixture.whenStable();
    const groups = [...document.querySelectorAll('mat-optgroup')].map((group) => [
      group.querySelector('.mat-mdc-optgroup-label')?.textContent?.trim(),
      group.querySelectorAll('mat-option').length,
    ]);
    expect(groups).toEqual([['Can name a secret', 13]]);
    // Every field is selectable.
    expect(document.querySelectorAll('mat-option[aria-disabled="true"]')).toHaveLength(0);
    const client = [...document.querySelectorAll<HTMLElement>('mat-option')].find((option) =>
      option.textContent?.includes('Client:secret')
    )!;
    client.click();
    expect(component.form.controls.uses.value).toEqual(['Client:secret']);
  });
});
