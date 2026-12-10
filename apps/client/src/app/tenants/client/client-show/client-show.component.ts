import {
  Component,
  OnInit,
  ChangeDetectionStrategy,
  DestroyRef,
  ElementRef,
  Injector,
  ViewChild,
  inject,
} from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import type { ClientEntity } from '@eudiplo/sdk-core';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';

import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../../config-portability/config-ownership-notice.component';
import { JwtService } from '../../../services/jwt.service';
import { roleChoices } from '../../../services/role-grants';
import { RoleLockNoticeComponent } from '../../../common/role-lock-notice.component';
import { focusAfterRenderIfLost } from '../../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../../common/load-error.component';
import { getApiErrorMessage } from '../../../utils/error-message';
import { ApiService } from '../../../core';
import { clientDeleteConfirmation } from '../client-delete-confirmation';
import { openErrorSnackBar } from '../../../utils/error-snackbar';
import { copyToClipboard } from '../../../utils/copy-to-clipboard';
import { ApiClientService } from '../api-client.service';
import { groupRoles, type RoleGroup, uniqueRoles } from '../../../services/role-groups';
import { SECRET_ROLES } from '../../../secrets/secret.service';
import { DocsLinkComponent } from '../../../docs/docs-link.component';

@Component({
  selector: 'app-client-show',
  imports: [
    MatSnackBarModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    RouterModule,
    MatProgressSpinnerModule,
    MatTooltipModule,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    RoleLockNoticeComponent,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './client-show.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './client-show.component.scss',
})
export class ClientShowComponent implements OnInit {
  client?: ClientEntity;
  /** True while the delete request runs and, once it succeeded, until the page is left; disables Edit and Delete. */
  deleting = false;
  /** Set when the client could not be loaded; the page then offers Retry instead of the client. */
  loadError = '';

  /** Takes the focus after a successful Retry, which removed the focused Retry button. */
  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;
  private readonly injector = inject(Injector);

  constructor(
    private readonly route: ActivatedRoute,
    private readonly snackBar: MatSnackBar,
    private readonly router: Router,
    private readonly jwtService: JwtService,
    private readonly apiService: ApiService,
    private readonly destroyRef: DestroyRef,
    private readonly clientService: ApiClientService
  ) {}

  /** Roles of the client that keep the signed-in caller from editing or deleting it */
  get unmanageableRoles(): string[] {
    return roleChoices(this.jwtService.getRoles(), this.client?.roles ?? []).unmanageable;
  }

  /** The client's roles by area. */
  get roleGroups(): RoleGroup[] {
    return groupRoles(this.client?.roles ?? []);
  }

  /** How many different roles the client has. */
  get roleCount(): number {
    return uniqueRoles(this.client?.roles).length;
  }

  /**
   * The configurations the client may use: `ids` null allows all of them, a
   * list only the listed ones, so an empty list allows none.
   */
  get restrictions(): { title: string; label: string; ids: string[] | null }[] {
    return [
      {
        title: 'Verification configs',
        label: 'verification configs',
        ids: this.client?.allowedPresentationConfigs ?? null,
      },
      {
        title: 'Credential configs',
        label: 'credential configs',
        ids: this.client?.allowedIssuanceConfigs ?? null,
      },
    ];
  }

  async copyId(): Promise<void> {
    if (!this.client) return;
    await copyToClipboard(
      this.snackBar,
      this.client.clientId,
      'Client ID copied to clipboard',
      'Could not copy the client ID'
    );
  }

  /** The ID of the secret of the tenant that is the client's secret, if it names one. */
  get namedSecret(): string | undefined {
    return this.client?.secret?.secretRef;
  }

  /** Whether the caller may open the page of the secret the client names. */
  get canOpenSecrets(): boolean {
    return this.jwtService.hasRole(SECRET_ROLES);
  }

  /** Whether the signed-in caller may edit or delete the client. */
  get canManage(): boolean {
    return this.unmanageableRoles.length === 0;
  }

  ngOnInit() {
    this.load();
  }

  /** Loads the client; on failure the page stays and says why, with Retry. */
  load(): void {
    const clientId = this.route.snapshot.paramMap.get('id')!;
    const retrying = this.loadError !== '';
    this.loadError = '';
    this.clientService.getById(clientId).then(
      (client) => {
        this.client = client;
        if (retrying) {
          focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
        }
      },
      (err) => {
        console.error('Error loading client:', err);
        this.loadError = getApiErrorMessage(err, 'Failed to load client');
      }
    );
  }

  async deleteClient(): Promise<void> {
    if (
      !this.client?.clientId ||
      this.deleting ||
      !confirm(clientDeleteConfirmation(this.client.clientId, this.apiService.getClientId()))
    ) {
      return;
    }
    const clientId = this.client.clientId;

    this.deleting = true;
    try {
      await this.clientService.delete(clientId);
    } catch (error) {
      this.deleting = false;
      console.error('Error deleting client:', error);
      openErrorSnackBar(this.snackBar, getApiErrorMessage(error, 'Failed to delete client'));
      return;
    }

    if (clientId === this.apiService.getClientId()) {
      // The deleted client can no longer renew this session.
      this.apiService.logout();
      this.snackBar.open('Client deleted. You have been signed out.', 'Close', { duration: 5000 });
      await this.router.navigate(['/login']);
      return;
    }
    this.snackBar.open('Client deleted successfully', 'Close', { duration: 3000 });
    // The user may have left the page while the request was running.
    if (!this.destroyRef.destroyed) {
      await this.router.navigate(['../'], { relativeTo: this.route });
    }
  }
}
