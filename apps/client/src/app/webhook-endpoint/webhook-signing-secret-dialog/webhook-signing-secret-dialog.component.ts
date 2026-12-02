import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { copyToClipboard } from '../../utils/copy-to-clipboard';

export interface WebhookSigningSecretDialogData {
  /** Name of the endpoint, or its ID. */
  endpoint: string;
  signingSecret: string;
}

/** Shows a new signing secret of a webhook endpoint once; the API never returns it again. */
@Component({
  selector: 'app-webhook-signing-secret-dialog',
  imports: [MatDialogModule, MatButtonModule, MatIconModule, MatTooltipModule],
  templateUrl: './webhook-signing-secret-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './webhook-signing-secret-dialog.component.scss',
})
export class WebhookSigningSecretDialogComponent {
  readonly data = inject<WebhookSigningSecretDialogData>(MAT_DIALOG_DATA);
  private readonly snackBar = inject(MatSnackBar);

  copySecret(): Promise<void> {
    return copyToClipboard(
      this.snackBar,
      this.data.signingSecret,
      'Signing secret copied to clipboard',
      'Could not copy the signing secret. Select it and copy it by hand.'
    );
  }
}
