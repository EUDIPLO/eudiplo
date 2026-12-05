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
import type { SecretResponseDto } from '@eudiplo/sdk-core';
import { confirmAndDelete } from '../../common/confirm-delete';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { RoleLockDirective } from '../../common/role-lock.directive';
import { getApiErrorMessage } from '../../utils/error-message';
import {
  NOT_IN_USE_NOTICE,
  secretDeleteConfirmation,
  secretFieldLabel,
  SOURCE_LABELS,
} from '../secret-form';
import { SECRET_ROLES, SecretService } from '../secret.service';

@Component({
  selector: 'app-secret-show',
  imports: [
    RoleLockDirective,
    DatePipe,
    MatIconModule,
    MatCardModule,
    MatButtonModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    RouterModule,
    LoadErrorComponent,
  ],
  templateUrl: './secret-show.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './secret-show.component.scss',
})
export class SecretShowComponent implements OnInit {
  readonly writeRoles = SECRET_ROLES;
  readonly sourceLabels = SOURCE_LABELS;
  readonly fieldLabel = secretFieldLabel;
  readonly notInUse = NOT_IN_USE_NOTICE;

  secret: SecretResponseDto | undefined;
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
        if (retry) focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
      },
      (error) => {
        console.error('Load error:', error);
        this.loadError = getApiErrorMessage(error, 'Failed to load secret');
      }
    );
  }

  async deleteSecret(): Promise<void> {
    // Delete stays focusable while a delete runs (disabledInteractive).
    const secret = this.secret;
    if (!secret || this.deleting) return;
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
