import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule } from '@angular/router';
import { WebhookEndpointEntity } from '@eudiplo/sdk-core';
import { getApiKeyAuthType } from '../../common/auth-display.util';
import { BaseAsyncListComponent } from '../../common/base-async-list.component';
import { focusRowAfterRemoval } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { JwtService, type Role } from '../../services/jwt.service';
import { getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { WebhookEndpointService } from '../webhook-endpoint.service';
import { ItemRoutePipe } from '../../common/item-route.pipe';
import { RoleLockDirective } from '../../common/role-lock.directive';
import { SHARED_WRITE_ROLES } from '../../services/resource-roles';
import { rolesToChangeEndpoint } from '../webhook-endpoint-sides';
import { DocsLinkComponent } from '../../docs/docs-link.component';

@Component({
  selector: 'app-webhook-endpoint-list',
  imports: [
    ItemRoutePipe,
    MatTableModule,
    MatIconModule,
    MatButtonModule,
    MatCardModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    FormsModule,
    RouterModule,
    ConfigOwnershipDirective,
    RoleLockDirective,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './webhook-endpoint-list.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './webhook-endpoint-list.component.scss',
})
export class WebhookEndpointListComponent extends BaseAsyncListComponent<WebhookEndpointEntity> {
  /** Creating, changing and deleting it needs issuance:manage or presentation:manage; reading needs less. */
  readonly writeRoles = SHARED_WRITE_ROLES;

  protected readonly loadFailedMessage = 'Failed to load webhook endpoints';

  readonly displayedColumns = ['name', 'url', 'auth', 'actions'];

  /** IDs of the endpoints whose delete runs; their Delete waits for it. */
  readonly deleting = new Set<string>();
  /** IDs of the endpoints whose deliveries are paused, from their delivery state. */
  paused = new Set<string>();
  /** IDs of the endpoints whose delivery state could not be read; they say so instead of nothing. */
  deliveryUnknown = new Set<string>();
  /** Counts the list loads, so the delivery states of an earlier load change nothing. */
  private pausedGeneration = 0;
  /** Whether the caller may change webhook endpoints; read once instead of per row. */
  readonly canManage: boolean;
  private readonly hasRole: (role: Role) => boolean;

  /** Takes the focus after a delete removed the last row. */
  @ViewChild('listHeading') private readonly heading?: ElementRef<HTMLElement>;
  @ViewChild('table', { read: ElementRef }) private readonly table?: ElementRef<HTMLElement>;
  private readonly focusInjector = inject(Injector);

  constructor(
    private readonly webhookEndpointService: WebhookEndpointService,
    jwtService: JwtService
  ) {
    super();
    this.hasRole = (role) => jwtService.hasRole(role);
    this.canManage = jwtService.hasRole(SHARED_WRITE_ROLES);
  }

  /** The roles that allow changing this endpoint, which a recorded side narrows. */
  rolesToChange(endpoint: WebhookEndpointEntity): readonly Role[] {
    return rolesToChangeEndpoint(endpoint, this.hasRole);
  }

  get endpoints(): WebhookEndpointEntity[] {
    return this.items;
  }

  protected async fetchItems(): Promise<WebhookEndpointEntity[]> {
    const generation = ++this.pausedGeneration;
    const endpoints = await this.webhookEndpointService.getAll();
    void this.loadPaused(endpoints, generation);
    return endpoints;
  }

  /**
   * Marks the paused endpoints. The list shows without it, so an endpoint
   * whose delivery state could not be read is only left unmarked.
   */
  private async loadPaused(endpoints: WebhookEndpointEntity[], generation: number): Promise<void> {
    const results = await Promise.allSettled(
      endpoints.map(async (endpoint) => this.webhookEndpointService.getDelivery(endpoint.id))
    );
    if (generation !== this.pausedGeneration) return;
    const paused = new Set<string>();
    const unknown = new Set<string>();
    results.forEach((result, index) => {
      if (result.status === 'fulfilled' && result.value.pausedAt) {
        paused.add(endpoints[index].id);
      } else if (result.status === 'rejected') {
        unknown.add(endpoints[index].id);
        console.warn('Could not load the delivery state of a webhook endpoint:', result.reason);
      }
    });
    this.paused = paused;
    this.deliveryUnknown = unknown;
  }

  protected override searchTexts(endpoint: WebhookEndpointEntity): string[] {
    return [endpoint.id, endpoint.name, endpoint.description ?? '', endpoint.url];
  }

  protected override sortName(endpoint: WebhookEndpointEntity): string {
    return endpoint.name || endpoint.id;
  }

  /** Whether EUDIPLO sends an API key to the endpoint. */
  hasApiKey(endpoint: WebhookEndpointEntity): boolean {
    return getApiKeyAuthType(endpoint.auth as { type?: string }) !== 'None';
  }

  async deleteEndpoint(endpoint: WebhookEndpointEntity): Promise<void> {
    // Delete stays focusable while a delete runs (disabledInteractive).
    if (
      !this.canManage ||
      this.deleting.has(endpoint.id) ||
      !confirm(`Delete webhook endpoint "${endpoint.name || endpoint.id}"? This cannot be undone.`)
    ) {
      return;
    }

    this.deleting.add(endpoint.id);
    try {
      await this.webhookEndpointService.delete(endpoint.id);
      const index = this.shownItems.indexOf(endpoint);
      this.items = this.items.filter((item) => item.id !== endpoint.id);
      this.snackBar.open('Webhook endpoint deleted successfully', 'Close', { duration: 3000 });
      // The row with the focused Delete button is gone: focus the endpoint now in its place.
      focusRowAfterRemoval(
        this.focusInjector,
        () => [
          ...(this.table?.nativeElement.querySelectorAll<HTMLElement>('a.endpoint-link') ?? []),
        ],
        index,
        () => this.heading?.nativeElement
      );
    } catch (error) {
      console.error('Delete error:', error);
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, 'Failed to delete webhook endpoint')
      );
    } finally {
      this.deleting.delete(endpoint.id);
    }
  }
}
