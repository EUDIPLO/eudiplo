import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ApiKeyValueFieldsComponent } from '../../../common/api-key-value-fields.component';
import { ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { AttributeProviderService } from '../attribute-provider.service';
import { ApiKeyEndpointFormComponent } from '../../../common/api-key-endpoint-form';
import { LoadErrorComponent } from '../../../common/load-error.component';
import { ConfigOwnershipDirective } from '../../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../../config-portability/config-ownership-notice.component';
import { attributeProviderSchema } from '../../../utils/schemas';
import { DocsLinkComponent } from '../../../docs/docs-link.component';

@Component({
  selector: 'app-attribute-provider-create',
  imports: [
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatSnackBarModule,
    MatTooltipModule,
    MatDialogModule,
    ReactiveFormsModule,
    RouterModule,
    ConfigOwnershipDirective,
    ConfigOwnershipNoticeComponent,
    LoadErrorComponent,
    ApiKeyValueFieldsComponent,
    DocsLinkComponent,
  ],
  templateUrl: './attribute-provider-create.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './attribute-provider-create.component.scss',
})
export class AttributeProviderCreateComponent extends ApiKeyEndpointFormComponent {
  readonly secretField = 'AttributeProvider:auth.config.value' as const;
  protected readonly noun = 'attribute provider';
  protected readonly detailsTitle = 'Provider Details';
  protected readonly jsonTitle = 'Attribute Provider JSON';
  protected readonly jsonSchema = attributeProviderSchema;
  protected readonly resourceKind = 'AttributeProvider';

  constructor(
    service: AttributeProviderService,
    router: Router,
    route: ActivatedRoute,
    snackBar: MatSnackBar,
    dialog: MatDialog
  ) {
    super(service, router, route, snackBar, dialog);
  }
}
