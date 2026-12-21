import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { getApiErrorMessage } from '../../utils/error-message';
import {
  reasonLabel,
  STATUS_REVOKED,
  STATUS_SUSPENDED,
  STATUS_VALID,
  type CredentialStatusValue,
} from './credential-status';

/** Why the status is changed, stored with the change and shown in the audit log. */
export interface CredentialStatusChangeReason {
  reason?: string;
  comment?: string;
}

/** Longest comment the backend stores. */
const COMMENT_MAX_LENGTH = 500;

export interface CredentialStatusDialogData {
  status: CredentialStatusValue;
  credentialConfigurationId: string;
  /** Number of credentials whose status changes. */
  count: number;
  /** The reason codes the backend accepts (`STATUS_CHANGE_REASONS`). */
  reasons: readonly string[];
  /** Set when the configured codes could not be read and `reasons` are the defaults. */
  defaultReasons?: boolean;
  /** Set when the session belongs to a refresh grant that carries the claims. */
  refreshGrant?: boolean;
  /** Changes the status; the dialog stays open with the error when it fails. */
  submit: (why: CredentialStatusChangeReason) => Promise<void>;
}

/**
 * Confirms a credential status change, asks why and makes it. Closes with
 * `true` once the change succeeded; a failed change keeps the dialog open
 * with the reason, the comment and the error, so nothing has to be typed
 * again.
 */
@Component({
  selector: 'app-credential-status-dialog',
  standalone: true,
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    ReactiveFormsModule,
  ],
  template: `
    <h2 mat-dialog-title>{{ action }} {{ credentials }}?</h2>
    <mat-dialog-content>
      <p>
        Applies to {{ credentials }} of <strong>{{ data.credentialConfigurationId }}</strong>
        issued in this session. Verifiers see the change once the status list is published again.
      </p>
      @if (data.status === revoked) {
        <p><strong>Revocation is final:</strong> a revoked credential cannot be reinstated.</p>
      } @else if (data.status === suspended) {
        <p>A suspension can be lifted later.</p>
      }
      @if (data.refreshGrant && data.status === revoked) {
        <p>
          The wallet's refresh token stops working for good, for every credential of its refresh
          grant.
        </p>
      } @else if (data.refreshGrant && data.status === suspended) {
        <p>
          The wallet's refresh token stops working, for every credential of its refresh grant, while
          any credential of the grant is suspended.
        </p>
      }
      <mat-form-field appearance="outline" class="full-width">
        <mat-label>{{ reasonFieldLabel }}</mat-label>
        <mat-select [formControl]="reason">
          <mat-option [value]="''">No reason given</mat-option>
          @for (code of data.reasons; track code) {
            <mat-option [value]="code">{{ reasonLabel(code) }}</mat-option>
          }
        </mat-select>
        @if (data.defaultReasons) {
          <mat-hint role="alert"
            >The configured reasons could not be loaded; showing the defaults.</mat-hint
          >
        } @else {
          <mat-hint
            >Stored with the change and in the audit log, never in the status list.</mat-hint
          >
        }
      </mat-form-field>
      <mat-form-field appearance="outline" class="full-width">
        <mat-label>Comment (optional)</mat-label>
        <textarea
          matInput
          [formControl]="comment"
          rows="2"
          [maxlength]="commentMaxLength"
        ></textarea>
        <mat-hint align="end">{{ comment.value.length }} / {{ commentMaxLength }}</mat-hint>
      </mat-form-field>
      @if (error) {
        <p class="change-error" role="alert">{{ error }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" [disabled]="submitting" [mat-dialog-close]="false">
        Back
      </button>
      <button
        mat-raised-button
        [color]="data.status === revoked ? 'warn' : 'primary'"
        type="button"
        [disabled]="submitting"
        disabledInteractive
        (click)="confirm()"
      >
        {{ submitting ? 'Changing…' : action }}
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: './credential-status-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class CredentialStatusDialogComponent {
  readonly data = inject<CredentialStatusDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject<MatDialogRef<CredentialStatusDialogComponent, boolean>>(
    MatDialogRef,
    { optional: true }
  );
  private readonly changeDetector = inject(ChangeDetectorRef);
  readonly reasonLabel = reasonLabel;
  readonly commentMaxLength = COMMENT_MAX_LENGTH;
  readonly reason = new FormControl('', { nonNullable: true });
  readonly comment = new FormControl('', {
    nonNullable: true,
    validators: [Validators.maxLength(COMMENT_MAX_LENGTH)],
  });
  readonly revoked = STATUS_REVOKED;
  readonly suspended = STATUS_SUSPENDED;
  submitting = false;
  /** Why the last attempt failed. */
  error = '';

  /** The reason and comment the change is made with. */
  get result(): CredentialStatusChangeReason {
    const comment = this.comment.value.trim();
    return {
      ...(this.reason.value && { reason: this.reason.value }),
      ...(comment && { comment }),
    };
  }

  async confirm(): Promise<void> {
    // `disabledInteractive` keeps the button clickable while it looks disabled.
    if (this.submitting) return;
    this.submitting = true;
    this.error = '';
    // Escape and the backdrop do not close it while the change runs.
    if (this.dialogRef) this.dialogRef.disableClose = true;
    try {
      await this.data.submit(this.result);
      this.dialogRef?.close(true);
    } catch (error) {
      console.error('Error changing credential status:', error);
      this.error = getApiErrorMessage(error, 'The status could not be changed');
    } finally {
      this.submitting = false;
      if (this.dialogRef) this.dialogRef.disableClose = false;
      this.changeDetector.markForCheck();
    }
  }

  get reasonFieldLabel(): string {
    return this.data.status === STATUS_VALID ? 'Reason for reinstating' : 'Reason';
  }

  get action(): string {
    switch (this.data.status) {
      case STATUS_REVOKED:
        return 'Revoke';
      case STATUS_SUSPENDED:
        return 'Suspend';
      default:
        return 'Reinstate';
    }
  }

  get credentials(): string {
    return this.data.count === 1 ? '1 credential' : `${this.data.count} credentials`;
  }
}
