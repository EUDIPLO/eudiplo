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
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { DatePipe } from '@angular/common';
import type { WebhookEndpointDeliveryDto, WebhookEndpointEntity } from '@eudiplo/sdk-core';
import {
  getApiKeyAuthType,
  getApiKeyHeaderName,
  getApiKeySecretRef,
  type LooseAuth,
} from '../../common/auth-display.util';
import { JwtService, type Role } from '../../services/jwt.service';
import { SECRET_ROLES } from '../../secrets/secret.service';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { referencedByOtherSide } from '../../common/other-side';
import { RestrictionNoticeComponent } from '../../common/restriction-notice.component';
import { ConfigDocumentService } from '../../config-portability/config-document.service';
import { ConfigOwnershipNoticeComponent } from '../../config-portability/config-ownership-notice.component';
import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { copyToClipboard } from '../../utils/copy-to-clipboard';
import { getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { WebhookEndpointService } from '../webhook-endpoint.service';
import {
  WEBHOOK_EVENT_OPTIONS,
  leavesOutWebhookEvent,
  leftOutDefaultEvents,
  webhookEventLabel,
} from '../webhook-events';
import { RoleLockDirective } from '../../common/role-lock.directive';
import {
  ENDPOINT_SIDES,
  rolesToChangeEndpoint,
  sideRecordedByChange,
} from '../webhook-endpoint-sides';
import { countEvents, WEBHOOK_EVENT_READ_ROLES } from '../webhook-delivery';
import {
  WebhookSigningSecretDialogComponent,
  type WebhookSigningSecretDialogData,
} from '../webhook-signing-secret-dialog/webhook-signing-secret-dialog.component';
import { DocsLinkComponent } from '../../docs/docs-link.component';

@Component({
  selector: 'app-webhook-endpoint-show',
  imports: [
    MatIconModule,
    MatCardModule,
    MatButtonModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    RouterModule,
    ConfigOwnershipDirective,
    RoleLockDirective,
    ConfigOwnershipNoticeComponent,
    LoadErrorComponent,
    RestrictionNoticeComponent,
    DatePipe,
    DocsLinkComponent,
  ],
  templateUrl: './webhook-endpoint-show.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './webhook-endpoint-show.component.scss',
})
export class WebhookEndpointShowComponent implements OnInit {
  /**
   * The roles that allow changing the endpoint: the manage role of a recorded
   * side the caller lacks, else either manage role.
   */
  get writeRoles(): readonly Role[] {
    return rolesToChangeEndpoint(this.endpoint, this.hasRole);
  }
  /** Reading the endpoint's events needs the roles that read their sessions. */
  readonly eventReadRoles = WEBHOOK_EVENT_READ_ROLES;

  endpoint: WebhookEndpointEntity | undefined;
  /** Set when the page's data could not be loaded, so the page is not left blank. */
  loadError = '';
  /** While the delete runs; Delete waits for it. */
  deleting = false;

  /** Whether deliveries are signed, whether they are paused and the event counts. */
  delivery: WebhookEndpointDeliveryDto | undefined;
  /** Set when the delivery state could not be loaded; the rest of the page still shows. */
  deliveryError = '';
  /** While the delivery state loads; its Retry waits for it. */
  loadingDelivery = false;
  /** Counts the delivery-state loads, so an earlier answer does not replace a newer one. */
  private deliveryGeneration = 0;
  /** While the resume runs; Resume waits for it. */
  resuming = false;
  /** While a signing secret is generated; the action waits for it. */
  rotatingSecret = false;
  /**
   * That a side the caller does not manage uses the endpoint, as the backend
   * said when it refused a change; the page says so from then on. It cannot
   * look this up before: stored sessions and waiting events count too.
   */
  otherSideNotice = '';

  /** Takes the focus after a successful Retry, which removed the focused Retry button. */
  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;
  /** Takes the focus after a resume removed the paused banner with its focused button. */
  @ViewChild('deliveryHeading') private readonly deliveryHeading?: ElementRef<HTMLElement>;
  private readonly injector = inject(Injector);
  private readonly dialog = inject(MatDialog);
  /** Whether the caller can open the secret the API key names. */
  readonly canOpenSecrets = inject(JwtService).hasRole(SECRET_ROLES);
  private readonly jwtService = inject(JwtService);
  private readonly hasRole = (role: Role) => this.jwtService.hasRole(role);

  constructor(
    private readonly webhookEndpointService: WebhookEndpointService,
    private readonly route: ActivatedRoute,
    private readonly snackBar: MatSnackBar,
    private readonly router: Router,
    private readonly configDocuments: ConfigDocumentService
  ) {}

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      const retrying = this.loadError !== '';
      this.loadError = '';
      this.webhookEndpointService.getById(id).then(
        (endpoint) => {
          this.endpoint = endpoint;
          if (retrying) {
            focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
          }
        },
        (error) => {
          console.error('Load error:', error);
          this.loadError = getApiErrorMessage(error, 'Failed to load webhook endpoint');
        }
      );
      void this.loadDelivery(id);
    }
  }

  /** Loads the delivery state; a failure leaves the endpoint's own details on the page. */
  loadDelivery(id = this.endpoint?.id): Promise<void> {
    if (!id) return Promise.resolve();
    const generation = ++this.deliveryGeneration;
    this.loadingDelivery = true;
    this.deliveryError = '';
    return this.webhookEndpointService
      .getDelivery(id)
      .then(
        (delivery) => {
          if (generation === this.deliveryGeneration) this.delivery = delivery;
        },
        (error) => {
          if (generation !== this.deliveryGeneration) return;
          console.error('Delivery load error:', error);
          this.delivery = undefined;
          this.deliveryError = getApiErrorMessage(error, 'Failed to load the delivery state');
        }
      )
      .finally(() => {
        if (generation === this.deliveryGeneration) this.loadingDelivery = false;
      });
  }

  /** Retry of the delivery state; the focused Retry button goes once it loads. */
  async retryDelivery(): Promise<void> {
    // Retry stays focusable while the load runs (disabledInteractive).
    if (this.loadingDelivery) return;
    await this.loadDelivery();
    if (this.delivery) {
      focusAfterRenderIfLost(this.injector, () => this.deliveryHeading?.nativeElement);
    }
  }

  /** Whether deliveries to the endpoint are paused. */
  get paused(): boolean {
    return !!this.delivery?.pausedAt;
  }

  /**
   * Makes the endpoint's failed and waiting events pending again: resumes a
   * paused endpoint, or retries the failed events of one that is not paused.
   */
  resume(): void {
    // Resume stays focusable while it runs (disabledInteractive).
    const endpoint = this.endpoint;
    if (!endpoint || this.resuming) return;
    this.resuming = true;
    this.webhookEndpointService
      .resume(endpoint.id)
      .then(async ({ resumed, pending }) => {
        this.otherSideNotice = '';
        const again = `${countEvents(pending)} ${pending === 1 ? 'is' : 'are'} pending again.`;
        await this.loadDelivery(endpoint.id);
        // The backend leaves out the events the caller may not redeliver.
        const failed = this.delivery?.events.failed ?? 0;
        const stay = failed === 1 ? 'stays' : 'stay';
        const left = failed
          ? ` ${countEvents(failed)} ${stay} failed. An account limited to some configurations resends only their events.`
          : '';
        this.snackBar.open((resumed ? 'Deliveries resumed. ' : '') + again + left, 'Close', {
          duration: left ? 10000 : 5000,
        });
        // The banner with the focused Resume button is gone.
        focusAfterRenderIfLost(this.injector, () => this.deliveryHeading?.nativeElement);
      })
      .catch((error) => {
        console.error('Resume error:', error);
        openErrorSnackBar(this.snackBar, this.changeError(error, 'Failed to resume deliveries'));
      })
      .finally(() => (this.resuming = false));
  }

  /**
   * Generates a signing secret after the user confirmed that a previous one
   * stops working at once, and shows it once.
   */
  rotateSigningSecret(): void {
    // The action stays focusable while it runs (disabledInteractive).
    // It also waits for the delivery state, which says whether a secret would be replaced.
    const endpoint = this.endpoint;
    if (!endpoint || this.rotatingSecret || !this.delivery) return;
    const name = endpoint.name || endpoint.id;
    const question = this.delivery.signed
      ? `Rotate the signing secret of "${name}"?\n\nThe current secret stops working at once: from now on deliveries are signed with the new one, and a receiver that still checks the old secret rejects them. Save the new secret: you cannot see it again.`
      : `Generate a signing secret for "${name}"?\n\nFrom now on every delivery carries a webhook-signature header made with it. Save the secret: you cannot see it again.`;
    // A caller that manages one side keeps an endpoint of no side for it.
    const side = sideRecordedByChange(endpoint, this.hasRole);
    const kept = side
      ? `\n\nThis also records the endpoint for ${ENDPOINT_SIDES[side].label}: from then on changing or deleting it needs at least ${ENDPOINT_SIDES[side].role}. Only deleting the endpoint removes that.`
      : '';
    if (!confirm(question + kept)) return;
    this.rotatingSecret = true;
    this.webhookEndpointService
      .rotateSigningSecret(endpoint.id)
      .then((signingSecret) => {
        this.otherSideNotice = '';
        if (this.delivery) this.delivery = { ...this.delivery, signed: true };
        // The new secret recorded the caller's side, as the question said.
        if (side && this.endpoint?.id === endpoint.id) {
          this.endpoint = { ...this.endpoint, sides: [side] };
        }
        const data: WebhookSigningSecretDialogData = { endpoint: name, signingSecret };
        this.dialog.open(WebhookSigningSecretDialogComponent, { data, disableClose: true });
      })
      .catch((error) => {
        console.error('Signing secret error:', error);
        openErrorSnackBar(
          this.snackBar,
          this.changeError(error, 'Failed to generate a signing secret')
        );
      })
      .finally(() => (this.rotatingSecret = false));
  }

  /**
   * Message for a refused or failed change. A refusal because a side the caller does not
   * manage uses the endpoint also stays on the page, for the actions not tried yet, until a
   * change succeeds.
   */
  private changeError(error: unknown, fallback: string): string {
    this.otherSideNotice = referencedByOtherSide(error) ?? this.otherSideNotice;
    return getApiErrorMessage(error, fallback);
  }

  /** How EUDIPLO authenticates to the endpoint, as the list's badge says it. */
  get authLabel(): string {
    return getApiKeyAuthType(this.endpoint?.auth as { type?: string } | undefined) === 'None'
      ? 'No authentication'
      : 'API key';
  }

  /**
   * The sides the endpoint is recorded for, and the roles that changing it
   * needs at least: a side whose configurations name it adds its role.
   */
  get sidesLabel(): string {
    const sides = this.endpoint?.sides ?? [];
    if (sides.length === 0) {
      const side = sideRecordedByChange(this.endpoint, this.hasRole);
      return side
        ? `None: either manage role can change it unless a side uses it. If you change it or generate a signing secret, it is recorded for ${ENDPOINT_SIDES[side].label}; changing or deleting it then needs at least ${ENDPOINT_SIDES[side].role}.`
        : 'None: either manage role can change it unless a side uses it';
    }
    const issuance = sides.includes('issuance');
    const presentation = sides.includes('presentation');
    if (issuance && presentation) {
      return 'Issuance and presentations: changing or deleting it needs issuance:manage and presentation:manage';
    }
    return issuance
      ? 'Issuance: changing or deleting it needs at least issuance:manage'
      : 'Presentations: changing or deleting it needs at least presentation:manage, and so does naming it in a credential offer';
  }

  /** Whether the endpoint lists its events; otherwise it gets the default ones. */
  get choosesEvents(): boolean {
    return !!this.endpoint?.events?.length;
  }

  /** The events the endpoint receives: its own, or the default ones. */
  get receivedEvents(): { value: string; label: string }[] {
    const events = this.endpoint?.events;
    return events?.length
      ? events.map((value) => ({ value, label: webhookEventLabel(value) }))
      : WEBHOOK_EVENT_OPTIONS.filter((o) => o.byDefault);
  }

  /** The default events its own list leaves out, by their labels; '' when none. */
  get leftOutDefaults(): string {
    return leftOutDefaultEvents(this.endpoint?.events)
      .map((o) => o.label)
      .join(', ');
  }

  /** Its events leave out the presentation result, and with it the redirect override. */
  get withoutPresentationResult(): boolean {
    return leavesOutWebhookEvent(this.endpoint, 'presentation.result');
  }

  /** The secret the API key names, or null for a stored value or no API key. */
  get secretRef(): string | null {
    return getApiKeySecretRef(this.endpoint?.auth as LooseAuth | undefined);
  }

  getAuthHeaderName(): string | null {
    return getApiKeyHeaderName(
      this.endpoint?.auth as { type?: string; config?: { headerName?: string } } | undefined
    );
  }

  async copyUrl(): Promise<void> {
    if (!this.endpoint) return;
    await copyToClipboard(
      this.snackBar,
      this.endpoint.url,
      'URL copied to clipboard',
      'Could not copy the URL'
    );
  }

  deleteEndpoint(): void {
    // Delete stays focusable while the delete runs (disabledInteractive).
    if (
      !this.endpoint ||
      this.deleting ||
      !confirm(
        `Delete webhook endpoint "${this.endpoint.name || this.endpoint.id}"? Its signing secret is discarded and its waiting events are not delivered; a new endpoint with this ID starts unsigned. This cannot be undone.`
      )
    ) {
      return;
    }
    this.deleting = true;
    this.webhookEndpointService
      .delete(this.endpoint.id)
      .then(() => {
        this.snackBar.open('Webhook endpoint deleted successfully', 'Close', { duration: 3000 });
        this.router.navigate(['../'], { relativeTo: this.route });
      })
      .catch((error) => {
        openErrorSnackBar(
          this.snackBar,
          this.changeError(error, 'Failed to delete webhook endpoint')
        );
        console.error('Delete error:', error);
      })
      .finally(() => (this.deleting = false));
  }

  get canDownloadConfig(): boolean {
    return this.configDocuments.canDownload('WebhookEndpoint');
  }

  /** True while the configuration document is being downloaded. */
  get downloadingConfig(): boolean {
    return (
      !!this.endpoint && this.configDocuments.isDownloading('WebhookEndpoint', this.endpoint.id)
    );
  }

  /**
   * Downloads the configuration as a document that the config folder and
   * configuration bundles import.
   */
  async downloadConfig(): Promise<void> {
    if (!this.endpoint) return;
    await this.configDocuments.downloadWithFeedback('WebhookEndpoint', this.endpoint.id);
  }
}
