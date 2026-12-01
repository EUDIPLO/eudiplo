import { ApplicationRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import type { WebhookEventDto, WebhookEventPageDto } from '@eudiplo/sdk-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { grantEveryRole, grantRoles } from '../../common/role-lock.testing';
import { WebhookEndpointService } from '../webhook-endpoint.service';
import {
  EVENTS_PER_LOAD,
  MAX_REQUESTS_PER_LOAD,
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
          useValue: { getById: async () => ({ id: 'hook', name: 'Order events' }), ...service },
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

  it('lists only the endpoint’s events with their state in words and their last error', async () => {
    const listEvents = vi
      .fn()
      .mockResolvedValue(
        page(
          [
            event(1, 'delivered'),
            event(2, 'failed', 'other'),
            event(3, 'failed', 'hook', 'HTTP 503'),
            event(4, 'pending', null),
          ],
          4,
          false
        )
      );
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Events of Order events');
    expect(listEvents).toHaveBeenCalledWith(0);
    const shown = rows(element);
    expect(shown.map((row) => row[0])).toEqual(['1', '3']);
    expect(shown[0][2]).toBe('s1');
    expect(element.querySelector('td a[href="/session-management/s1"]')).not.toBeNull();
    expect(shown[0][4]).toContain('Delivered');
    expect(shown[1][4]).toContain('Failed');
    expect(shown[1][4]).toContain('3 attempts');
    expect(shown[1][5]).toBe('HTTP 503');
    expect(shown[0][5]).toBe('None');
    expect(element.querySelector('.table-title output')?.textContent?.trim()).toBe('2 events read');
    // At the end of the events, the button checks for new ones.
    expect(element.querySelector('.paging button')?.textContent).toContain('Check for new events');
  });

  it('reads on with the cursor until it has a page of the endpoint’s events', async () => {
    const own = Array.from({ length: EVENTS_PER_LOAD }, (_, i) => event(101 + i, 'delivered'));
    const listEvents = vi
      .fn()
      .mockResolvedValueOnce(page([event(1, 'delivered', 'other')], 100, true))
      .mockResolvedValueOnce(page(own, 150, true))
      .mockResolvedValueOnce(page([event(151, 'failed')], 151, false));
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    expect(listEvents.mock.calls).toEqual([[0], [100]]);
    expect(rows(element)).toHaveLength(EVENTS_PER_LOAD);
    const more = element.querySelector<HTMLButtonElement>('.paging button')!;
    expect(more.textContent).toContain('Load more');

    more.click();
    await vi.waitFor(() => expect(fixture.componentInstance.loadingMore).toBe(false));
    fixture.detectChanges();

    expect(listEvents).toHaveBeenLastCalledWith(150);
    expect(rows(element)).toHaveLength(EVENTS_PER_LOAD + 1);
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
    const redeliver = vi.fn().mockResolvedValue(event(3, 'pending'));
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
          ],
          3,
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
    expect(locked(2)).not.toBe('true');
    // A session event can belong to either side; the backend decides.
    expect(locked(3)).not.toBe('true');
  });

  it('filters the events read so far by their delivery state', async () => {
    const listEvents = vi
      .fn()
      .mockResolvedValue(page([event(1, 'delivered'), event(2, 'failed')], 2, false));
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    const toggle = (name: string) =>
      [...element.querySelectorAll<HTMLButtonElement>('mat-button-toggle button')].find(
        (b) => b.textContent?.trim() === name
      )!;
    toggle('Failed').click();
    fixture.detectChanges();
    expect(rows(element).map((row) => row[0])).toEqual(['2']);
    expect(element.querySelector('.table-title output')?.textContent?.trim()).toBe(
      '1 of 2 events read'
    );

    toggle('Pending').click();
    fixture.detectChanges();
    expect(element.querySelector('.no-match')?.textContent).toContain(
      'No pending events among those read so far.'
    );
  });

  it('stops after a few requests and offers to read on when other webhooks fill the pages', async () => {
    let sequence = 0;
    const listEvents = vi.fn(async () => {
      sequence += 1;
      return page([event(sequence, 'delivered', 'other')], sequence, true);
    });
    const { fixture, element } = render({ listEvents });
    await loaded(fixture);

    expect(listEvents).toHaveBeenCalledTimes(MAX_REQUESTS_PER_LOAD);
    expect(element.querySelector('.empty-state')?.textContent).toContain(
      'No events for this endpoint so far.'
    );
    expect(element.querySelector('.paging button')?.textContent).toContain('Load more');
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

  it('says when the endpoint does not exist', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const listEvents = vi.fn().mockResolvedValue(page([], 0, false));
    const { fixture, element } = render({
      getById: async () => {
        throw { statusCode: 404, message: 'Webhook endpoint not found' };
      },
      listEvents,
    });
    await vi.waitFor(() => expect(fixture.componentInstance.endpointMissing).toBe(true));
    await loaded(fixture);

    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load webhook endpoint: Webhook endpoint not found'
    );
    expect(element.querySelector('.empty-state')).toBeNull();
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
