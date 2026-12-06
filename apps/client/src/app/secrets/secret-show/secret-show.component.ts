import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../config-portability/config-ownership-notice.component';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  type OnInit,
  ViewChild,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { confirmAndDelete } from '../../common/confirm-delete';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { RoleLockDirective } from '../../common/role-lock.directive';
import { JwtService } from '../../services/jwt.service';
import { getApiErrorMessage } from '../../utils/error-message';
import {
  SECRET_USE_NOTICE,
  secretDeleteConfirmation,
  secretFieldLabel,
  secretUsePage,
  SOURCE_LABELS,
  type Secret,
  type SecretUse,
} from '../secret-form';
import { SECRET_ROLES, SecretService } from '../secret.service';

@Component({
  selector: 'app-secret-show',
  imports: [
    ConfigOwnershipDirective,
    RoleLockDirective,
    DatePipe,
    MatIconModule,
    MatCardModule,
    MatButtonModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    RouterModule,
    LoadErrorComponent,
    ConfigOwnershipNoticeComponent,
  ],
  templateUrl: './secret-show.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './secret-show.component.scss',
})
export class SecretShowComponent implements OnInit {
  readonly writeRoles = SECRET_ROLES;
  readonly sourceLabels = SOURCE_LABELS;
  readonly fieldLabel = secretFieldLabel;
  readonly useNotice = SECRET_USE_NOTICE;

  secret: Secret | undefined;
  /**
   * The resources that name the secret, each with the link to its page when the caller has a
   * role that page's route needs; otherwise the entry shows as text.
   */
  usedBy: { use: SecretUse; link?: string[] }[] = [];
  /** Set when the secret could not be loaded, so the page is not left blank. */
  loadError = '';
  /** While the secret is deleted, so a second click does not delete it again. */
  deleting = false;

  @ViewChild('pageHeading', { read: ElementRef })
  private readonly pageHeading?: ElementRef<HTMLElement>;

  private readonly service = inject(SecretService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly snackBar = inject(MatSnackBar);
  private readonly injector = inject(Injector);
  private readonly jwtService = inject(JwtService);

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) return;
    // After a failed load, the Retry button that has the focus goes with the error card.
    const retry = !!this.loadError;
    this.loadError = '';
    this.service.getById(id).then(
      (secret) => {
        this.secret = secret;
        this.usedBy = (secret.usedBy ?? []).map((use) => {
          const page = secretUsePage(use);
          return page && this.jwtService.hasRole(page.roles) ? { use, link: page.link } : { use };
        });
        if (retry) focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
      },
      (error) => {
        console.error('Load error:', error);
        this.loadError = getApiErrorMessage(error, 'Failed to load secret');
      }
    );
  }

  /** Whether a resource names the secret, which keeps it from being deleted. */
  get inUse(): boolean {
    return this.usedBy.length > 0;
  }

  /** Why Delete cannot be used right now, for its tooltip. */
  get deleteBlockedReason(): string {
    if (this.deleting) return 'Deleting the secret…';
    return this.inUse ? 'In use. Change the entries under Used By first.' : '';
  }

  async deleteSecret(): Promise<void> {
    // Delete stays focusable while it cannot be used (disabledInteractive).
    const secret = this.secret;
    if (!secret || this.deleting || this.inUse) return;
    const deleted = await confirmAndDelete(this.snackBar, {
      question: secretDeleteConfirmation(secret),
      request: () => this.service.delete(secret.id),
      deleted: 'Secret deleted',
      failed: 'Failed to delete secret',
      busy: (busy) => (this.deleting = busy),
    });
    if (deleted) await this.router.navigate(['../'], { relativeTo: this.route });
  }
}
