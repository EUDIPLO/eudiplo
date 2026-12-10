import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule } from '@angular/router';
import { BaseAsyncListComponent } from '../../common/base-async-list.component';
import { ItemRoutePipe } from '../../common/item-route.pipe';
import { LoadErrorComponent } from '../../common/load-error.component';
import { RoleLockDirective } from '../../common/role-lock.directive';
import { getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import {
  SECRET_USE_NOTICE,
  secretDeleteConfirmation,
  secretFieldLabel,
  secretFieldText,
  secretInUseMessage,
  SOURCE_LABELS,
  type Secret,
} from '../secret-form';
import { SECRET_ROLES, SecretService } from '../secret.service';
import { DocsLinkComponent } from '../../docs/docs-link.component';

@Component({
  selector: 'app-secret-list',
  imports: [
    ConfigOwnershipDirective,
    RoleLockDirective,
    ItemRoutePipe,
    MatTableModule,
    MatCardModule,
    MatIconModule,
    MatButtonModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    FormsModule,
    RouterModule,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './secret-list.component.html',
  styleUrl: './secret-list.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class SecretListComponent extends BaseAsyncListComponent<Secret> {
  readonly writeRoles = SECRET_ROLES;
  /** A field that cannot name a secret yet says so in its badge. */
  readonly fieldText = secretFieldText;
  readonly useNotice = SECRET_USE_NOTICE;

  protected readonly loadFailedMessage = 'Failed to load secrets';

  readonly displayedColumns = ['id', 'source', 'uses', 'destinations', 'actions'];

  private readonly service = inject(SecretService);

  get secrets(): Secret[] {
    return this.items;
  }

  protected override searchTexts(secret: Secret): string[] {
    return [
      secret.id,
      secret.description ?? '',
      SOURCE_LABELS[secret.source.type],
      ...secret.uses.map(secretFieldLabel),
      ...(secret.destinations ?? []),
    ];
  }

  protected override sortName(secret: Secret): string {
    return secret.id;
  }

  sourceLabel(secret: Secret): string {
    return SOURCE_LABELS[secret.source.type];
  }

  protected fetchItems(): Promise<Secret[]> {
    return this.service.getAll();
  }

  /** The secret whose use is looked up before its delete is asked; its Delete waits for it. */
  checkingId?: string;

  /** Tooltip of a row's Delete: what it does, or what it waits for. */
  deleteSecretTooltip(id: string): string {
    if (this.checkingId === id) return 'Checking what names the secret…';
    if (this.checkingId !== undefined) return 'Wait until the other delete has finished';
    return this.deleteTooltip(id, 'Delete secret', 'Deleting the secret…');
  }

  /**
   * Deletes a secret that nothing names. The list has no `usedBy`, so the secret is loaded
   * first: the backend refuses to delete one in use, and the page says so instead of asking.
   */
  async deleteSecret(secret: Secret): Promise<boolean> {
    // Delete stays focusable while another one runs (disabledInteractive).
    if (this.deletingId !== undefined || this.checkingId !== undefined) return false;
    this.checkingId = secret.id;
    let usedBy: NonNullable<Secret['usedBy']>;
    try {
      usedBy = (await this.service.getById(secret.id)).usedBy ?? [];
    } catch (error) {
      console.error('Failed to delete secret:', error);
      openErrorSnackBar(this.snackBar, getApiErrorMessage(error, 'Failed to delete secret'));
      return false;
    } finally {
      this.checkingId = undefined;
    }
    if (usedBy.length) {
      openErrorSnackBar(this.snackBar, secretInUseMessage(secret.id, usedBy));
      return false;
    }
    return this.deleteItem({
      item: secret,
      id: secret.id,
      question: secretDeleteConfirmation(secret),
      request: () => this.service.delete(secret.id),
      deleted: 'Secret deleted',
      failed: 'Failed to delete secret',
    });
  }
}
