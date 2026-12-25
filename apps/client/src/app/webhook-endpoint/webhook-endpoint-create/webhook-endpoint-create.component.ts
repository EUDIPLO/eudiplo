import { otherSideRefusal } from '../../common/other-side';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ApiKeyValueFieldsComponent } from '../../common/api-key-value-fields.component';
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
import { WebhookEndpointService } from '../webhook-endpoint.service';
import { ApiKeyEndpointFormComponent } from '../../common/api-key-endpoint-form';
import { LoadErrorComponent } from '../../common/load-error.component';
import { ConfigOwnershipDirective } from '../../config-portability/config-ownership.directive';
import { ConfigOwnershipNoticeComponent } from '../../config-portability/config-ownership-notice.component';
import { webhookEndpointSchema } from '../../utils/schemas';
import {
  DEFAULT_WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENT_OPTIONS,
  leavesOutWebhookEvent,
  leftOutDefaultEvents,
  webhookEventLabel,
} from '../webhook-events';
import { DocsLinkComponent } from '../../docs/docs-link.component';

@Component({
  selector: 'app-webhook-endpoint-create',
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
  templateUrl: './webhook-endpoint-create.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './webhook-endpoint-create.component.scss',
})
export class WebhookEndpointCreateComponent extends ApiKeyEndpointFormComponent {
  readonly secretField = 'WebhookEndpoint:auth.config.value' as const;
  protected readonly noun = 'webhook endpoint';

  /**
   * A webhook endpoint that a side the caller does not manage uses, or a new one under an ID
   * such a side still names.
   */
  protected override saveRefusal(error: unknown, failed: string): string | undefined {
    return this.create
      ? otherSideRefusal(
          error,
          failed,
          'a webhook endpoint with this ID',
          'creating it',
          'Or choose another ID.'
        )
      : otherSideRefusal(error, failed, 'this webhook endpoint');
  }
  protected readonly detailsTitle = 'Endpoint';
  protected readonly jsonTitle = 'Webhook Endpoint JSON';
  protected readonly jsonSchema = webhookEndpointSchema;
  protected override readonly choosesEvents = true;
  readonly eventOptions = WEBHOOK_EVENT_OPTIONS;
  readonly defaultEventLabels = DEFAULT_WEBHOOK_EVENT_LABELS;

  /** A selection without the presentation result also drops its redirect override. */
  get withoutPresentationResult(): boolean {
    return leavesOutWebhookEvent(
      { events: this.form.controls.events.value },
      'presentation.result'
    );
  }

  /** The default events the selection leaves out, by their labels; '' when none. */
  get leftOutDefaults(): string {
    return leftOutDefaultEvents(this.form.controls.events.value)
      .map((o) => o.label)
      .join(', ');
  }

  /** The closed select names the selected events by their labels only. */
  get selectedEventLabels(): string {
    return this.form.controls.events.value.map(webhookEventLabel).join(', ');
  }

  /** Where the back link and Cancel lead: the list, or the endpoint being edited. */
  get backLabel(): string {
    return this.create ? 'Webhook Endpoints' : this.loadedTitle || 'Webhook endpoint';
  }

  constructor(
    service: WebhookEndpointService,
    router: Router,
    route: ActivatedRoute,
    snackBar: MatSnackBar,
    dialog: MatDialog
  ) {
    super(service, router, route, snackBar, dialog);
  }
}
