import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterModule } from '@angular/router';
import { BaseAsyncListComponent } from '../../../common/base-async-list.component';
import { ItemRoutePipe } from '../../../common/item-route.pipe';
import { LoadErrorComponent } from '../../../common/load-error.component';
import { RoleLockDirective } from '../../../common/role-lock.directive';
import { ConfigDocumentService } from '../../../config-portability/config-document.service';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ISSUANCE_WRITE_ROLES } from '../../../services/resource-roles';
import { describeRules } from '../issuance-policy-rules';
import { type IssuancePolicy, IssuancePolicyService } from '../issuance-policy.service';
import { DocsLinkComponent } from '../../../docs/docs-link.component';

@Component({
  selector: 'app-issuance-policy-list',
  imports: [
    ItemRoutePipe,
    MatTableModule,
    MatIconModule,
    MatButtonModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    RouterModule,
    MatCardModule,
    FormsModule,
    ConfigOwnershipDirective,
    RoleLockDirective,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './issuance-policy-list.component.html',
  styleUrl: './issuance-policy-list.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class IssuancePolicyListComponent extends BaseAsyncListComponent<IssuancePolicy> {
  /** Creating, changing and deleting a policy needs issuance:manage; reading needs issuance:read. */
  readonly writeRoles = ISSUANCE_WRITE_ROLES;

  protected readonly loadFailedMessage = 'Failed to load issuance policies';

  readonly displayedColumns = ['id', 'oid', 'version', 'rules', 'actions'];

  constructor(
    private readonly service: IssuancePolicyService,
    protected readonly configDocuments: ConfigDocumentService
  ) {
    super();
  }

  get policies(): IssuancePolicy[] {
    return this.items;
  }

  protected fetchItems(): Promise<IssuancePolicy[]> {
    return this.service.getAll();
  }

  protected override searchTexts(policy: IssuancePolicy): string[] {
    return [policy.id, policy.description ?? '', policy.oid];
  }

  protected override sortName(policy: IssuancePolicy): string {
    return policy.description || policy.id;
  }

  /** How many rules the policy sets; a rule left out restricts nothing. */
  ruleCount(policy: IssuancePolicy): number {
    return describeRules(policy.rules).length;
  }

  async downloadConfig(policy: IssuancePolicy): Promise<void> {
    await this.configDocuments.downloadWithFeedback('IssuancePolicy', policy.id);
  }
}
