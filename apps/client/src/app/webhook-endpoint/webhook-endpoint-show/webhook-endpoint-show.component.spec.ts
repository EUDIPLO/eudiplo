import { ApplicationRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigDocumentService } from '../../config-portability/config-document.service';
import { ConfigOwnershipService } from '../../config-portability/config-ownership.service';

import { renderDownloadButton } from '../../config-portability/config-document.testing';
import { WebhookEndpointService } from '../webhook-endpoint.service';
import { WebhookEndpointShowComponent } from './webhook-endpoint-show.component';
import { WebhookSigningSecretDialogComponent } from '../webhook-signing-secret-dialog/webhook-signing-secret-dialog.component';
import { grantEveryRole, grantRoles } from '../../common/role-lock.testing';

// The tests are about what the actions do; role locks have their own tests.
beforeEach(() => grantEveryRole());

describe('WebhookEndpointShowComponent', () => {
  const endpoint = {
    id: 'hook',
    name: 'Order events',
    description: 'Shop backend',
    url: 'https://hooks.example.com/orders',
    auth: { type: 'apiKey', config: { headerName: 'X-Key' } },
  };

  const active = {
    signed: false,
    pausedAt: null,
    pauseReason: null,
    events: { pending: 0, delivered: 4, failed: 0 },
  };

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function render(service: Record<string, unknown>) {
    const snackBar = { open: vi.fn() };
    const navigate = vi.fn();
    TestBed.configureTestingModule({
      imports: [WebhookEndpointShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: 'hook' }) } },
        },
        {
          provide: WebhookEndpointService,
          useValue: { getDelivery: async () => active, ...service },
        },
        { provide: MatSnackBar, useValue: snackBar },
        { provide: ConfigOwnershipService, useValue: { get: async () => undefined } },
        {
          provide: ConfigDocumentService,
          useValue: {
            canDownload: () => true,
            isDownloading: () => false,
            downloadWithFeedback: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    });
    TestBed.inject(Router).navigate = navigate;
    const fixture = TestBed.createComponent(WebhookEndpointShowComponent);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement, snackBar, navigate };
  }

  async function loaded(fixture: ComponentFixture<WebhookEndpointShowComponent>) {
    await vi.waitFor(() => {
      expect(fixture.componentInstance.endpoint).toBeDefined();
      const { delivery, deliveryError } = fixture.componentInstance;
      expect(delivery ?? deliveryError).toBeTruthy();
    });
    fixture.detectChanges();
  }

  it('shows the back link while loading, then the endpoint with its details', async () => {
    let resolve!: (value: unknown) => void;
    const { fixture, element } = render({
      getById: () => new Promise((r) => (resolve = r)) as never,
    });

    const back = element.querySelector('a.back-link');
    expect(back?.getAttribute('aria-label')).toBe('Back to Webhook Endpoints');
    expect(element.querySelector('[aria-label="Loading webhook endpoint"]')).not.toBeNull();

    resolve(endpoint);
    await loaded(fixture);

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Order events');
    expect(element.querySelector('.hero-meta')?.textContent).toContain('API key');
    expect(element.querySelector('.hero-meta')?.textContent).toContain('ID: hook');
    expect(element.querySelector('.hero-description')?.textContent?.trim()).toBe('Shop backend');
    const details = [...element.querySelectorAll('.detail')].map((detail) => [
      detail.querySelector('dt')?.textContent?.trim(),
      // The URL's copy button is not part of the value.
      (detail.querySelector('dd code') ?? detail.querySelector('dd'))?.textContent?.trim(),
    ]);
    expect(details).toEqual([
      ['URL', 'https://hooks.example.com/orders'],
      ['Recorded for', 'None: either manage role can change it unless a side uses it'],
      ['Type', 'API key'],
      ['Header name', 'X-Key'],
      ['Header value', 'Stored encrypted and never shown'],
      ['Signed', 'No, deliveries carry no signature'],
      ['State', 'Delivering'],
      ['Events', '0 pending · 4 delivered · 0 failed'],
    ]);
    expect(element.querySelector('[aria-label="Copy URL"]')).not.toBeNull();
  });

  it('names the secret of the API key, linked to it only for callers who manage secrets', async () => {
    const named = {
      ...endpoint,
      auth: { type: 'apiKey', config: { headerName: 'X-Key', value: { secretRef: 'crm-key' } } },
    };
    const manager = render({ getById: async () => named });
    await loaded(manager.fixture);
    const value = () =>
      [...manager.element.querySelectorAll('.detail')].find(
        (detail) => detail.querySelector('dt')?.textContent?.trim() === 'Header value'
      )!;
    expect(value().querySelector('dd')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Secret: crm-key'
    );
    expect(value().querySelector('a')?.getAttribute('href')).toBe('/secrets/crm-key');
    TestBed.resetTestingModule();
    vi.restoreAllMocks();

    grantRoles(['issuance:manage']);
    const editor = render({ getById: async () => named });
    await loaded(editor.fixture);
    const dd = [...editor.element.querySelectorAll('.detail')].find(
      (detail) => detail.querySelector('dt')?.textContent?.trim() === 'Header value'
    )!;
    expect(dd.textContent).toContain('crm-key');
    expect(dd.querySelector('a')).toBeNull();
  });

  it('says why the endpoint could not be loaded, and focuses the heading after Retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const getById = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 404, message: 'Not found' })
      .mockResolvedValue(endpoint);
    const { fixture, element } = render({ getById });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="alert"]')?.textContent).toContain(
        'Failed to load webhook endpoint: Not found'
      );
    });
    expect(element.querySelector('a.back-link')).not.toBeNull();

    const retry = [...element.querySelectorAll<HTMLButtonElement>('app-load-error button')].find(
      (button) => button.textContent?.includes('Retry')
    )!;
    retry.focus();
    retry.click();
    await loaded(fixture);

    await vi.waitFor(() => {
      TestBed.inject(ApplicationRef).tick();
      expect(document.activeElement).toBe(element.querySelector('h1'));
    });
    expect(fixture.componentInstance.loadError).toBe('');
  });

  it('deletes the endpoint once after confirming and returns to the list', async () => {
    let finish!: () => void;
    const remove = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { fixture, element, snackBar, navigate } = render({
      getById: async () => endpoint as never,
      delete: remove,
    });
    await loaded(fixture);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const button = [...element.querySelectorAll<HTMLButtonElement>('.hero-actions button')].find(
      (b) => b.textContent?.includes('Delete')
    )!;

    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.click();
    finish();
    await vi.waitFor(() => expect(navigate).toHaveBeenCalled());

    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('hook');
    expect(snackBar.open).toHaveBeenCalledWith(
      'Webhook endpoint deleted successfully',
      'Close',
      expect.anything()
    );
  });

  it('says when EUDIPLO sends no API key', async () => {
    const { fixture, element } = render({
      getById: async () => ({ ...endpoint, auth: { type: 'none' } }) as never,
    });
    await loaded(fixture);

    expect(element.querySelector('.hero-meta .badge')?.textContent?.trim()).toBe(
      'No authentication'
    );
    expect([...element.querySelectorAll('.detail dt')].map((dt) => dt.textContent?.trim())).toEqual(
      ['URL', 'Recorded for', 'Type', 'Signed', 'State', 'Events']
    );
  });

  const recordedFor = (element: HTMLElement) =>
    element.querySelector('[data-testid="endpoint-sides"]');
  const lockedActions = (element: HTMLElement) =>
    [...element.querySelectorAll('[aria-disabled="true"]')].map(
      (action) => action.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    );

  it.each([
    [['issuance'], 'Issuance: changing or deleting it needs at least issuance:manage'],
    [
      ['presentation'],
      'Presentations: changing or deleting it needs at least presentation:manage, and so does naming it in a credential offer',
    ],
    [
      ['issuance', 'presentation'],
      'Issuance and presentations: changing or deleting it needs issuance:manage and presentation:manage',
    ],
  ])('says which sides the endpoint is recorded for: %j', async (sides, label) => {
    const { fixture, element } = render({
      getById: async () => ({ ...endpoint, sides }) as never,
    });
    await loaded(fixture);

    expect(recordedFor(element)?.textContent?.trim()).toBe(label);
    expect(recordedFor(element)?.classList.contains('muted')).toBe(false);
    expect(lockedActions(element)).toEqual([]);
  });

  it('locks the actions that change an endpoint recorded for a side the caller does not manage', async () => {
    grantRoles(['issuance:manage']);
    const { fixture, element } = render({
      getById: async () => ({ ...endpoint, sides: ['presentation'] }) as never,
    });
    await loaded(fixture);

    const locked = lockedActions(element);
    expect(locked.some((text) => text.includes('Edit'))).toBe(true);
    expect(locked.some((text) => text.includes('Delete'))).toBe(true);
    expect(locked.some((text) => text.includes('signing secret'))).toBe(true);
    // The lock names the role of the recorded side, not either manage role.
    expect(fixture.componentInstance.writeRoles).toEqual(['presentation:manage']);
  });

  it('leaves the actions to a caller of the side the endpoint is recorded for', async () => {
    grantRoles(['presentation:manage']);
    const { fixture, element } = render({
      getById: async () => ({ ...endpoint, sides: ['presentation'] }) as never,
    });
    await loaded(fixture);

    expect(lockedActions(element)).toEqual([]);
  });

  it('tells a caller that manages one side that its change or signing secret records that side', async () => {
    grantRoles(['presentation:manage']);
    const rotateSigningSecret = vi.fn().mockResolvedValue('whsec_new');
    const { fixture, element } = render({
      getById: async () => ({ ...endpoint, sides: [] }) as never,
      rotateSigningSecret,
    });
    await loaded(fixture);

    expect(recordedFor(element)?.textContent?.trim()).toBe(
      'None: either manage role can change it unless a side uses it. If you change it or generate a signing secret, it is recorded for presentations; changing or deleting it then needs at least presentation:manage.'
    );
    expect(recordedFor(element)?.classList.contains('muted')).toBe(true);

    const confirmed = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fixture.componentInstance.rotateSigningSecret();

    expect(confirmed.mock.calls[0][0]).toContain(
      'This also records the endpoint for presentations: from then on changing or deleting it needs at least presentation:manage. Only deleting the endpoint removes that.'
    );
    // The page shows the side that the new secret recorded.
    await vi.waitFor(() =>
      expect(fixture.componentInstance.endpoint?.sides).toEqual(['presentation'])
    );
    fixture.detectChanges();
    expect(recordedFor(element)?.textContent?.trim()).toMatch(/^Presentations: /);
    TestBed.inject(MatDialog).closeAll();
  });

  it('records no side for a caller that manages both sides, and says nothing about it', async () => {
    const rotateSigningSecret = vi.fn().mockResolvedValue('whsec_new');
    const { fixture, element } = render({
      getById: async () => ({ ...endpoint, sides: [] }) as never,
      rotateSigningSecret,
    });
    await loaded(fixture);

    expect(recordedFor(element)?.textContent?.trim()).toBe(
      'None: either manage role can change it unless a side uses it'
    );
    const confirmed = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fixture.componentInstance.rotateSigningSecret();
    expect(confirmed.mock.calls[0][0]).not.toContain('records the endpoint');
  });

  it('lists the default events of an endpoint without events', async () => {
    const { fixture, element } = render({ getById: async () => endpoint as never });
    await loaded(fixture);

    expect([...element.querySelectorAll('.event-list li code')].map((c) => c.textContent)).toEqual([
      'presentation.result',
      'credential.notification',
      'session.cancelled',
      'credentials.revoked',
    ]);
    expect(element.textContent).toContain('The default events');
    expect(element.querySelector('.events-warning')).toBeNull();
  });

  it('lists the events chosen for the endpoint', async () => {
    const { fixture, element } = render({
      getById: async () =>
        ({ ...endpoint, events: ['session.fetched', 'session.expired'] }) as never,
    });
    await loaded(fixture);

    expect(
      [...element.querySelectorAll('.event-list li')].map((li) => li.textContent?.trim())
    ).toEqual(['Session fetched by the wallet session.fetched', 'Session expired session.expired']);
    expect(element.textContent).toContain('Chosen for this endpoint');
    // Without the presentation result, the page says what the endpoint misses.
    const warning = element.querySelector('.events-warning')?.textContent;
    expect(warning).toContain(
      'Not sent to this endpoint: Presentation result, Issuance notification, Session cancelled, Credentials revoked.'
    );
    expect(warning).toContain('cannot override the redirect');
  });

  it('copies the URL', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { fixture, element, snackBar } = render({ getById: async () => endpoint as never });
    await loaded(fixture);

    element.querySelector<HTMLButtonElement>('[aria-label="Copy URL"]')!.click();

    await vi.waitFor(() =>
      expect(snackBar.open).toHaveBeenCalledWith(
        'URL copied to clipboard',
        'Close',
        expect.anything()
      )
    );
    expect(writeText).toHaveBeenCalledWith('https://hooks.example.com/orders');
  });

  it('says why a delete failed and lets Delete try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const remove = vi.fn().mockRejectedValue({ statusCode: 409, message: 'In use' });
    const { fixture, element, snackBar, navigate } = render({
      getById: async () => endpoint as never,
      delete: remove,
    });
    await loaded(fixture);

    fixture.componentInstance.deleteEndpoint();
    await vi.waitFor(() => expect(fixture.componentInstance.deleting).toBe(false));
    fixture.detectChanges();

    expect(snackBar.open).toHaveBeenCalledWith(
      'Failed to delete webhook endpoint: In use',
      'Close',
      expect.anything()
    );
    expect(navigate).not.toHaveBeenCalled();
    const button = [...element.querySelectorAll<HTMLButtonElement>('.hero-actions button')].find(
      (b) => b.textContent?.includes('Delete')
    )!;
    expect(button.getAttribute('aria-disabled')).not.toBe('true');
    button.click();
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('names the configurations the backend lists when it refuses the delete', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const message =
      'Webhook endpoint "orders" is still used by 1 presentation config ("door-check").' +
      ' Remove these references before deleting the webhook endpoint.';
    const { fixture, snackBar, navigate } = render({
      getById: async () => endpoint as never,
      delete: vi.fn().mockRejectedValue({
        statusCode: 409,
        errorCode: 'WEBHOOK_ENDPOINT_IN_USE',
        message,
        references: [{ kind: 'PresentationConfig', id: 'door-check' }],
      }),
    });
    await loaded(fixture);

    fixture.componentInstance.deleteEndpoint();
    await vi.waitFor(() => expect(fixture.componentInstance.deleting).toBe(false));

    expect(snackBar.open).toHaveBeenCalledWith(
      `Failed to delete webhook endpoint: ${message}`,
      'Close',
      expect.anything()
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it('shows a paused endpoint with its counts and resumes it', async () => {
    const paused = {
      signed: true,
      pausedAt: '2026-11-30T10:00:00.000Z',
      pauseReason: 'HTTP 503 for 24h',
      events: { pending: 2, delivered: 7, failed: 1 },
    };
    const getDelivery = vi
      .fn()
      .mockResolvedValueOnce(paused)
      .mockResolvedValue({
        ...paused,
        pausedAt: null,
        pauseReason: null,
        events: { pending: 3, delivered: 7, failed: 0 },
      });
    const resume = vi.fn().mockResolvedValue({ resumed: true, pending: 3 });
    const { fixture, element, snackBar } = render({
      getById: async () => endpoint as never,
      getDelivery,
      resume,
    });
    await loaded(fixture);

    const banner = element.querySelector('.paused-banner')!;
    expect(banner.querySelector('h2')?.textContent).toBe('Deliveries paused');
    expect(banner.textContent).toContain('because HTTP 503 for 24h');
    expect(banner.textContent).toContain('2 pending · 7 delivered · 1 failed');
    expect(element.querySelector('.content-grid .badge')?.textContent?.trim()).toBe('Paused');

    const button = [...banner.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Resume deliveries')
    )!;
    button.focus();
    button.click();
    await vi.waitFor(() => expect(fixture.componentInstance.resuming).toBe(false));
    fixture.detectChanges();

    expect(resume).toHaveBeenCalledWith('hook');
    expect(snackBar.open).toHaveBeenCalledWith(
      'Deliveries resumed. 3 events are pending again.',
      'Close',
      expect.anything()
    );
    expect(element.querySelector('.paused-banner')).toBeNull();
    // The focused Resume button is gone: the Delivery heading takes the focus.
    await vi.waitFor(() => {
      TestBed.inject(ApplicationRef).tick();
      expect(document.activeElement?.textContent).toBe('Delivery');
    });
  });

  it('retries the failed events of an endpoint that is not paused', async () => {
    const resume = vi.fn().mockResolvedValue({ resumed: false, pending: 1 });
    const { fixture, element, snackBar } = render({
      getById: async () => endpoint as never,
      getDelivery: vi
        .fn()
        .mockResolvedValueOnce({ ...active, events: { pending: 0, delivered: 3, failed: 1 } })
        .mockResolvedValue({ ...active, events: { pending: 1, delivered: 3, failed: 0 } }),
      resume,
    });
    await loaded(fixture);

    expect(element.querySelector('.paused-banner')).toBeNull();
    [...element.querySelectorAll<HTMLButtonElement>('mat-card-actions button')]
      .find((b) => b.textContent?.includes('Retry failed events'))!
      .click();
    await vi.waitFor(() => expect(resume).toHaveBeenCalledWith('hook'));
    await vi.waitFor(() =>
      expect(snackBar.open).toHaveBeenCalledWith(
        '1 event is pending again.',
        'Close',
        expect.anything()
      )
    );
  });

  it('confirms a resume also when the delivery state cannot be loaded again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fixture, snackBar } = render({
      getById: async () => endpoint as never,
      getDelivery: vi.fn().mockResolvedValueOnce(active).mockRejectedValue(new Error('down')),
      resume: vi.fn().mockResolvedValue({ resumed: true, pending: 2 }),
    });
    await loaded(fixture);

    fixture.componentInstance.resume();
    await vi.waitFor(() => expect(fixture.componentInstance.resuming).toBe(false));

    expect(snackBar.open).toHaveBeenCalledWith(
      'Deliveries resumed. 2 events are pending again.',
      'Close',
      expect.anything()
    );
    expect(fixture.componentInstance.deliveryError).toBeTruthy();
  });

  it.each([
    [2, '2 events stay failed.'],
    [1, '1 event stays failed.'],
  ])('says that a resume left out %i failed events', async (failed, left) => {
    const { fixture, snackBar } = render({
      getById: async () => endpoint as never,
      getDelivery: async () => ({ ...active, events: { pending: 0, delivered: 3, failed } }),
      resume: vi.fn().mockResolvedValue({ resumed: false, pending: 0 }),
    });
    await loaded(fixture);

    fixture.componentInstance.resume();
    await vi.waitFor(() => expect(fixture.componentInstance.resuming).toBe(false));

    expect(snackBar.open).toHaveBeenCalledWith(
      `0 events are pending again. ${left} An account limited to some configurations resends only their events.`,
      'Close',
      expect.anything()
    );
  });

  it.each([
    ['resume', 'resume', 'Failed to resume deliveries'],
    ['rotateSigningSecret', 'rotateSigningSecret', 'Failed to generate a signing secret'],
    ['deleteEndpoint', 'delete', 'Failed to delete webhook endpoint'],
  ] as const)(
    'names the missing role when %s is refused for the other side',
    async (action, call, failed) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const message =
        'Webhook endpoint "hook" is used for presentations, so this also needs the role presentation:manage.';
      const { fixture, snackBar, navigate } = render({
        getById: async () => endpoint as never,
        [call]: vi.fn().mockRejectedValue({ statusCode: 403, message }),
      });
      await loaded(fixture);

      fixture.componentInstance[action]();

      await vi.waitFor(() =>
        expect(snackBar.open).toHaveBeenCalledWith(
          `${failed}: ${message}`,
          'Close',
          expect.anything()
        )
      );
      expect(navigate).not.toHaveBeenCalled();
      expect(fixture.componentInstance.endpoint).toBeDefined();
    }
  );

  it('says when the delivery state could not be loaded and keeps the endpoint on the page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const getDelivery = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 500, message: 'Boom' })
      .mockResolvedValue(active);
    const { fixture, element } = render({ getById: async () => endpoint as never, getDelivery });
    await loaded(fixture);

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Order events');
    expect(element.querySelector('.delivery-error')?.textContent).toContain(
      'Failed to load the delivery state: Boom'
    );
    expect(element.textContent).toContain('Unknown: the delivery state could not be loaded');

    const retry = [...element.querySelectorAll<HTMLButtonElement>('mat-card-actions button')].find(
      (b) => b.textContent?.includes('Retry')
    )!;
    retry.focus();
    retry.click();
    await vi.waitFor(() => expect(fixture.componentInstance.delivery).toEqual(active));
    fixture.detectChanges();
    // The focused Retry button is gone: the Delivery heading takes the focus.
    await vi.waitFor(() => {
      TestBed.inject(ApplicationRef).tick();
      expect(document.activeElement?.textContent).toBe('Delivery');
    });
  });

  it('generates a signing secret after confirming and shows it once', async () => {
    const rotateSigningSecret = vi.fn().mockResolvedValue('whsec_bmV3');
    const { fixture, element } = render({
      getById: async () => endpoint as never,
      rotateSigningSecret,
    });
    await loaded(fixture);
    const open = vi.spyOn(TestBed.inject(MatDialog), 'open').mockReturnValue({} as never);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const button = [...element.querySelectorAll<HTMLButtonElement>('mat-card-actions button')].find(
      (b) => b.textContent?.includes('Generate signing secret')
    )!;

    // Dismissing the question keeps the endpoint as it is.
    button.click();
    expect(rotateSigningSecret).not.toHaveBeenCalled();

    button.click();
    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    expect(confirm.mock.calls[1][0]).toContain('Generate a signing secret for "Order events"?');
    expect(open).toHaveBeenCalledWith(WebhookSigningSecretDialogComponent, {
      data: { endpoint: 'Order events', signingSecret: 'whsec_bmV3' },
      disableClose: true,
    });
    fixture.detectChanges();
    expect(element.textContent).toContain('Yes, with a webhook-signature header');
    expect(button.textContent).toContain('Rotate signing secret');
  });

  it('warns that the old signing secret stops working at once', async () => {
    const rotateSigningSecret = vi.fn();
    const { fixture } = render({
      getById: async () => endpoint as never,
      getDelivery: async () => ({ ...active, signed: true }),
      rotateSigningSecret,
    });
    await loaded(fixture);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);

    fixture.componentInstance.rotateSigningSecret();

    expect(confirm.mock.calls[0][0]).toContain('The current secret stops working at once');
    expect(rotateSigningSecret).not.toHaveBeenCalled();
  });

  it('keeps the signing secret action locked while the delivery state is unknown', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const rotateSigningSecret = vi.fn();
    const { fixture, element } = render({
      getById: async () => endpoint as never,
      getDelivery: vi.fn().mockRejectedValue({ statusCode: 500, message: 'Boom' }),
      rotateSigningSecret,
    });
    await loaded(fixture);
    const confirm = vi.spyOn(window, 'confirm');
    const button = [...element.querySelectorAll<HTMLButtonElement>('mat-card-actions button')].find(
      (b) => b.textContent?.includes('signing secret')
    )!;

    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.click();

    // An endpoint that may already sign is never asked about as a first secret.
    expect(confirm).not.toHaveBeenCalled();
    expect(rotateSigningSecret).not.toHaveBeenCalled();
  });

  it('says why a signing secret could not be generated', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { fixture, element, snackBar } = render({
      getById: async () => endpoint as never,
      rotateSigningSecret: vi.fn().mockRejectedValue({ statusCode: 404, message: 'Not found' }),
    });
    await loaded(fixture);
    const open = vi.spyOn(TestBed.inject(MatDialog), 'open');

    fixture.componentInstance.rotateSigningSecret();
    await vi.waitFor(() => expect(fixture.componentInstance.rotatingSecret).toBe(false));
    fixture.detectChanges();

    expect(snackBar.open).toHaveBeenCalledWith(
      'Failed to generate a signing secret: Not found',
      'Close',
      expect.anything()
    );
    expect(open).not.toHaveBeenCalled();
    expect(element.textContent).toContain('No, deliveries carry no signature');
  });

  it('says why a resume failed and keeps the banner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fixture, element, snackBar } = render({
      getById: async () => endpoint as never,
      getDelivery: async () => ({
        ...active,
        pausedAt: '2026-11-30T10:00:00.000Z',
        pauseReason: null,
      }),
      resume: vi.fn().mockRejectedValue({ statusCode: 409, message: 'Conflict' }),
    });
    await loaded(fixture);

    // Without a stored reason, the banner says what pauses an endpoint.
    expect(element.querySelector('.paused-banner')?.textContent).toContain(
      'because an event failed for the whole retry window'
    );
    // While paused, the counts are in the banner only, and Retry failed events is not offered.
    expect(element.querySelector('.event-counts')).toBeNull();
    expect(element.textContent).not.toContain('Retry failed events');

    fixture.componentInstance.resume();
    await vi.waitFor(() => expect(fixture.componentInstance.resuming).toBe(false));
    fixture.detectChanges();

    expect(snackBar.open).toHaveBeenCalledWith(
      'Failed to resume deliveries: Conflict',
      'Close',
      expect.anything()
    );
    expect(element.querySelector('.paused-banner')).not.toBeNull();
  });

  it('offers Retry failed events only when failed events are stored', async () => {
    const { fixture, element } = render({ getById: async () => endpoint as never });
    await loaded(fixture);

    expect(element.textContent).not.toContain('Retry failed events');
  });

  it('locks the delivery actions for a caller that only reads the endpoint', async () => {
    grantRoles(['issuance:read']);
    const { fixture, element } = render({
      getById: async () => endpoint as never,
      getDelivery: async () => ({
        ...active,
        pausedAt: '2026-11-30T10:00:00.000Z',
        pauseReason: 'event 3 could not be delivered within the retry window: HTTP 503',
      }),
    });
    await loaded(fixture);

    const control = (text: string) =>
      [...element.querySelectorAll<HTMLElement>('button, a')].find((b) =>
        b.textContent?.includes(text)
      )!;
    expect(control('Resume deliveries').getAttribute('aria-disabled')).toBe('true');
    expect(control('Generate signing secret').getAttribute('aria-disabled')).toBe('true');
    // Reading the events needs a role that reads their sessions.
    expect(control('View events').getAttribute('aria-disabled')).toBe('true');
  });

  it('downloads the configuration document', async () => {
    const { fixture } = render({ getById: async () => endpoint as never });
    await loaded(fixture);

    await fixture.componentInstance.downloadConfig();

    expect(TestBed.inject(ConfigDocumentService).downloadWithFeedback).toHaveBeenCalledWith(
      'WebhookEndpoint',
      'hook'
    );
  });

  /** The 403 for an endpoint that a side the caller does not manage uses. */
  const usedForPresentations = {
    statusCode: 403,
    errorCode: 'REFERENCED_BY_OTHER_SIDE',
    message:
      'Webhook endpoint "hook" is used for presentations, so this also needs the role presentation:manage.',
  };

  it.each([
    [
      'delete',
      'Failed to delete webhook endpoint',
      (c: WebhookEndpointShowComponent) => c.deleteEndpoint(),
    ],
    ['resume', 'Failed to resume deliveries', (c: WebhookEndpointShowComponent) => c.resume()],
    [
      'rotateSigningSecret',
      'Failed to generate a signing secret',
      (c: WebhookEndpointShowComponent) => c.rotateSigningSecret(),
    ],
  ])(
    'keeps the reason on the page when %s is refused because the other side uses the endpoint',
    async (method, failed, act) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const { fixture, element, snackBar, navigate } = render({
        getById: async () => endpoint as never,
        [method]: vi.fn().mockRejectedValue(usedForPresentations),
      });
      await loaded(fixture);
      // Nothing says so before: the page cannot look up which sessions and events use it.
      expect(element.querySelector('app-restriction-notice p')).toBeNull();

      act(fixture.componentInstance);
      await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
      fixture.detectChanges();

      expect(snackBar.open.mock.lastCall?.[0]).toBe(`${failed}: ${usedForPresentations.message}`);
      expect(navigate).not.toHaveBeenCalled();
      // The refusal holds for the other actions too, so it stays on the page.
      const notice = element.querySelector('app-restriction-notice [role="status"] span');
      expect(notice?.textContent?.trim()).toBe(usedForPresentations.message);
    }
  );

  it('drops the notice once a change succeeds, since the caller manages that side now', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const rotateSigningSecret = vi
      .fn()
      .mockRejectedValueOnce(usedForPresentations)
      .mockResolvedValue('whsec_new');
    const { fixture, element, snackBar } = render({
      getById: async () => endpoint as never,
      rotateSigningSecret,
    });
    await loaded(fixture);

    fixture.componentInstance.rotateSigningSecret();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    fixture.detectChanges();
    expect(element.querySelector('app-restriction-notice [role="status"]')).not.toBeNull();

    fixture.componentInstance.rotateSigningSecret();
    await vi.waitFor(() => expect(rotateSigningSecret).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('app-restriction-notice [role="status"]')).toBeNull();
    });
  });

  it('shows no notice about another side after a change failed for another reason', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { fixture, element, snackBar } = render({
      getById: async () => endpoint as never,
      delete: vi.fn().mockRejectedValue({ statusCode: 403, message: 'Forbidden resource' }),
    });
    await loaded(fixture);

    fixture.componentInstance.deleteEndpoint();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    fixture.detectChanges();

    expect(snackBar.open.mock.lastCall?.[0]).toBe(
      'Failed to delete webhook endpoint: Forbidden resource'
    );
    expect(element.querySelector('app-restriction-notice p')).toBeNull();
  });
});

describe('WebhookEndpointShowComponent download button', () => {
  function render(canDownload: boolean, downloadingId = 'hook') {
    return renderDownloadButton(WebhookEndpointShowComponent, {
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: 'hook' }) } },
        },
        {
          provide: WebhookEndpointService,
          useValue: {
            getById: async () => ({ id: 'hook', name: 'Hook', url: 'https://hooks.example.com' }),
            getDelivery: async () => ({
              signed: false,
              events: { pending: 0, delivered: 0, failed: 0 },
            }),
          },
        },
      ],
      loaded: (component) => !!component.endpoint,
      downloading: ['WebhookEndpoint', downloadingId],
      canDownload,
    });
  }

  it('is hidden without a role that may download the document', async () => {
    expect(await render(false)).toBeNull();
  });

  it('is disabled while the document is being downloaded', async () => {
    const button = await render(true);

    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(button?.getAttribute('aria-busy')).toBe('true');
  });

  it('stays enabled while another endpoint is being downloaded', async () => {
    const button = await render(true, 'other');

    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-disabled')).not.toBe('true');
    expect(button?.getAttribute('aria-busy')).toBe('false');
  });
});
