import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule } from '@angular/router';
import type { SecretResponseDto } from '@eudiplo/sdk-core';
import { BaseAsyncListComponent } from '../../common/base-async-list.component';
import { ItemRoutePipe } from '../../common/item-route.pipe';
import { LoadErrorComponent } from '../../common/load-error.component';
import { RoleLockDirective } from '../../common/role-lock.directive';
import {
  NOT_IN_USE_NOTICE,
  secretDeleteConfirmation,
  secretFieldLabel,
  SOURCE_LABELS,
} from '../secret-form';
import { SECRET_ROLES, SecretService } from '../secret.service';

@Component({
  selector: 'app-secret-list',
  imports: [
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
  ],
  templateUrl: './secret-list.component.html',
  styleUrl: './secret-list.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class SecretListComponent extends BaseAsyncListComponent<SecretResponseDto> {
  readonly writeRoles = SECRET_ROLES;
  readonly fieldLabel = secretFieldLabel;
  readonly notInUse = NOT_IN_USE_NOTICE;

  protected readonly loadFailedMessage = 'Failed to load secrets';

  readonly displayedColumns = ['id', 'source', 'uses', 'destinations', 'actions'];

  private readonly service = inject(SecretService);

  get secrets(): SecretResponseDto[] {
    return this.items;
  }

  protected override searchTexts(secret: SecretResponseDto): string[] {
    return [
      secret.id,
      secret.description ?? '',
      SOURCE_LABELS[secret.source.type],
      ...secret.uses.map(secretFieldLabel),
      ...(secret.destinations ?? []),
    ];
  }

  protected override sortName(secret: SecretResponseDto): string {
    return secret.id;
  }

  sourceLabel(secret: SecretResponseDto): string {
    return SOURCE_LABELS[secret.source.type];
  }

  protected fetchItems(): Promise<SecretResponseDto[]> {
    return this.service.getAll();
  }

  deleteSecret(secret: SecretResponseDto): Promise<boolean> {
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
