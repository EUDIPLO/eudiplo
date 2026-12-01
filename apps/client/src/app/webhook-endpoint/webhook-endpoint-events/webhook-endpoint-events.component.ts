import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  type OnInit,
  ViewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, RouterModule } from '@angular/router';
import type { WebhookEventDto } from '@eudiplo/sdk-core';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { RoleLockDirective } from '../../common/role-lock.directive';
import { getApiErrorMessage, hasHttpStatus } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import {
  countEvents,
  deliveryStatusClass,
  deliveryStatusLabel,
  redeliverRolesFor,
  type WebhookDeliveryStatus,
} from '../webhook-delivery';
import { WebhookEndpointService } from '../webhook-endpoint.service';
import { webhookEventLabel } from '../webhook-events';

/**
 * The event API lists the events of every webhook of the tenant, so the page
 * reads on until it has this many of the endpoint's own, or the end.
 */
export const EVENTS_PER_LOAD = 50;
/** Requests one load makes at most before it offers to read on. */
export const MAX_REQUESTS_PER_LOAD = 10;

/**
 * The events stored for one webhook endpoint, oldest first, with their
 * delivery state and a Redeliver per event.
 */
@Component({
  selector: 'app-webhook-endpoint-events',
  imports: [
    DatePipe,
    MatButtonModule,
    MatButtonToggleModule,
    MatCardModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatTableModule,
    MatTooltipModule,
    RouterModule,
    LoadErrorComponent,
    RoleLockDirective,
  ],
  templateUrl: './webhook-endpoint-events.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './webhook-endpoint-events.component.scss',
})
export class WebhookEndpointEventsComponent implements OnInit {
  readonly redeliverRolesFor = redeliverRolesFor;
  readonly countEvents = countEvents;
  readonly displayedColumns = [
    'sequence',
    'type',
    'session',
    'occurredAt',
    'status',
    'lastError',
    'actions',
  ];
  readonly eventLabel = webhookEventLabel;
  readonly statusLabel = deliveryStatusLabel;
  readonly statusClass = deliveryStatusClass;

  endpointId = '';
  /** Name of the endpoint for the heading; its ID until it is loaded. */
  endpointName = '';

  /** The endpoint's events read so far, oldest first. */
  events: WebhookEventDto[] = [];
  /** Cursor of the next request: the `next` of the last page. */
  private after = 0;
  /** Whether the event API has more events after `after` right now. */
  hasMore = false;
  /** While the first page loads. */
  loading = true;
  /** While a further page loads; Load more waits for it. */
  loadingMore = false;
  /** Set when the first page, or the endpoint itself, could not be loaded. */
  loadError = '';
  /** Set when the endpoint does not exist; Retry then looks it up again. */
  endpointMissing = false;
  /** Shows only the events read so far with this delivery state; 'all' shows every one. */
  statusFilter: WebhookDeliveryStatus | 'all' = 'all';
  /** Counts the reads, so a read that a Reload replaced changes nothing. */
  private generation = 0;
  /** IDs of the events whose redelivery runs; their Redeliver waits for it. */
  readonly redelivering = new Set<string>();

  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;
  private readonly injector = inject(Injector);
  private readonly route = inject(ActivatedRoute);
  private readonly snackBar = inject(MatSnackBar);
  private readonly webhookEndpointService = inject(WebhookEndpointService);

  ngOnInit(): void {
    this.endpointId = this.route.snapshot.paramMap.get('id') ?? '';
    this.endpointName = this.endpointId;
    // The name is only for the heading; without it the page shows the ID.
    this.webhookEndpointService.getById(this.endpointId).then(
      (endpoint) => (this.endpointName = endpoint.name || endpoint.id),
      (error) => {
        console.warn('Could not load the webhook endpoint:', error);
        // A missing endpoint is no empty list: say so instead.
        if (hasHttpStatus(error, 404)) {
          this.generation++;
          this.loading = false;
          this.loadError = getApiErrorMessage(error, 'Failed to load webhook endpoint');
          this.endpointMissing = true;
        }
      }
    );
    void this.reload();
  }

  /** The events read so far that the status filter shows. */
  get shownEvents(): WebhookEventDto[] {
    const filter = this.statusFilter;
    return filter === 'all'
      ? this.events
      : this.events.filter((event) => event.delivery.status === filter);
  }

  /** Retry of the load error: looks up a missing endpoint again, otherwise reads the events. */
  retry(): void {
    if (this.endpointMissing) {
      this.endpointMissing = false;
      this.ngOnInit();
    } else {
      void this.reload();
    }
  }

  /** Reads the events from the start again. */
  async reload(): Promise<void> {
    if (this.endpointMissing) return;
    const generation = ++this.generation;
    const retrying = this.loadError !== '';
    this.loading = true;
    this.loadingMore = false;
    this.loadError = '';
    this.events = [];
    this.after = 0;
    this.hasMore = false;
    try {
      await this.readOn(generation);
      if (retrying && generation === this.generation) {
        focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
      }
    } catch (error) {
      if (generation !== this.generation) return;
      console.error('Load error:', error);
      this.loadError = getApiErrorMessage(error, 'Failed to load webhook events');
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }

  /** Reads the next events after the cursor, or checks for new ones at the end. */
  async loadMore(): Promise<void> {
    // Load more stays focusable while it runs (disabledInteractive).
    if (this.loadingMore || this.loading) return;
    const generation = this.generation;
    this.loadingMore = true;
    const before = this.events.length;
    try {
      await this.readOn(generation);
      if (generation === this.generation && !this.hasMore && this.events.length === before) {
        this.snackBar.open('No new events', 'Close', { duration: 3000 });
      }
    } catch (error) {
      if (generation !== this.generation) return;
      console.error('Load error:', error);
      openErrorSnackBar(this.snackBar, getApiErrorMessage(error, 'Failed to load webhook events'));
    } finally {
      if (generation === this.generation) this.loadingMore = false;
    }
  }

  /**
   * Reads pages after the cursor until `EVENTS_PER_LOAD` more events of this
   * endpoint are listed, the end is reached or `MAX_REQUESTS_PER_LOAD`
   * requests were made. Stops without a change once a Reload started a newer read.
   */
  private async readOn(generation: number): Promise<void> {
    let found = 0;
    for (let request = 0; request < MAX_REQUESTS_PER_LOAD; request++) {
      const page = await this.webhookEndpointService.listEvents(this.after);
      if (generation !== this.generation) return;
      const own = page.events.filter(
        (event) => event.delivery.webhookEndpointId === this.endpointId
      );
      this.events = [...this.events, ...own];
      found += own.length;
      this.after = page.next;
      this.hasMore = page.hasMore;
      if (!page.hasMore || found >= EVENTS_PER_LOAD) return;
    }
  }

  /** Sends the event again, before the endpoint's later pending events. */
  async redeliver(event: WebhookEventDto): Promise<void> {
    // Redeliver stays focusable while it runs (disabledInteractive).
    if (this.redelivering.has(event.event_id)) return;
    this.redelivering.add(event.event_id);
    try {
      const updated = await this.webhookEndpointService.redeliver(event.event_id);
      this.events = this.events.map((e) => (e.event_id === updated.event_id ? updated : e));
      this.snackBar.open(
        `Event ${event.sequence} is pending again and goes out with the same webhook-id. While deliveries are paused, it waits until they are resumed.`,
        'Close',
        { duration: 6000 }
      );
    } catch (error) {
      console.error('Redeliver error:', error);
      openErrorSnackBar(this.snackBar, getApiErrorMessage(error, 'Failed to redeliver the event'));
    } finally {
      this.redelivering.delete(event.event_id);
    }
  }
}
