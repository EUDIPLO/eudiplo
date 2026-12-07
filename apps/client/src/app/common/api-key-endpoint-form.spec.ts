import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigOwnershipService } from '../config-portability/config-ownership.service';
import { AttributeProviderCreateComponent } from '../issuance/attribute-provider/attribute-provider-create/attribute-provider-create.component';
import { AttributeProviderService } from '../issuance/attribute-provider/attribute-provider.service';
import { WebhookEndpointCreateComponent } from '../webhook-endpoint/webhook-endpoint-create/webhook-endpoint-create.component';
import { WebhookEndpointService } from '../webhook-endpoint/webhook-endpoint.service';
import { SecretService } from '../secrets/secret.service';
import { grantRoles } from './role-lock.testing';

const forms = [
  ['webhook endpoint', WebhookEndpointCreateComponent],
  ['attribute provider', AttributeProviderCreateComponent],
] as const;

function createForm(
  type: (typeof forms)[number][1],
  service: object,
  router = { navigate: vi.fn() }
) {
  const route = { snapshot: { paramMap: { get: () => null } } };
  const component = TestBed.runInInjectionContext(
    () =>
      new type(
        service as never,
        router as never,
        route as never,
        { open: vi.fn() } as never,
        {
          open: vi.fn(),
        } as never
      )
  );
  return { component, route, router };
}

describe.each(forms)('ApiKeyEndpointFormComponent create flow (%s)', (_noun, type) => {
  it('opens the new item on its own page after it was created', async () => {
    const create = vi.fn().mockResolvedValue({});
    const { component, route, router } = createForm(type, { create });
    component.form.patchValue({ id: 'hook-1', name: 'Hook', url: ' https://example.com/hook ' });

    component.onSubmit();
    await vi.waitFor(() => expect(router.navigate).toHaveBeenCalled());

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'hook-1', url: 'https://example.com/hook' })
    );
    expect(router.navigate).toHaveBeenCalledWith(['../', 'hook-1'], { relativeTo: route });
  });
});

describe.each(forms)('ApiKeyEndpointFormComponent URL check (%s)', (_noun, type) => {
  it.each(['https://example.com/hook', 'http://localhost:8080/claims', ' https://a.example '])(
    'accepts the absolute http or https URL %j',
    (url) => {
      const { component } = createForm(type, {});
      component.form.controls.url.setValue(url);

      expect(component.form.controls.url.valid).toBe(true);
    }
  );

  it.each([
    'example.com/hook',
    '/hook',
    'ftp://example.com/hook',
    'mailto:ops@example.com',
    'javascript:alert(1)',
  ])('rejects %j, which the backend would not call, and sends nothing', (url) => {
    const create = vi.fn();
    const { component } = createForm(type, { create });
    component.form.patchValue({ id: 'hook-1', name: 'Hook', url });

    component.onSubmit();

    expect(component.form.controls.url.hasError('url')).toBe(true);
    expect(component.urlError).toBe(
      'Enter an absolute http or https URL, such as https://example.com/path'
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('says the URL is required while it is empty', () => {
    const { component } = createForm(type, {});

    expect(component.urlError).toBe('URL is required');
  });
});

describe('WebhookEndpointCreateComponent URL check rendered', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('shows under the field why a relative URL cannot be saved', async () => {
    await TestBed.configureTestingModule({
      imports: [WebhookEndpointCreateComponent],
      providers: [
        provideRouter([]),
        { provide: WebhookEndpointService, useValue: { create: vi.fn() } },
        { provide: AttributeProviderService, useValue: {} },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
      ],
    })
      .overrideProvider(MatSnackBar, { useValue: { open: vi.fn() } })
      .compileComponents();
    const fixture = TestBed.createComponent(WebhookEndpointCreateComponent);
    fixture.detectChanges();
    const url = fixture.componentInstance.form.controls.url;
    url.setValue('example.com/hook');
    url.markAsTouched();
    fixture.detectChanges();

    const errors = [...(fixture.nativeElement as HTMLElement).querySelectorAll('mat-error')].map(
      (error) => error.textContent?.trim()
    );
    expect(errors).toContain(
      'Enter an absolute http or https URL, such as https://example.com/path'
    );
  });
});

describe.each(forms)('ApiKeyEndpointFormComponent edit with a stored URL (%s)', (_noun, type) => {
  it('asks for an http or https URL before saving, as the backend refuses other schemes on update', async () => {
    const getById = vi
      .fn()
      .mockResolvedValue({ id: 'hook-1', name: 'Hook', url: 'ftp://example.com/x' });
    const update = vi.fn();
    const route = { snapshot: { paramMap: { get: () => 'hook-1' } } };
    const component = TestBed.runInInjectionContext(
      () =>
        new type(
          { getById, update } as never,
          { navigate: vi.fn() } as never,
          route as never,
          { open: vi.fn() } as never,
          { open: vi.fn() } as never
        )
    );
    component.ngOnInit();
    await vi.waitFor(() => expect(component.loading).toBe(false));

    component.form.controls.name.setValue('Renamed');
    component.onSubmit();

    expect(update).not.toHaveBeenCalled();
    expect(component.urlError).toBe(
      'Enter an absolute http or https URL, such as https://example.com/path'
    );
  });
});

const crm = {
  id: 'crm-key',
  description: 'CRM API key',
  source: { type: 'stored' },
  uses: ['WebhookEndpoint:auth.config.value', 'AttributeProvider:auth.config.value'],
  destinations: ['https://crm.example'],
};
const other = {
  id: 'kms-token',
  source: { type: 'stored' },
  uses: ['KmsConfig:providers.*.vaultToken'],
  destinations: null,
};

describe.each(forms)('ApiKeyEndpointFormComponent API key from a secret (%s)', (_noun, type) => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  /** The form with the given roles and secrets; `id` opens it for editing. */
  async function secretForm(
    options: {
      roles?: string[];
      getAll?: () => Promise<unknown>;
      endpoint?: Record<string, unknown>;
      updateError?: unknown;
      keepLoading?: boolean;
    } = {}
  ) {
    grantRoles(options.roles ?? ['secrets:manage', 'issuance:manage', 'presentation:manage']);
    const getAll = vi.fn(options.getAll ?? (async () => [crm, other]));
    TestBed.configureTestingModule({
      providers: [{ provide: SecretService, useValue: { getAll } }],
    });
    const create = vi.fn().mockResolvedValue({});
    const update = options.updateError
      ? vi.fn().mockRejectedValue(options.updateError)
      : vi.fn().mockResolvedValue({});
    const getById = vi.fn().mockResolvedValue(options.endpoint);
    const snackBar = { open: vi.fn() };
    const route = {
      snapshot: { paramMap: { get: () => (options.endpoint ? 'hook-1' : null) } },
    };
    const component = TestBed.runInInjectionContext(
      () =>
        new type(
          { create, update, getById } as never,
          { navigate: vi.fn() } as never,
          route as never,
          snackBar as never,
          { open: vi.fn() } as never
        )
    );
    component.ngOnInit();
    if (!options.keepLoading) {
      await vi.waitFor(() => {
        expect(component.loading).toBe(false);
        expect(component.secretsLoading).toBe(false);
      });
    }
    return { component, create, update, getAll, snackBar };
  }

  function useSecret(
    component: InstanceType<typeof type>,
    id: string,
    url = 'https://crm.example/hook'
  ) {
    component.form.patchValue({
      id: 'hook-1',
      name: 'Hook',
      url,
      authType: 'apiKey',
      authHeaderName: 'X-Key',
      authValueSource: 'secret',
    });
    component.form.controls.authSecretRef.setValue(id);
  }

  it('offers the secrets its field may use and sends the chosen one by its ID', async () => {
    const { component, create } = await secretForm();

    expect(component.selectsSecret).toBe(true);
    expect(component.secretOptions.map((secret) => secret.id)).toEqual(['crm-key']);
    useSecret(component, 'crm-key');
    component.onSubmit();

    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0].auth).toEqual({
      type: 'apiKey',
      config: { headerName: 'X-Key', value: { secretRef: 'crm-key' } },
    });
  });

  it('says before saving that the secret may not be sent to the URL', async () => {
    const { component, create } = await secretForm();
    useSecret(component, 'crm-key', 'https://other.example/hook');

    expect(component.form.controls.authSecretRef.touched).toBe(true);
    expect(component.secretRefError).toBe(
      'Secret "crm-key" may be sent only to https://crm.example, not to https://other.example.'
    );
    component.onSubmit();
    expect(create).not.toHaveBeenCalled();

    component.form.controls.url.setValue('https://crm.example/other');
    expect(component.form.controls.authSecretRef.valid).toBe(true);
  });

  it('accepts any URL for a secret that allows any address, and none for one sent nowhere', async () => {
    const { component } = await secretForm({
      getAll: async () => [
        { ...crm, id: 'open-key', destinations: null, allowAnyDestination: true },
        { ...crm, id: 'closed-key', destinations: null },
      ],
    });
    useSecret(component, 'open-key', 'https://anywhere.example/hook');
    expect(component.form.controls.authSecretRef.valid).toBe(true);

    component.form.controls.authSecretRef.setValue('closed-key');
    expect(component.secretRefError).toBe(
      'Secret "closed-key" lists no origins and does not allow any address, so it is sent nowhere. Edit the secret first.'
    );
  });

  it('refuses a secret its field may not use', async () => {
    const { component, create } = await secretForm();
    useSecret(component, 'kms-token');

    expect(component.unlistedSecretRef).toEqual({
      id: 'kms-token',
      reason: 'may not be used by this field',
    });
    expect(component.secretRefError).toBe(
      'Secret "kms-token" may not be used by this field: its uses do not list it. Edit the secret first.'
    );
    component.onSubmit();
    expect(create).not.toHaveBeenCalled();
  });

  it('takes the ID as text without secrets:manage and checks its form', async () => {
    const { component, create, getAll } = await secretForm({ roles: ['issuance:manage'] });

    expect(getAll).not.toHaveBeenCalled();
    expect(component.selectsSecret).toBe(false);
    useSecret(component, 'Not An ID');
    expect(component.secretRefError).toBe(
      'Use lowercase letters, digits, _ and -, starting with a letter or digit'
    );
    component.form.controls.authSecretRef.setValue('');
    expect(component.secretRefError).toBe('Choose the secret');

    component.form.controls.authSecretRef.setValue('crm-key');
    component.onSubmit();
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0].auth.config.value).toEqual({ secretRef: 'crm-key' });
  });

  it('keeps the named secret of an entry when the secrets cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, update } = await secretForm({
      getAll: async () => Promise.reject({ statusCode: 500, message: 'down' }),
      endpoint: {
        id: 'hook-1',
        name: 'Hook',
        url: 'https://crm.example/hook',
        auth: { type: 'apiKey', config: { headerName: 'X-Key', value: { secretRef: 'crm-key' } } },
      },
    });

    expect(component.secretsError).toBe('Failed to load the secrets: down');
    expect(component.form.controls.authValueSource.value).toBe('secret');
    expect(component.form.controls.authSecretRef.value).toBe('crm-key');
    expect(component.loadedStoredValue).toBe(false);

    component.onSubmit();
    await vi.waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1].auth.config.value).toEqual({ secretRef: 'crm-key' });
  });

  it('needs a value when an entry that named a secret switches back to a value', async () => {
    const { component, update } = await secretForm({
      endpoint: {
        id: 'hook-1',
        name: 'Hook',
        url: 'https://crm.example/hook',
        auth: { type: 'apiKey', config: { headerName: 'X-Key', value: { secretRef: 'crm-key' } } },
      },
    });

    component.form.controls.authValueSource.setValue('value');
    expect(component.headerValueError).toBe('Enter the API key');
    component.onSubmit();
    expect(update).not.toHaveBeenCalled();

    component.form.controls.authHeaderValue.setValue('n3w-key');
    component.onSubmit();
    await vi.waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1].auth.config.value).toBe('n3w-key');
  });

  it('switches a stored value to a secret, and back to the kept value', async () => {
    const { component, update } = await secretForm({
      endpoint: {
        id: 'hook-1',
        name: 'Hook',
        url: 'https://crm.example/hook',
        auth: { type: 'apiKey', config: { headerName: 'X-Key', value: '<redacted>' } },
      },
    });
    expect(component.loadedStoredValue).toBe(true);
    expect(component.form.controls.authValueSource.value).toBe('value');

    component.form.controls.authValueSource.setValue('secret');
    expect(component.form.controls.authSecretRef.hasError('required')).toBe(true);
    component.form.controls.authValueSource.setValue('value');
    // The stored value is kept: `<redacted>` goes back unchanged.
    component.onSubmit();
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1].auth.config.value).toBe('<redacted>');
    await vi.waitFor(() => expect(component.saving).toBe(false));

    component.form.controls.authValueSource.setValue('secret');
    component.form.controls.authSecretRef.setValue('crm-key');
    component.onSubmit();
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1][1].auth.config.value).toEqual({ secretRef: 'crm-key' });
  });
  it('says that a secret not in the loaded list does not exist', async () => {
    const { component, create } = await secretForm();
    useSecret(component, 'gone-key');

    expect(component.unlistedSecretRef).toEqual({ id: 'gone-key', reason: 'not found' });
    expect(component.secretRefError).toBe('Secret "gone-key" does not exist in this tenant');
    component.onSubmit();
    expect(create).not.toHaveBeenCalled();
  });

  it('says the secrets are still loading instead of listing errors when saved meanwhile', async () => {
    const { component, create, snackBar } = await secretForm({
      getAll: () => new Promise(() => undefined),
      keepLoading: true,
    });
    useSecret(component, 'crm-key');

    component.onSubmit();

    expect(create).not.toHaveBeenCalled();
    expect(snackBar.open.mock.calls.at(-1)?.[0]).toBe(
      'The secrets are still loading. Save again once they are there.'
    );
  });

  it('loads the secrets again when the user returns from creating one', async () => {
    let secrets: unknown[] = [other];
    const { component, getAll } = await secretForm({ getAll: async () => secrets });
    expect(component.secretOptions).toEqual([]);

    // Focus without having opened the create page changes nothing.
    component.onWindowFocus();
    expect(getAll).toHaveBeenCalledTimes(1);

    component.creatingSecret = true;
    secrets = [other, crm];
    component.onWindowFocus();
    await vi.waitFor(() =>
      expect(component.secretOptions.map((secret) => secret.id)).toEqual(['crm-key'])
    );
    expect(getAll).toHaveBeenCalledTimes(2);
    expect(component.creatingSecret).toBe(false);
  });

  it('puts an issue of the API key under the secret field when a secret is chosen', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { component, update } = await secretForm({
      endpoint: {
        id: 'hook-1',
        name: 'Hook',
        url: 'https://crm.example/hook',
        auth: { type: 'apiKey', config: { headerName: 'X-Key', value: { secretRef: 'crm-key' } } },
      },
      updateError: {
        statusCode: 400,
        message: 'Validation failed',
        errors: [{ path: ['auth', 'config', 'value'], message: 'm' }],
      },
    });

    component.onSubmit();
    await vi.waitFor(() => expect(update).toHaveBeenCalled());
    await vi.waitFor(() => expect(component.saving).toBe(false));

    expect(component.form.controls.authSecretRef.getError('server')).toBe('m');
    expect(component.form.controls.authHeaderValue.getError('server')).toBeFalsy();
    expect(component.secretRefError).toBe('m');
  });
});

describe('WebhookEndpointCreateComponent API key fields rendered', () => {
  let fixture: ComponentFixture<WebhookEndpointCreateComponent>;

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  async function render(roles: string[], secrets: unknown[]) {
    grantRoles(roles);
    await TestBed.configureTestingModule({
      imports: [WebhookEndpointCreateComponent],
      providers: [
        provideRouter([]),
        { provide: WebhookEndpointService, useValue: { create: vi.fn() } },
        { provide: SecretService, useValue: { getAll: async () => secrets } },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
      ],
    })
      .overrideProvider(MatSnackBar, { useValue: { open: vi.fn() } })
      .compileComponents();
    fixture = TestBed.createComponent(WebhookEndpointCreateComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.secretsLoading).toBe(false));
    fixture.componentInstance.form.patchValue({ authType: 'apiKey', authValueSource: 'secret' });
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('offers a select of secrets, and says when none may be used by the field', async () => {
    const page = await render(['secrets:manage', 'issuance:manage'], [crm]);
    expect(page.querySelector('app-api-key-value-fields mat-select')).not.toBeNull();
    TestBed.resetTestingModule();

    const none = await render(['secrets:manage', 'issuance:manage'], [other]);
    const status = none.querySelector('app-api-key-value-fields [role="status"]');
    expect(status?.textContent).toContain('No secret may be used by this field yet.');
    expect(status?.querySelector('a')?.getAttribute('href')).toMatch(/^\/secrets\/create\?/);
  });

  it('takes the ID as text and says who defines secrets without secrets:manage', async () => {
    const page = await render(['issuance:manage'], []);

    expect(page.querySelector('app-api-key-value-fields mat-select')).toBeNull();
    expect(
      page.querySelector('app-api-key-value-fields input[placeholder="crm-api-key"]')
    ).not.toBeNull();
    expect(page.textContent).toContain('Someone with the secrets:manage role defines secrets.');
  });
  it('links to the create page in a new tab with the field and the way back', async () => {
    const page = await render(['secrets:manage', 'issuance:manage'], [crm]);
    const link = page.querySelector<HTMLAnchorElement>('app-api-key-value-fields a')!;

    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('aria-label')).toBe('Create a secret (opens in a new tab)');
    const href = new URL(link.getAttribute('href')!, 'http://x');
    expect(href.pathname).toBe('/secrets/create');
    expect(href.searchParams.get('from')).toBe('form');
    expect(href.searchParams.get('uses')).toBe('WebhookEndpoint:auth.config.value');
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    expect(fixture.componentInstance.creatingSecret).toBe(true);
  });
});
