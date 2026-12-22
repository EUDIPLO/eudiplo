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
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, RouterModule } from '@angular/router';
import type {
  DeferredTransactionDetailDto,
  DeferredTransactionDto,
  SubjectBindingFieldRecordDto,
  SubjectBindingRecordDto,
} from '@eudiplo/sdk-core';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { RoleLockDirective } from '../../common/role-lock.directive';
import { JwtService, type Role } from '../../services/jwt.service';
import { SESSION_READER_ROLES } from '../../session-management/session-roles';
import { getApiErrorMessage } from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import {
  deciderLabel,
  DeferredIssuanceService,
  deferredStatusLabel,
  REJECTION_REASONS,
  type RejectionReason,
  rejectionReasonLabel,
} from '../deferred-issuance.service';
import { DocsLinkComponent } from '../../docs/docs-link.component';

/** What an approval led to, for the snackbar. */
function approvedMessage(result: DeferredTransactionDto): string {
  if (result.status === 'ready') return 'Approved: the credential was issued';
  if (result.status === 'pending') return 'Approved: waiting for the second approval';
  return `Approved; the transaction is now ${deferredStatusLabel(result).toLowerCase()}`;
}

/** Outcome and action of a subject-binding check, in words. */
function subjectBindingOutcome(binding: SubjectBindingRecordDto): string {
  const outcome = {
    match: 'The claims match the presented credential',
    mismatch: 'The claims differ from the presented credential',
    incomplete: 'Claims to compare are missing',
  }[binding.outcome];
  const action = {
    issue: 'issued',
    defer: 'held for review',
    reject: 'rejected',
  }[binding.action];
  return `${outcome}; ${action}`;
}

/** Result of one compared claim pair, in words. */
function subjectBindingFieldLabel(result: SubjectBindingFieldRecordDto['result']): string {
  return {
    match: 'Match',
    mismatch: 'Differs',
    missing_presented: 'Missing in the presented credential',
    missing_source: 'Missing in the claims',
  }[result];
}

/** Outcomes of the checks before deferral, in words. */
const CHECK_LABELS: {
  key: 'keyProof' | 'keyAttestation' | 'walletAttestation' | 'presentation';
  label: string;
}[] = [
  { key: 'keyProof', label: 'Key proof' },
  { key: 'keyAttestation', label: 'Key attestation' },
  { key: 'walletAttestation', label: 'Wallet attestation' },
  { key: 'presentation', label: 'Presentation (for example a PID)' },
];

/**
 * One deferred transaction: the data to be issued with its digest, the checks it passed and the
 * approvals given. An approver approves the digest shown, or rejects with a coded reason.
 */
const DATA_ENDED = 'The data is no longer valid, so the credential cannot be issued';

@Component({
  selector: 'app-deferred-show',
  imports: [
    DatePipe,

    FormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    MatSelectModule,
    MatTooltipModule,
    RouterModule,
    RoleLockDirective,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './deferred-show.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './deferred-show.component.scss',
})
export class DeferredShowComponent implements OnInit {
  /** Approving and rejecting needs issuance:approve; reading needs less. */
  readonly approveRoles: Role[] = ['issuance:approve'];
  readonly reasons = REJECTION_REASONS;
  readonly checkLabels = CHECK_LABELS;
  readonly subjectBindingOutcome = subjectBindingOutcome;
  readonly subjectBindingFieldLabel = subjectBindingFieldLabel;
  readonly statusLabel = deferredStatusLabel;
  readonly reasonLabel = rejectionReasonLabel;
  readonly deciderLabel = deciderLabel;

  transaction: DeferredTransactionDetailDto | undefined;
  loadError = '';
  /** The decision being sent; both actions wait for it. */
  deciding: 'approve' | 'reject' | undefined;
  rejectReason: RejectionReason | undefined;
  rejectText = '';
  /** Set when Reject was pressed without a reason. */
  reasonMissing = false;

  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;
  @ViewChild('reasonSelect', { read: ElementRef })
  private readonly reasonSelect?: ElementRef<HTMLElement>;
  private readonly injector = inject(Injector);

  constructor(
    private readonly deferred: DeferredIssuanceService,
    private readonly route: ActivatedRoute,
    private readonly snackBar: MatSnackBar,
    private readonly jwt: JwtService
  ) {}

  /** Filter and page of the list the user came from, for the Back link. */
  get listQuery(): Record<string, string> {
    return this.deferred.listQuery;
  }

  /** Whether the caller may approve and reject. */
  get canDecide(): boolean {
    return this.jwt.hasRole('issuance:approve');
  }

  /** Whether the caller may open the session, which needs a session reader role. */
  get canOpenSession(): boolean {
    return this.jwt.hasRole(SESSION_READER_ROLES);
  }

  /**
   * Whether the caller gave one of the approvals. The backend keys an approver as
   * `client:<client ID>` or `user:<subject>`; the caller's subject is one of the two.
   */
  get approvedByCaller(): boolean {
    const subject = this.jwt.getCaller()?.subject;
    if (!subject || !this.transaction) return false;
    return this.transaction.approvals.some(
      (approval) =>
        approval.approver === `client:${subject}` || approval.approver === `user:${subject}`
    );
  }

  /** "pid (transaction 1234…)", to name the request in confirmations. */
  private get requestName(): string {
    const transaction = this.transaction;
    return transaction
      ? `${transaction.credentialConfigurationId} (transaction ${transaction.transactionId})`
      : '';
  }

  /**
   * When the data stops being valid, as the backend applies it: rounded down to the hour, while
   * an end such as 23:59:59 counts as is.
   */
  get dataValidUntil(): number | undefined {
    const validUntil = this.transaction?.claimsValidUntil;
    if (!validUntil) return undefined;
    const seconds = Math.floor(new Date(validUntil).getTime() / 1000);
    return Math.min(seconds, Math.floor((seconds + 1) / 3600) * 3600) * 1000;
  }

  /** Whether the data stopped being valid; an approval would then fail the transaction. */
  get dataEnded(): boolean {
    const end = this.dataValidUntil;
    return end !== undefined && end <= Date.now();
  }

  /** Why the data card shows no claims. */
  get noDataText(): string {
    switch (this.transaction?.status) {
      case 'pending':
        return 'Your systems have not completed this transaction with claims yet. It can be approved once they have.';
      case 'failed':
        return 'The credential was not issued, so its data is no longer kept.';
      case 'expired':
        return 'The transaction expired; its data is no longer kept.';
      default:
        return 'The data is no longer kept once a transaction is decided.';
    }
  }

  ngOnInit(): void {
    void this.load();
  }

  private get transactionId(): string {
    return this.route.snapshot.paramMap.get('transactionId') ?? '';
  }

  async load(): Promise<void> {
    const retrying = this.loadError !== '';
    this.loadError = '';
    try {
      this.transaction = await this.deferred.get(this.transactionId);
      if (retrying) focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    } catch (error) {
      this.transaction = undefined;
      this.loadError = getApiErrorMessage(error, 'Failed to load the deferred transaction');
    }
  }

  /** Whether Reject applies: only a pending transaction can be decided. */
  get pending(): boolean {
    return this.transaction?.status === 'pending';
  }

  get claimsJson(): string {
    return JSON.stringify(this.transaction?.claims ?? {}, null, 2);
  }

  busyTooltip(action: 'approve' | 'reject'): string {
    if (action === 'approve' && this.approvedByCaller) {
      return 'You approved already; a second person has to approve';
    }
    if (action === 'approve' && this.dataEnded) {
      return DATA_ENDED;
    }
    if (!this.deciding) return '';
    if (this.deciding !== action) return 'Wait until the other decision has been sent';
    return action === 'approve' ? 'Approving…' : 'Rejecting…';
  }

  /** Says that the data ended, for a page or confirmation opened before that. */
  private refuseEndedData(): boolean {
    if (!this.dataEnded) return false;
    this.snackBar.open(DATA_ENDED, 'Close', { duration: 6000 });
    return true;
  }

  async approve(): Promise<void> {
    const transaction = this.transaction;
    if (
      !transaction?.awaitingApproval ||
      !transaction.datasetDigest ||
      this.deciding ||
      this.approvedByCaller ||
      this.refuseEndedData()
    ) {
      return;
    }
    const last = transaction.approvals.length + 1 >= transaction.approvalsRequired;
    if (
      !confirm(
        last
          ? `Approve the data of ${this.requestName}? The credential is issued and the wallet can fetch it.`
          : `Approve the data of ${this.requestName}? A second person has to approve it before it is issued.`
      )
    ) {
      return;
    }
    // The data can end while the confirmation is open.
    if (this.refuseEndedData()) return;
    this.deciding = 'approve';
    try {
      const result = await this.deferred.approve(
        transaction.transactionId,
        transaction.datasetDigest
      );
      this.snackBar.open(approvedMessage(result), 'Close', { duration: 4000 });
      await this.load();
      // Approve is gone once the transaction no longer waits: keep the focus on the page.
      focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    } catch (error) {
      openErrorSnackBar(this.snackBar, getApiErrorMessage(error, 'Failed to approve'));
      // A stale digest or a concurrent decision: show the current state.
      await this.load();
    } finally {
      this.deciding = undefined;
    }
  }

  async reject(): Promise<void> {
    const transaction = this.transaction;
    if (!transaction || !this.pending || this.deciding) return;
    if (!this.rejectReason) {
      this.reasonMissing = true;
      this.reasonSelect?.nativeElement.focus();
      return;
    }
    if (
      !confirm(
        `Reject ${this.requestName} as "${rejectionReasonLabel(this.rejectReason)}"? The wallet is told the credential will not be issued. This cannot be undone.`
      )
    ) {
      return;
    }
    this.deciding = 'reject';
    try {
      await this.deferred.reject(
        transaction.transactionId,
        this.rejectReason,
        this.rejectText.trim() || undefined
      );
      this.snackBar.open('Rejected', 'Close', { duration: 4000 });
      await this.load();
      focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    } catch (error) {
      openErrorSnackBar(this.snackBar, getApiErrorMessage(error, 'Failed to reject'));
      await this.load();
    } finally {
      this.deciding = undefined;
    }
  }
}
