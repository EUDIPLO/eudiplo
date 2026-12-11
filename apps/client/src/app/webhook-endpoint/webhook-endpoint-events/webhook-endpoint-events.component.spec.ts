import { ApplicationRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import type { WebhookEventDto, WebhookEventPageDto } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { grantEveryRole, grantRoles } from '../../common/role-lock.testing';
import { WebhookEndpointService } from '../webhook-endpoint.service';
import {
  EVENTS_PER_PAGE,
  WebhookEndpointEventsComponent,
} from './webhook-endpoint-events.component';

function event(
  sequence: number,
  status: WebhookEventDto['delivery']['status'],
  endpointId: string | null = 'hook',
  lastError: string | null = null
): WebhookEventDto {
  return {
    event_id: `evt-${sequence}`,
    sequence,
    type: 'session.cancelled',
    occurredAt: '2026-11-30T10:00:00.000Z',
    session: 's1',
    body: {},
    delivery: {
      status,
      attempts: status === 'pending' ? 0 : 3,
      nextAttemptAt: null,
      lastAttemptAt: null,
      lastError,
      deliveredAt: null,
      webhookEndpointId: endpointId,
    },
  };
}

function page(events: WebhookEventDto[], next: number, hasMore: boolean): WebhookEventPageDto {
  return { events, next, hasMore };
}

describe('WebhookEndpointEventsComponent', () => {
  beforeEach(() => grantEveryRole());

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function render(service: Record<string, unknown>) {
    const snackBar = { open: vi.fn() };
    TestBed.configureTestingModule({
      imports: [WebhookEndpointEventsComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { paramMap: convertToParamMap({ id: 'hook' }) } },
        },
        {
          provide: WebhookEndpointService,
          useValue: {
            getById: async () => ({ id: 'hook', name: 'Order events' }),
            getDelivery: async () => ({
              signed: false,
              pausedAt: null,
              pauseReason: null,
              events: { pending: 0, delivered: 0, failed: 0 },
            }),
            ...service,
          },
        },
        { provide: MatSnackBar, useValue: snackBar },
      ],
    });
    const fixture = TestBed.createComponent(WebhookEndpointEventsComponent);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement, snackBar };
  }

  async function loaded(fixture: ComponentFixture<WebhookEndpointEventsComponent>) {
    await vi.waitFor(() => expect(fixture.componentInstance.loading).toBe(false));
    fixture.detectChanges();
  }

  function rows(element: HTMLElement): string[][] {
    return [...element.querySelectorAll('tr.mat-mdc-row')].map((row) =>
      [...row.querySelectorAll('td')].slice(0, 6).map((td) => td.textContent!.trim())
    );
  }

  it('lists the endpoint’s events with their session, state in words and last error', async () => {
    const listEvents = vi
      .fn()
      .mockResolvedValue(
        page([event(1, 'delivered'), event(3, 'failed', 'hook', 'HTTP 503')], 3, false)
      );
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Events of Order events');
    // The API filters by the endpoint, one page per request.
    expect(listEvents).toHaveBeenCalledWith(0, {
      webhookEndpointId: 'hook',
      status: undefined,
      limit: EVENTS_PER_PAGE,
    });
    const shown = rows(element);
    expect(shown.map((row) => row[0])).toEqual(['1', '3']);
    expect(shown[0][2]).toBe('s1');
    expect(element.querySelector('td a[href="/session-management/s1"]')).not.toBeNull();
    expect(shown[0][4]).toContain('Delivered');
    expect(shown[1][4]).toContain('Failed');
    expect(shown[1][4]).toContain('3 attempts');
    expect(shown[1][5]).toBe('HTTP 503');
    expect(shown[0][5]).toBe('None');
    expect(element.querySelector('.table-title output')?.textContent?.trim()).toBe('2 events');
    // At the end of the events, the button checks for new ones.
    expect(element.querySelector('.paging button')?.textContent).toContain('Check for new events');
  });

  it('says why each pending event has not gone out yet', async () => {
    const retrying = event(1, 'pending', 'hook', 'the webhook could not be reached');
    retrying.delivery.attempts = 5;
    retrying.delivery.nextAttemptAt = new Date(Date.now() + 60_000).toISOString();
    const waiting = event(2, 'pending');
    waiting.delivery.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
    const listEvents = vi.fn().mockResolvedValue(page([retrying, waiting], 2, false));
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    const shown = rows(element);
    expect(shown[0][4]).toContain('5 attempts');
    expect(shown[0][4]).toContain('Next attempt');
    expect(shown[1][4]).toContain('0 attempts');
    expect(shown[1][4]).toContain('Waits for event 1');
  });

  it('says when the first listed event may wait for events the caller cannot see, and when deliveries are paused', async () => {
    const due = event(4, 'pending');
    due.delivery.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
    const held = event(5, 'pending');
    const listEvents = vi.fn().mockResolvedValue(page([due], 4, false));
    const getDelivery = vi.fn().mockResolvedValue({
      signed: false,
      pausedAt: null,
      pauseReason: null,
      events: { pending: 2, delivered: 0, failed: 0 },
    });
    const { fixture, element } = render({ listEvents, getDelivery });
    await loaded(fixture);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(rows(element)[0][4]).toContain('unless an earlier event you cannot see is pending');
    });

    listEvents.mockResolvedValue(page([held], 5, false));
    await fixture.componentInstance.reload();
    fixture.detectChanges();
    expect(rows(element)[0][4]).toContain('Held while deliveries are paused');
  });

  it('does not suspect hidden events while later pages are still to be read', async () => {
    const due = event(4, 'pending');
    due.delivery.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
    const listEvents = vi.fn().mockResolvedValue(page([due], 4, true));
    const getDelivery = vi.fn().mockResolvedValue({
      signed: false,
      pausedAt: null,
      pauseReason: null,
      events: { pending: 200, delivered: 0, failed: 0 },
    });
    const { fixture, element } = render({ listEvents, getDelivery });
    await loaded(fixture);
    await vi.waitFor(() => expect(getDelivery).toHaveBeenCalled());
    await Promise.resolve();
    fixture.detectChanges();

    expect(rows(element)[0][4]).toContain('Goes out on the next run');
    expect(rows(element)[0][4]).not.toContain('cannot see');
  });

  it('gives the reasons without the delivery state when it cannot be read', async () => {
    const due = event(4, 'pending');
    due.delivery.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
    const listEvents = vi.fn().mockResolvedValue(page([due], 4, false));
    const getDelivery = vi.fn().mockRejectedValue(new Error('forbidden'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fixture, element } = render({ listEvents, getDelivery });
    await loaded(fixture);

    expect(fixture.componentInstance.loadError).toBe('');
    expect(rows(element)[0][4]).toContain('Goes out on the next run');
    expect(rows(element)[0][4]).not.toContain('cannot see');
  });

  it('does not read the delivery state without a role that may', async () => {
    grantRoles(['sessions:read']);
    const listEvents = vi.fn().mockResolvedValue(page([], 0, false));
    const getDelivery = vi.fn();
    const { fixture } = render({ listEvents, getDelivery });
    await loaded(fixture);

    expect(getDelivery).not.toHaveBeenCalled();
  });

  it('reads the next page from the cursor with Load more', async () => {
    const listEvents = vi
      .fn()
      .mockResolvedValueOnce(page([event(1, 'delivered')], 1, true))
      .mockResolvedValueOnce(page([event(9, 'failed')], 9, false));
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    expect(element.querySelector('.table-title output')?.textContent?.trim()).toBe(
      '1 event so far'
    );
    const more = element.querySelector<HTMLButtonElement>('.paging button')!;
    expect(more.textContent).toContain('Load more');

    more.click();
    await vi.waitFor(() => expect(fixture.componentInstance.loadingMore).toBe(false));
    fixture.detectChanges();

    expect(listEvents).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ webhookEndpointId: 'hook' })
    );
    expect(rows(element).map((row) => row[0])).toEqual(['1', '9']);
    expect(element.querySelector('.paging button')?.textContent).toContain('Check for new events');
  });

  it('says when no new events came in', async () => {
    const listEvents = vi.fn().mockResolvedValue(page([], 0, false));
    const { fixture, element, snackBar } = render({ listEvents });
    await loaded(fixture);

    expect(element.querySelector('.empty-state')?.textContent).toContain(
      'No events for this endpoint.'
    );
    await fixture.componentInstance.loadMore();

    expect(snackBar.open).toHaveBeenCalledWith('No new events', 'Close', expect.anything());
  });

  it('redelivers an event and shows its new state', async () => {
    const listEvents = vi
      .fn()
      .mockResolvedValue(page([event(3, 'failed', 'hook', 'HTTP 503')], 3, false));
    const requeued = event(3, 'pending');
    requeued.delivery.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
    const redeliver = vi.fn().mockResolvedValue(requeued);
    const { fixture, element, snackBar } = render({ listEvents, redeliver });
    await loaded(fixture);

    const button = element.querySelector<HTMLButtonElement>('[aria-label="Redeliver event 3"]')!;
    button.click();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    fixture.detectChanges();

    expect(redeliver).toHaveBeenCalledWith('evt-3');
    expect(snackBar.open).toHaveBeenCalledWith(
      expect.stringContaining('Event 3 is pending again and goes out with the same webhook-id.'),
      'Close',
      expect.anything()
    );
    expect(rows(element)[0][4]).toContain('Pending');
    expect(rows(element)[0][4]).toContain('Goes out on the next run');
  });

  it('says why a redelivery failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const listEvents = vi.fn().mockResolvedValue(page([event(3, 'failed')], 3, false));
    const redeliver = vi.fn().mockRejectedValue({ statusCode: 404, message: 'Not found' });
    const { fixture, snackBar } = render({ listEvents, redeliver });
    await loaded(fixture);

    await fixture.componentInstance.redeliver(fixture.componentInstance.events[0]);

    expect(snackBar.open).toHaveBeenCalledWith(
      'Failed to redeliver the event: Not found',
      'Close',
      expect.anything()
    );
  });

  it('locks Redeliver per event for the side the caller may not change', async () => {
    grantRoles(['presentation:request', 'issuance:read']);
    const listEvents = vi
      .fn()
      .mockResolvedValue(
        page(
          [
            { ...event(1, 'failed'), type: 'credential.notification' },
            { ...event(2, 'failed'), type: 'presentation.result' },
            event(3, 'failed'),
            { ...event(4, 'failed'), type: 'credentials.revoked' },
          ],
          4,
          false
        )
      );
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    const locked = (sequence: number) =>
      element
        .querySelector(`[aria-label="Redeliver event ${sequence}"]`)
        ?.getAttribute('aria-disabled');
    expect(locked(1)).toBe('true');
    expect(locked(4)).toBe('true');
    expect(locked(2)).not.toBe('true');
    // A session event can belong to either side; the backend decides.
    expect(locked(3)).not.toBe('true');
  });

  it('reads the events of one delivery state when filtered', async () => {
    const listEvents = vi
      .fn()
      .mockResolvedValueOnce(page([event(1, 'delivered'), event(2, 'failed')], 2, false))
      .mockResolvedValueOnce(page([event(2, 'failed')], 2, false))
      .mockResolvedValueOnce(page([], 0, false));
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    const toggle = (name: string) =>
      [...element.querySelectorAll<HTMLButtonElement>('mat-button-toggle button')].find(
        (b) => b.textContent?.trim() === name
      )!;
    toggle('Failed').click();
    await loaded(fixture);
    expect(listEvents).toHaveBeenLastCalledWith(0, expect.objectContaining({ status: 'failed' }));
    expect(rows(element).map((row) => row[0])).toEqual(['2']);

    toggle('Pending').click();
    await loaded(fixture);
    expect(element.querySelector('.empty-state')?.textContent).toContain(
      'No pending events for this endpoint.'
    );
    [...element.querySelectorAll<HTMLButtonElement>('.empty-state button')]
      .find((b) => b.textContent?.includes('Show all events'))!
      .click();
    expect(fixture.componentInstance.statusFilter).toBe('all');
  });

  it('keeps the events read when Load more fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const listEvents = vi
      .fn()
      .mockResolvedValueOnce(page([event(1, 'delivered')], 1, false))
      .mockRejectedValueOnce({ statusCode: 500, message: 'Boom' });
    const { fixture, snackBar } = render({ listEvents });
    await loaded(fixture);

    await fixture.componentInstance.loadMore();

    expect(snackBar.open).toHaveBeenCalledWith(
      'Failed to load webhook events: Boom',
      'Close',
      expect.anything()
    );
    expect(fixture.componentInstance.events.map((e) => e.sequence)).toEqual([1]);
    expect(fixture.componentInstance.loadingMore).toBe(false);
  });

  it('drops a Load more that a Reload replaced', async () => {
    let finishLoadMore!: (value: WebhookEventPageDto) => void;
    const listEvents = vi
      .fn()
      .mockResolvedValueOnce(page([event(1, 'delivered')], 1, false))
      .mockReturnValueOnce(new Promise((resolve) => (finishLoadMore = resolve)))
      .mockResolvedValueOnce(page([event(1, 'delivered')], 1, false));
    const { fixture } = render({ listEvents });
    await loaded(fixture);

    const more = fixture.componentInstance.loadMore();
    await fixture.componentInstance.reload();
    finishLoadMore(page([event(2, 'failed')], 2, false));
    await more;

    expect(fixture.componentInstance.events.map((e) => e.sequence)).toEqual([1]);
    expect(fixture.componentInstance.loadingMore).toBe(false);
  });

  it('says when the endpoint does not exist, and looks it up again on Retry', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const listEvents = vi.fn().mockResolvedValue(page([], 0, false));
    const getById = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 404, message: 'Webhook endpoint not found' })
      .mockResolvedValue({ id: 'hook', name: 'Order events' });
    const { fixture, element } = render({ getById, listEvents });
    await vi.waitFor(() => expect(fixture.componentInstance.endpointMissing).toBe(true));
    await loaded(fixture);

    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load webhook endpoint: Webhook endpoint not found'
    );
    expect(element.querySelector('.empty-state')).toBeNull();
    expect(element.querySelector('mat-button-toggle-group')).toBeNull();

    [...element.querySelectorAll<HTMLButtonElement>('app-load-error button')]
      .find((b) => b.textContent?.includes('Retry'))!
      .click();
    await vi.waitFor(() => expect(fixture.componentInstance.endpointName).toBe('Order events'));
    await loaded(fixture);

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Events of Order events');
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(getById).toHaveBeenCalledTimes(2);
  });

  it('shows the events under the endpoint ID when its name cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fixture, element } = render({
      getById: async () => {
        throw { statusCode: 500, message: 'Boom' };
      },
      listEvents: vi.fn().mockResolvedValue(page([event(1, 'delivered')], 1, false)),
    });
    await loaded(fixture);
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Events of hook');
    expect(rows(element)).toHaveLength(1);
    expect(element.querySelector('[role="alert"]')).toBeNull();
  });

  it('locks Redeliver for a caller that only reads sessions', async () => {
    grantRoles(['sessions:read']);
    const listEvents = vi.fn().mockResolvedValue(page([event(3, 'failed')], 3, false));
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    const button = element.querySelector('[aria-label="Redeliver event 3"]');
    expect(button?.getAttribute('aria-disabled')).toBe('true');
  });

  it('says why the events could not be loaded, and focuses the heading after Retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const listEvents = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 403, message: 'Forbidden' })
      .mockResolvedValue(page([], 0, false));
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load webhook events: Forbidden'
    );
    const retry = [...element.querySelectorAll<HTMLButtonElement>('app-load-error button')].find(
      (b) => b.textContent?.includes('Retry')
    )!;
    retry.focus();
    retry.click();
    await loaded(fixture);

    await vi.waitFor(() => {
      TestBed.inject(ApplicationRef).tick();
      expect(document.activeElement).toBe(element.querySelector('h1'));
    });
  });
});
