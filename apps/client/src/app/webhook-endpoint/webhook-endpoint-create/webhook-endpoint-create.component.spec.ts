import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { EMPTY, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiKeyValueFieldsComponent } from '../../common/api-key-value-fields.component';
import { expectHeadingFocusOnlyAfterRetry } from '../../common/retry-focus.testing';
import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';
import { WebhookEndpointService } from '../webhook-endpoint.service';
import { webhookEndpointSchema } from '../../utils/schemas';
import { WebhookEndpointCreateComponent } from './webhook-endpoint-create.component';

describe('WebhookEndpointCreateComponent save', () => {
  it('shows rejected fields under the field and sends a double click once', async () => {
    const create = vi.fn().mockRejectedValue({
      statusCode: 400,
      message: 'Validation failed',
      errors: [
        { path: ['url'], message: 'Must be an https URL' },
        { path: ['auth', 'config', 'headerName'], message: 'Invalid header name' },
      ],
    });
    const snackBar = { open: vi.fn() };
    const component = TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          { create } as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => null } } } as never,
          snackBar as never,
          {} as never
        )
    );
    component.form.patchValue({
      id: 'example',
      name: 'Example',
      url: 'http://example.com',
      authType: 'apiKey',
      authHeaderName: 'X Key',
      authHeaderValue: 'secret',
    });

    component.onSubmit();
    component.onSubmit();
    await vi.waitFor(() => expect(component.saving).toBe(false));

    expect(create).toHaveBeenCalledOnce();
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to create webhook endpoint. Check the highlighted fields.'
    );
    expect(component.urlError).toBe('Must be an https URL');
    expect(component.fieldError('authHeaderName')).toBe('Invalid header name');

    // Until a rejected field is edited, Save points at it instead of sending the same again.
    component.onSubmit();
    expect(create).toHaveBeenCalledOnce();
    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Check the highlighted fields in Endpoint, Authentication.'
    );
  });

  it('shows rejected fields when an update is rejected', async () => {
    const update = vi.fn().mockRejectedValue({
      statusCode: 400,
      message: 'Validation failed',
      errors: [{ path: ['url'], message: 'Must be an https URL' }],
    });
    const component = TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          {
            update,
            getById: vi
              .fn()
              .mockResolvedValue({ id: 'example', name: 'Example', url: 'https://a' }),
          } as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => 'example' } } } as never,
          { open: vi.fn() } as never,
          {} as never
        )
    );
    component.ngOnInit();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    component.form.patchValue({ url: 'http://example.com' });

    component.onSubmit();
    await vi.waitFor(() => expect(update).toHaveBeenCalled());
    await vi.waitFor(() => expect(component.saving).toBe(false));

    expect(component.urlError).toBe('Must be an https URL');
  });

  it.each([
    [
      'an update',
      'example',
      'Failed to update webhook endpoint: the presentation side uses this webhook endpoint, so changing it also needs the presentation:manage role, which you do not have. tenant:admin includes it.',
    ],
    [
      'a create under an ID the other side names',
      null,
      'Failed to create webhook endpoint: the presentation side uses a webhook endpoint with this ID, so creating it also needs the presentation:manage role, which you do not have. tenant:admin includes it. Or choose another ID.',
    ],
  ])(
    'names the side and the role when %s is refused because the other side uses the endpoint',
    async (_, routeId, message) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const refused = vi.fn().mockRejectedValue({
        statusCode: 403,
        errorCode: 'USED_BY_OTHER_SIDE',
        code: 'USED_BY_OTHER_SIDE',
        message: 'Webhook endpoint "example" is used by the presentation side, so …',
        sides: ['presentation'],
        requiredRoles: ['presentation:manage'],
      });
      const snackBar = { open: vi.fn() };
      const navigate = vi.fn();
      const component = TestBed.runInInjectionContext(
        () =>
          new WebhookEndpointCreateComponent(
            {
              create: refused,
              update: refused,
              getById: vi
                .fn()
                .mockResolvedValue({ id: 'example', name: 'Example', url: 'https://a' }),
            } as never,
            { navigate } as never,
            { snapshot: { paramMap: { get: () => routeId } } } as never,
            snackBar as never,
            {} as never
          )
      );
      component.ngOnInit();
      await vi.waitFor(() => expect(component.loading).toBe(false));
      component.form.patchValue({ id: 'example', name: 'Example', url: 'https://a' });

      component.onSubmit();
      await vi.waitFor(() => expect(component.saving).toBe(false));

      expect(refused).toHaveBeenCalledOnce();
      expect(snackBar.open.mock.lastCall?.[0]).toBe(message);
      expect(navigate).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    }
  );

  it('lets Save go again when a rejected header field is hidden by choosing no auth', () => {
    const component = TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          {} as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => null } } } as never,
          { open: vi.fn() } as never,
          {} as never
        )
    );
    component.form.patchValue({
      id: 'example',
      name: 'Example',
      url: 'https://a',
      authType: 'apiKey',
    });
    component.form.get('authHeaderName')?.setErrors({ server: 'Invalid header name' });
    expect(component.form.invalid).toBe(true);

    component.form.patchValue({ authType: 'none' });

    expect(component.form.valid).toBe(true);
  });

  it('does not save while the webhook endpoint to edit loads, nor after its load failed', async () => {
    const update = vi.fn();
    const component = TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          {
            update,
            getById: vi.fn().mockRejectedValue({ statusCode: 404, message: 'Not found' }),
          } as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => 'example' } } } as never,
          { open: vi.fn() } as never,
          {} as never
        )
    );

    component.ngOnInit();
    // A filled, valid form must still not be sent over the stored one.
    component.form.patchValue({ id: 'example', name: 'Example', url: 'https://a' });
    expect(component.form.valid).toBe(true);
    component.onSubmit();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    component.onSubmit();

    expect(component.loadError).toBe('Failed to load webhook endpoint: Not found');
    expect(update).not.toHaveBeenCalled();
  });

  describe('rendered', () => {
    afterEach(() => TestBed.resetTestingModule());

    it('says which fields keep it from saving, focuses the first one and sends nothing', async () => {
      const create = vi.fn();
      const snackBar = { open: vi.fn() };
      await TestBed.configureTestingModule({
        imports: [WebhookEndpointCreateComponent],
        providers: [
          provideRouter([]),
          { provide: WebhookEndpointService, useValue: { create } },
          { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
        ],
      })
        // The component imports MatSnackBarModule, whose provider wins over a root provider.
        .overrideProvider(MatSnackBar, { useValue: snackBar })
        .compileComponents();
      const fixture = TestBed.createComponent(WebhookEndpointCreateComponent);
      fixture.detectChanges();
      const page = fixture.nativeElement as HTMLElement;
      fixture.componentInstance.form.patchValue({ id: 'example' });
      fixture.detectChanges();
      const save = [...page.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Create'
      )!;
      expect(save.disabled).toBe(false);
      expect(save.getAttribute('aria-disabled')).toBeNull();

      save.focus();
      save.click();

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(document.activeElement?.getAttribute('formcontrolname')).toBe('name');
      });
      expect(
        [...page.querySelectorAll('mat-error')].map((error) => error.textContent?.trim())
      ).toEqual(['Name is required', 'URL is required']);
      expect(snackBar.open).toHaveBeenLastCalledWith(
        'Check the highlighted fields in Endpoint.',
        'Close',
        expect.anything()
      );
      expect(create).not.toHaveBeenCalled();
    });
  });
});

describe('WebhookEndpointCreateComponent JSON View', () => {
  it('opens JSON View only with the loaded webhook endpoint and says why it waits', async () => {
    const open = vi.fn(() => ({ afterClosed: () => EMPTY }));
    const getById = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' })
      .mockResolvedValue({ id: 'example', name: 'Example', url: 'https://a' });
    const component = TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          { getById } as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => 'example' } } } as never,
          { open: vi.fn() } as never,
          { open } as never
        )
    );

    component.ngOnInit();
    expect(component.jsonViewUnavailableReason).toBe('Wait until the webhook endpoint has loaded');
    // The button stays clickable while it cannot be used, so the handler checks again.
    component.viewAsJson();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    expect(component.jsonViewUnavailableReason).toBe(
      'Retry loading the webhook endpoint before opening JSON View'
    );
    component.viewAsJson();
    expect(open).not.toHaveBeenCalled();

    component.retryLoad();
    await vi.waitFor(() => expect(component.loading).toBe(false));
    expect(component.jsonViewUnavailableReason).toBe('');
    component.viewAsJson();
    expect(open).toHaveBeenCalledOnce();
  });

  it('marks the form as changed after JSON View applied its JSON', () => {
    const json = { id: 'example', name: 'From JSON', url: 'https://b', auth: { type: 'none' } };
    const component = TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          {} as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => null } } } as never,
          { open: vi.fn() } as never,
          { open: () => ({ afterClosed: () => of(json) }) } as never
        )
    );
    component.ngOnInit();
    expect(component.form.dirty).toBe(false);

    component.viewAsJson();

    expect(component.form.controls.name.value).toBe('From JSON');
    expect(component.form.dirty).toBe(true);
  });

  it('checks the JSON against the webhook endpoint schema and takes its events', () => {
    const json = {
      id: 'example',
      name: 'From JSON',
      url: 'https://b',
      auth: { type: 'none' },
      events: ['session.fetched'],
    };
    const open = vi.fn(() => ({ afterClosed: () => of(json) }));
    const component = TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          {} as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => null } } } as never,
          { open: vi.fn() } as never,
          { open } as never
        )
    );
    component.ngOnInit();

    component.viewAsJson();

    const data = (open.mock.calls[0] as unknown[])[1] as {
      data: { schema: unknown; jsonData: Record<string, unknown> };
    };
    expect(data.data.schema).toBe(webhookEndpointSchema);
    // The default events are written as null, which the schema allows.
    expect(data.data.jsonData['events']).toBeNull();
    expect(component.form.controls.events.value).toEqual(['session.fetched']);
  });

  it('opens JSON View right away when creating a webhook endpoint, but not while it saves', async () => {
    const open = vi.fn(() => ({ afterClosed: () => EMPTY }));
    let rejectSave!: (error: unknown) => void;
    const create = vi.fn(() => new Promise((_, reject) => (rejectSave = reject)));
    const component = TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          { create } as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => null } } } as never,
          { open: vi.fn() } as never,
          { open } as never
        )
    );

    component.ngOnInit();
    expect(component.loading).toBe(false);
    expect(component.jsonViewUnavailableReason).toBe('');
    component.viewAsJson();
    expect(open).toHaveBeenCalledOnce();

    // A successful save leaves the screen, so the dialog would stay open over the next one.
    component.form.patchValue({ id: 'example', name: 'Example', url: 'https://a' });
    component.onSubmit();
    expect(component.jsonViewUnavailableReason).toBe(
      'Wait until the webhook endpoint has been saved'
    );
    component.viewAsJson();
    expect(open).toHaveBeenCalledOnce();
    rejectSave({ statusCode: 500, message: 'Unavailable' });
    await vi.waitFor(() => expect(component.saving).toBe(false));
    expect(component.jsonViewUnavailableReason).toBe('');
  });

  it('moves focus to the heading only after a retry loads the webhook endpoint', async () => {
    const getById = vi
      .fn()
      .mockResolvedValueOnce({ id: 'example', name: 'Example', url: 'https://a' })
      .mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' })
      .mockResolvedValue({ id: 'example', name: 'Example', url: 'https://a' });
    await TestBed.configureTestingModule({
      imports: [WebhookEndpointCreateComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => 'example' } } } },
        { provide: WebhookEndpointService, useValue: { getById } },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(WebhookEndpointCreateComponent);
    const component = fixture.componentInstance;

    await expectHeadingFocusOnlyAfterRetry(
      fixture,
      () => component.retryLoad(),
      () => !component.loading,
      'h1'
    );
  });
});

describe('WebhookEndpointCreateComponent back link', () => {
  afterEach(() => TestBed.resetTestingModule());

  function render(id: string | null, getById = vi.fn()) {
    TestBed.configureTestingModule({
      imports: [WebhookEndpointCreateComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => id } } } },
        { provide: WebhookEndpointService, useValue: { getById } },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
      ],
    });
    const fixture = TestBed.createComponent(WebhookEndpointCreateComponent);
    fixture.detectChanges();
    const label = () => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement)
        .querySelector('a.back-link')
        ?.getAttribute('aria-label');
    };
    return { fixture, label };
  }

  it('leads back to the list when creating', () => {
    expect(render(null).label()).toBe('Back to Webhook Endpoints');
  });

  it('names the endpoint being edited once it has loaded, as its page does', async () => {
    let resolve!: (value: unknown) => void;
    const { label } = render(
      'order-events',
      vi.fn(() => new Promise((r) => (resolve = r)))
    );
    expect(label()).toBe('Back to Webhook endpoint');

    resolve({ id: 'order-events', name: 'Order events', url: 'https://a' });
    await vi.waitFor(() => expect(label()).toBe('Back to Order events'));
  });

  it('names the endpoint by its ID when it has no name', async () => {
    const { label } = render(
      'order-events',
      vi.fn(async () => ({ id: 'order-events', name: '', url: 'https://a' }))
    );
    await vi.waitFor(() => expect(label()).toBe('Back to order-events'));
  });
});

describe('WebhookEndpointCreateComponent events', () => {
  function component(service: Record<string, unknown>, id: string | null = null) {
    return TestBed.runInInjectionContext(
      () =>
        new WebhookEndpointCreateComponent(
          service as never,
          { navigate: vi.fn() } as never,
          { snapshot: { paramMap: { get: () => id } } } as never,
          { open: vi.fn() } as never,
          {} as never
        )
    );
  }
  const fields = { id: 'orders', name: 'Orders', url: 'https://orders.example/hook' };

  it('creates an endpoint without a selection with the default events', async () => {
    const create = vi.fn().mockResolvedValue({});
    const form = component({ create });
    form.form.patchValue(fields);

    form.onSubmit();
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());

    expect(create.mock.lastCall?.[0]).toMatchObject({ ...fields, events: null });
  });

  it('sends the selected events and warns when the presentation result is left out', async () => {
    const create = vi.fn().mockResolvedValue({});
    const form = component({ create });
    form.form.patchValue({ ...fields, events: ['session.fetched'] });

    expect(form.withoutPresentationResult).toBe(true);
    expect(form.leftOutDefaults).toBe(
      'Presentation result, Issuance notification, Session cancelled, Credentials revoked'
    );
    // The closed select names the events by their labels only.
    expect(form.selectedEventLabels).toBe('Session fetched by the wallet');
    form.form.controls.events.setValue(['presentation.result', 'session.fetched']);
    expect(form.withoutPresentationResult).toBe(false);
    expect(form.leftOutDefaults).toBe(
      'Issuance notification, Session cancelled, Credentials revoked'
    );

    form.onSubmit();
    await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.lastCall?.[0].events).toEqual(['presentation.result', 'session.fetched']);
  });

  it('shows the stored events and goes back to the default when they are cleared', async () => {
    const update = vi.fn().mockResolvedValue({});
    const form = component(
      {
        update,
        getById: vi.fn().mockResolvedValue({ ...fields, events: ['session.expired'] }),
      },
      'orders'
    );
    form.ngOnInit();
    await vi.waitFor(() => expect(form.loading).toBe(false));
    expect(form.form.controls.events.value).toEqual(['session.expired']);

    form.form.controls.events.setValue([]);
    form.onSubmit();
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(update.mock.lastCall).toEqual(['orders', expect.objectContaining({ events: null })]);
  });
});

describe('WebhookEndpointCreateComponent API key value marker', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('marks the value as required while "Enter a value" is chosen, not for "Use a secret"', async () => {
    TestBed.configureTestingModule({
      imports: [WebhookEndpointCreateComponent],
      providers: [
        provideRouter([]),
        { provide: WebhookEndpointService, useValue: {} },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
      ],
    });
    const fixture = TestBed.createComponent(WebhookEndpointCreateComponent);
    const { form } = fixture.componentInstance;
    form.controls.authType.setValue('apiKey');
    fixture.detectChanges();
    const fields = () =>
      fixture.debugElement.query(By.directive(ApiKeyValueFieldsComponent))
        .componentInstance as ApiKeyValueFieldsComponent;
    const valueLabel = () =>
      (fixture.nativeElement as HTMLElement)
        .querySelector('input[type="password"]')
        ?.closest('mat-form-field')
        ?.querySelector('mat-label');

    expect(fields().valueRequired).toBe(true);
    expect(valueLabel()?.querySelector('.required-marker')?.textContent).toContain('(required)');

    form.controls.authValueSource.setValue('secret');
    fixture.detectChanges();
    expect(fields().valueRequired).toBe(false);
    expect(valueLabel()).toBeUndefined();
  });
});
