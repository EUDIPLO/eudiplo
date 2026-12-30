import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  type OnDestroy,
  type OnInit,
  ViewChild,
} from '@angular/core';
import { UpperCasePipe } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import * as QRCode from 'qrcode';
import {
  Session,
  isDcApiAvailable,
  type DigitalCredentialResponse,
  type SessionOutcomeCredentialDto,
} from '@eudiplo/sdk-core';
import {
  CancelSessionDialogComponent,
  CancelSessionDialogData,
  CancelSessionDialogResult,
} from '../cancel-session-dialog/cancel-session-dialog.component';
import {
  isCancelConflict,
  isPresentationSession,
  isCancellable,
  SessionManagementService,
  type SessionLogEntry,
} from '../session-management.service';
import { sessionLogView, type SessionLogView } from './session-log-view';
import {
  FrontendConfigService,
  type SessionLogStore,
} from '../../services/frontend-config.service';
import { GrafanaLinkService } from '../../services/grafana-link.service';
import { ISSUANCE_READ_ROLES } from '../../services/resource-roles';
import { JwtService } from '../../services/jwt.service';
import { CredentialStatusCardComponent } from '../credential-status/credential-status-card.component';
import {
  CREDENTIAL_STATUS_CHANGER_ROLES,
  CREDENTIAL_STATUS_READER_ROLES,
  maySessionChange,
  sessionOfferRole,
} from '../session-roles';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { decodeJwt } from 'jose';
import {
  asSentence,
  getApiErrorMessage,
  getHttpErrorMessage,
  hasHttpStatus,
} from '../../utils/error-message';
import { openErrorSnackBar } from '../../utils/error-snackbar';
import { focusAfterRenderIfLost } from '../../common/focus-if-lost.util';
import { LoadErrorComponent } from '../../common/load-error.component';
import { copyToClipboard } from '../../utils/copy-to-clipboard';
import {
  isFinishedSession,
  isWalletInitiatedSession,
  sessionResult,
  sessionStatusClass,
  sessionStatusLabel,
  type SessionResultSummary,
} from '../session-outcome';
import { presentedCredentials, type PresentedCredential } from '../presented-claims';
import { deletionProtectionLabel } from '../session-delete-question';
import { DocsLinkComponent } from '../../docs/docs-link.component';
import { DOCS_PAGES, docsUrl } from '../../docs/docs-pages';

/** Added on both sides of the time range of a Grafana link. */
const GRAFANA_MARGIN_MS = 10 * 60_000;

@Component({
  selector: 'app-session-management-show',
  imports: [
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    RouterModule,
    MatTabsModule,
    MatProgressSpinnerModule,
    MatTooltipModule,
    UpperCasePipe,
    CredentialStatusCardComponent,
    LoadErrorComponent,
    DocsLinkComponent,
  ],
  templateUrl: './session-management-show.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './session-management-show.component.scss',
})
export class SessionManagementShowComponent implements OnInit, OnDestroy {
  session: Session | null = null;
  loading = false;
  /** Why the session could not be loaded; shown with a Retry instead of the page. */
  loadError = '';
  /** Stored log entries, each with the display form of its detail. */
  sessionLogs: { log: SessionLogEntry; view: SessionLogView }[] = [];
  readonly sessionLogsDocs = docsUrl(DOCS_PAGES.sessionLogs);
  /** Only when `loaded`, an empty list says that the session has no entries. */
  sessionLogsState: 'loading' | 'loaded' | 'failed' = 'loading';
  /** Why the logs could not be loaded, while the state is `failed`. */
  sessionLogsError = '';
  /** Which entries the backend stores; undefined when it does not report it. */
  sessionLogStore?: SessionLogStore;
  grafanaEnabled = false;

  // QR Code functionality
  qrCodeDataUrl: string | null = null;
  generatingQR = false;

  /**
   * Check if this session can be recreated as a new offer
   */
  canRecreateOffer(): boolean {
    if (!this.session || !this.jwtService.hasRole(sessionOfferRole(this.session))) return false;
    if (this.isIssuanceSession()) {
      return !!this.session.credentialPayload && !this.isWalletInitiated();
    }
    return !!this.session?.requestId;
  }

  /**
   * Whether a wallet can still use the offer or request: also after a refused
   * credential request, unless the offer was redeemed.
   */
  isOfferOpen(): boolean {
    if (!this.session || isFinishedSession(this.getSessionStatusValue(this.session))) return false;
    return !this.session.lastIssuanceError || (!this.session.consumed && !this.isWalletInitiated());
  }

  /** Whether the wallet started this issuance itself, so there is no offer to show. */
  isWalletInitiated(): boolean {
    return !!this.session && isWalletInitiatedSession(this.session);
  }

  /** The tooltip of Recreate Offer / Recreate Request. */
  recreateTooltip(): string {
    return this.isIssuanceSession()
      ? 'Create a new offer with the same parameters'
      : 'Create a new request with the same parameters';
  }

  /**
   * Navigate to the appropriate offer page to recreate the offer
   */
  recreateOffer(): void {
    if (this.isIssuanceSession() && this.session?.credentialPayload) {
      this.router.navigate(['/offer/issuance'], {
        state: { offerRequest: this.session.credentialPayload },
      });
    } else if (!this.isIssuanceSession() && this.session?.requestId) {
      this.router.navigate(['/offer/presentation'], {
        state: { presentationRequest: { requestId: this.session.requestId } },
      });
    }
  }

  // Status polling properties
  pollingInterval: any = null;
  readonly POLLING_INTERVAL_MS = 3000; // Poll every 3 seconds
  readonly MAX_POLLING_DURATION_MS = 300000; // Stop polling after 5 minutes
  pollingStartTime: number | null = null;
  /**
   * Set when polling stopped while the session was still pending, so the page says that what it
   * shows may be out of date and offers Refresh. Never set for a finished session.
   */
  updatesPaused = false;
  /**
   * With `updatesPaused`: polling stopped because the backend no longer returns the session
   * (404 or 403), not at its time limit.
   */
  sessionUnavailable = false;
  /** Why the last poll failed, as a sentence; empty while polls succeed. The indicator shows it. */
  pollFailure = '';
  /** True while Refresh reloads the session. */
  refreshing = false;
  offerUri: string | null = null;

  constructor(
    private sessionManagementService: SessionManagementService,
    private route: ActivatedRoute,
    private snackBar: MatSnackBar,
    private router: Router,
    private httpClient: HttpClient,
    public grafanaLinkService: GrafanaLinkService,
    private dialog: MatDialog,
    private jwtService: JwtService,
    private readonly injector: Injector,
    private readonly frontendConfigService: FrontendConfigService
  ) {}

  /** Credential status is issuer data, like on the backend. */
  canReadCredentialStatus(): boolean {
    return this.isIssuanceSession() && this.jwtService.hasRole(CREDENTIAL_STATUS_READER_ROLES);
  }

  /** Revoking, suspending and reinstating needs credentials:status or issuance:manage. */
  canChangeCredentialStatus(): boolean {
    return this.jwtService.hasRole(CREDENTIAL_STATUS_CHANGER_ROLES);
  }

  /**
   * Whether the backend returns the session's offer or request: only to
   * callers that may cancel the session (see `maySessionChange`).
   */
  canSeeOffer(): boolean {
    return (
      !!this.session && maySessionChange((roles) => this.jwtService.hasRole(roles), this.session)
    );
  }

  cancelling = false;
  /** Takes the focus when Cancel goes away with the session it cancelled. */
  @ViewChild('pageHeading') private readonly pageHeading?: ElementRef<HTMLElement>;
  /** Takes the focus when Retry goes away with the error it was in. */
  @ViewChild('sessionLogsContent')
  private readonly sessionLogsContent?: ElementRef<HTMLElement>;

  /** Only offers and requests a wallet has neither redeemed nor finished can be cancelled. */
  canCancel(): boolean {
    return !!this.session && isCancellable(this.session) && this.canSeeOffer();
  }

  get cancelLabel(): string {
    if (this.isWalletInitiated()) return 'Cancel Issuance';
    return this.isIssuanceSession() ? 'Cancel Offer' : 'Cancel Request';
  }

  /** Cancel stays focusable while the cancellation runs, so its tooltip says why it waits. */
  get cancelTooltip(): string {
    if (this.isWalletInitiated()) {
      return this.cancelling
        ? 'Cancelling this issuance…'
        : 'Cancel this issuance, so the wallet can no longer complete it';
    }
    if (this.isIssuanceSession()) {
      return this.cancelling
        ? 'Cancelling this offer…'
        : 'Cancel this offer, so a wallet can no longer use it';
    }
    return this.cancelling
      ? 'Cancelling this request…'
      : 'Cancel this request, so a wallet can no longer answer it';
  }

  cancelSession(): void {
    const session = this.session;
    // `disabledInteractive` keeps Cancel clickable while it looks disabled.
    if (!session || !this.canCancel() || this.cancelling) return;

    this.dialog
      .open<CancelSessionDialogComponent, CancelSessionDialogData, CancelSessionDialogResult>(
        CancelSessionDialogComponent,
        {
          data: isPresentationSession(session)
            ? { offers: 0, requests: 1 }
            : isWalletInitiatedSession(session)
              ? { offers: 1, requests: 0, walletInitiated: true }
              : { offers: 1, requests: 0 },
          width: '480px',
        }
      )
      .afterClosed()
      .subscribe(async (result) => {
        if (!result) return;
        this.cancelling = true;
        try {
          await this.sessionManagementService.cancelSession(session.id, result.reason);
          this.stopPolling();
          // Cancelled, but the page still shows the session as pending: offer Refresh.
          if (!(await this.loadSession(session.id))) this.updatesPaused = true;
          void this.loadSessionLogs(session.id);
          this.snackBar.open(
            isPresentationSession(session)
              ? 'Request cancelled'
              : isWalletInitiatedSession(session)
                ? 'Issuance cancelled'
                : 'Offer cancelled',
            'Close',
            { duration: 3000 }
          );
        } catch (error) {
          console.error('Error cancelling session:', error);
          openErrorSnackBar(this.snackBar, this.cancelErrorMessage(error), 'Close', {
            panelClass: ['error-snackbar'],
          });
          await this.loadSession(session.id);
        } finally {
          this.cancelling = false;
          // A session that is no longer pending offers no Cancel.
          focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
        }
      });
  }

  private cancelErrorMessage(error: unknown): string {
    return isCancelConflict(error)
      ? 'The session could not be cancelled, it is no longer pending'
      : getApiErrorMessage(error, 'The session could not be cancelled');
  }

  /** True while Stop refresh grant waits for the backend. */
  stoppingRefreshGrant = false;
  /**
   * The grant this page stopped. The session keeps naming its grant after that, and the
   * backend tells no stopped grant from a running one, so only this page knows.
   */
  stoppedRefreshGrantId: string | null = null;
  /** Takes the focus when Stop refresh grant goes away with the grant it stopped. */
  @ViewChild('refreshGrantStoppedNote')
  private readonly refreshGrantStoppedNote?: ElementRef<HTMLElement>;

  /**
   * A grant whose refresh token carries the claims (`refreshTokenClaims: "token"`) can be
   * stopped by callers who change credential status, like the backend checks.
   */
  canStopRefreshGrant(): boolean {
    return (
      !!this.session?.refreshGrantId &&
      this.isIssuanceSession() &&
      this.canChangeCredentialStatus() &&
      !this.refreshGrantStopped()
    );
  }

  refreshGrantStopped(): boolean {
    return (
      !!this.session?.refreshGrantId && this.stoppedRefreshGrantId === this.session.refreshGrantId
    );
  }

  /** Stop refresh grant stays focusable while it runs, so its tooltip says why it waits. */
  get stopRefreshGrantTooltip(): string {
    return this.stoppingRefreshGrant
      ? 'Stopping the refresh grant…'
      : "Stop the wallet's refresh token, without changing a credential status";
  }

  async stopRefreshGrant(): Promise<void> {
    const session = this.session;
    // `disabledInteractive` keeps the button clickable while it looks disabled.
    if (!session?.refreshGrantId || !this.canStopRefreshGrant() || this.stoppingRefreshGrant) {
      return;
    }
    const grantId = session.refreshGrantId;
    if (
      !confirm(
        `Stop the refresh grant ${grantId} of this session? The wallet's refresh token is ` +
          'refused from now on, so the wallet can no longer renew its credentials with it. ' +
          'Credentials already issued keep their status. This cannot be undone.'
      )
    ) {
      return;
    }
    this.stoppingRefreshGrant = true;
    try {
      await this.sessionManagementService.stopRefreshGrant(session.id);
      this.stoppedRefreshGrantId = grantId;
      this.snackBar.open('Refresh grant stopped', 'Close', { duration: 3000 });
    } catch (error) {
      console.error('Error stopping refresh grant:', error);
      openErrorSnackBar(
        this.snackBar,
        getApiErrorMessage(error, 'The refresh grant could not be stopped')
      );
    } finally {
      this.stoppingRefreshGrant = false;
      // A stopped grant offers no Stop refresh grant.
      focusAfterRenderIfLost(
        this.injector,
        () => this.refreshGrantStoppedNote?.nativeElement ?? this.pageHeading?.nativeElement
      );
    }
  }

  async ngOnInit(): Promise<void> {
    await this.open();
    void this.grafanaLinkService.getConfig().then(() => {
      this.grafanaEnabled = this.grafanaLinkService.isEnabled();
    });
  }

  /**
   * Loads the session with its logs and polls it while it is pending. Also
   * the Retry of the load-error card.
   */
  async open(): Promise<void> {
    // A second click on Retry waits for the load already running.
    if (this.loading) return;
    const sessionId = this.route.snapshot.params['id'];
    const retrying = this.loadError !== '';
    this.loadError = '';
    await this.loadSession(sessionId);
    if (!this.session) return;
    // The retry removed the error card with its focused Retry button.
    if (retrying) focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    void this.loadSessionLogs(sessionId);
    // A finished session does not change any more.
    if (!isFinishedSession(this.getSessionStatusValue(this.session))) {
      this.startPolling(sessionId);
    }
  }

  ngOnDestroy(): void {
    this.stopPolling();
  }

  /** Loads the session; false when the load failed, which keeps what the page shows. */
  async loadSession(sessionId: string): Promise<boolean> {
    this.loading = true;
    try {
      this.session = await this.sessionManagementService.getSession(sessionId);
      void this.generateQRCode(this.session.offerUrl || this.session.requestUrl!);
      if (isFinishedSession(this.getSessionStatusValue(this.session))) this.stopFollowing();
      return true;
    } catch (error) {
      console.error('Error loading session:', error);
      const message = getApiErrorMessage(error, 'Failed to load session');
      // A failed refresh keeps the session on the page; a failed first load shows why.
      if (this.session) openErrorSnackBar(this.snackBar, message);
      else this.loadError = message;
      return false;
    } finally {
      this.loading = false;
    }
  }

  printJWT(jwt: string) {
    if (!jwt) return 'No JWT data available';

    try {
      // Decode and pretty-print the JWT payload
      const decodedPayload = decodeJwt(jwt);
      return JSON.stringify(decodedPayload, null, 2);
    } catch (error) {
      console.error('Error decoding JWT:', error);
      return `Error decoding JWT: ${error instanceof Error ? error.message : 'Unknown error'}`;
    }
  }

  getStatusDisplayText(status: any): string {
    if (!status) return 'Unknown';
    if (typeof status === 'string') return sessionStatusLabel(status);
    if (typeof status === 'object') {
      return Object.entries(status)
        .map(([key, value]) => `${key}: ${value}`)
        .join(', ');
    }
    return JSON.stringify(status);
  }

  /** How the session ended or its last refused credential request, else null. */
  result(): SessionResultSummary | null {
    return this.session ? sessionResult(this.session) : null;
  }

  private presentedFor: unknown = undefined;
  private presentedCache: PresentedCredential[] = [];

  /** The claims in the result of a completed presentation, one entry per presented credential. */
  presented(): PresentedCredential[] {
    const credentials = this.session?.status === 'completed' ? this.session.credentials : null;
    if (credentials !== this.presentedFor) {
      this.presentedFor = credentials;
      this.presentedCache = presentedCredentials(credentials);
    }
    return this.presentedCache;
  }

  /** The verification result of the credential presented for a query. */
  outcomeCredential(queryId: string): SessionOutcomeCredentialDto | null {
    return this.session?.outcome?.credentials?.find((c) => c.id === queryId) ?? null;
  }

  /** The trusted entity that matched the credential of a query, when verification recorded it. */
  trustedIssuer(queryId: string): string | null {
    return this.outcomeCredential(queryId)?.trust?.matchedIssuer ?? null;
  }

  /** Per-credential results explain a failure; on success only their warnings matter. */
  showCredentialResults(result: SessionResultSummary): boolean {
    return result.tone === 'success'
      ? result.credentials.some((c) => (c.warnings?.length ?? 0) > 0)
      : result.credentials.length > 0;
  }

  /** Session list filter for other sessions that failed with the same code. */
  failureCodeParams(code: string): Record<string, string> {
    return { status: 'failed', failureCode: code };
  }

  /** The presentation or credential configurations the session was created for. */
  configurationIds(): string[] {
    if (!this.session) return [];
    if (!this.isIssuanceSession()) return this.session.requestId ? [this.session.requestId] : [];
    const offered = this.session.credentialConfigurationIds;
    // A session the wallet started has no offered configurations, only requested ones.
    return (
      (offered?.length ? offered : undefined) ??
      this.session.requestedConfigurationIds ??
      this.session.credentialPayload?.credentialConfigurationIds ??
      []
    );
  }

  /**
   * The issuance policy that applied to each credential configuration of the session, with the
   * version and OID the session recorded.
   */
  issuancePolicies(): NonNullable<Session['issuancePolicies']> {
    return this.session?.issuancePolicies ?? [];
  }

  /** The version of each credential configuration the session was issued under. */
  credentialConfigVersions(): NonNullable<Session['credentialConfigVersions']> {
    return this.session?.credentialConfigVersions ?? [];
  }

  /**
   * Policies and credential configs open with issuance:read; without it the ID is shown as text.
   */
  canReadIssuancePolicies(): boolean {
    return this.jwtService.hasRole(ISSUANCE_READ_ROLES);
  }

  async getDcApiCall() {
    if (!this.session?.requestObject) {
      this.snackBar.open('No request object available for DC API', 'Close', { duration: 3000 });
      return;
    }

    if (!isDcApiAvailable()) {
      this.snackBar.open('Digital Credentials API not available in this browser', 'Close', {
        duration: 3000,
      });
      return;
    }

    try {
      // Call the Digital Credentials API
      const credential = (await navigator.credentials.get({
        mediation: 'required',
        digital: {
          requests: [
            {
              protocol: 'openid4vp-v1-signed',
              data: { request: this.session.requestObject },
            },
          ],
        },
      } as CredentialRequestOptions)) as DigitalCredentialResponse | null;

      if (!credential) {
        throw new Error('No response from Digital Credentials API');
      }

      if (credential.data?.error) {
        console.error('Wallet protocol error:', credential.data.error);
        throw new Error(
          `${credential.data.error}${credential.data.error_description ? `: ${credential.data.error_description}` : ''}`
        );
      }

      // Extract response_uri from the request object and submit
      const responseUri = decodeJwt<{ response_uri?: string }>(
        this.session.requestObject
      ).response_uri;

      if (!responseUri) {
        throw new Error('No response_uri found in request object');
      }

      await firstValueFrom(
        this.httpClient.post(responseUri, { ...credential.data, sendResponse: true })
      );

      this.snackBar.open('Presentation submitted successfully!', 'Close', { duration: 3000 });

      // Refresh the session to show updated status
      await this.loadSession(this.session.id);
    } catch (error) {
      console.error('DC API error:', error);
      openErrorSnackBar(this.snackBar, dcApiErrorMessage(error));
      // A rejected response ends the session; its status says why.
      if (error instanceof HttpErrorResponse && error.status === 400) {
        await this.loadSession(this.session.id);
      }
    }
  }

  /**
   * Check if the Digital Credentials API is available
   */
  isDcApiAvailable(): boolean {
    return isDcApiAvailable();
  }

  readonly statusClass = sessionStatusClass;
  /** "Legal hold" or "Issuance record kept" when the backend refuses to delete the session. */
  readonly protectionLabel = deletionProtectionLabel;

  formatDate(dateString: string): string {
    if (!dateString) return 'N/A';
    const date = new Date(dateString);
    return date.toLocaleString();
  }

  formatJson(obj: any): string {
    if (!obj) return 'N/A';
    return JSON.stringify(obj, null, 2);
  }

  /** Copies a value the page shows as it is, so it can be copied by hand. */
  async copyValue(text: string): Promise<void> {
    await copyToClipboard(
      this.snackBar,
      text,
      'Copied to clipboard',
      'Could not copy to the clipboard. Select the value on the page and copy it by hand.'
    );
  }

  /** The tab shows the decoded request, not the request object this copies. */
  async copyRequestObject(requestObject: unknown): Promise<void> {
    await copyToClipboard(
      this.snackBar,
      this.formatJson(requestObject),
      'Copied to clipboard',
      'Could not copy the presentation request'
    );
  }

  // QR Code functionality
  async generateQRCode(uri: string): Promise<void> {
    if (!uri) return;

    this.offerUri = uri;

    this.generatingQR = true;
    try {
      this.qrCodeDataUrl = await QRCode.toDataURL(uri, {
        width: 256,
        margin: 2,
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      });
    } catch (error) {
      console.error('Error generating QR code:', error);
      this.qrCodeDataUrl = null;
      this.snackBar.open('Failed to generate QR code', 'Close', {
        duration: 3000,
      });
    } finally {
      this.generatingQR = false;
    }
  }

  // Status polling functionality
  startPolling(sessionId: string): void {
    this.stopPolling();
    this.pollingStartTime = Date.now();
    this.updatesPaused = false;
    this.sessionUnavailable = false;
    this.pollFailure = '';

    // Set up interval
    this.pollingInterval = setInterval(() => {
      const elapsed = Date.now() - (this.pollingStartTime || 0);

      if (elapsed >= this.MAX_POLLING_DURATION_MS) {
        this.stopPolling();
        // The session may still change; the page says it no longer follows it.
        this.updatesPaused = true;
        return;
      }

      void this.fetchSessionStatus(sessionId);
    }, this.POLLING_INTERVAL_MS);
  }

  stopPolling(): void {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
      this.pollingStartTime = null;
    }
  }

  /** A finished session does not change any more: no polls, and nothing is out of date. */
  private stopFollowing(): void {
    this.stopPolling();
    this.updatesPaused = false;
    this.sessionUnavailable = false;
    this.pollFailure = '';
  }

  async fetchSessionStatus(sessionId: string): Promise<void> {
    try {
      const updatedSession = await this.sessionManagementService.getSession(sessionId);
      const currentStatus = this.getSessionStatusValue(updatedSession);

      this.session = updatedSession;
      this.pollFailure = '';
      void this.loadSessionLogs(sessionId);

      // The result card says how the session ended; its live region announces it.
      if (isFinishedSession(currentStatus)) {
        this.stopFollowing();
      }
    } catch (error) {
      console.error('Error fetching session status:', error);
      if (!this.isPolling()) return;
      if (hasHttpStatus(error, 404) || hasHttpStatus(error, 403)) {
        // The session was deleted or is no longer the caller's: another poll says the same.
        this.stopPolling();
        this.pollFailure = '';
        this.updatesPaused = true;
        this.sessionUnavailable = true;
        return;
      }
      // The indicator says so instead of "Live updates"; the next poll tries again.
      this.pollFailure = asSentence(getApiErrorMessage(error, 'Updates failing'));
    }
  }

  /**
   * Reloads the session after updates paused, and follows it again while it is pending. A failed
   * reload says why in a snackbar and leaves the page paused, with Refresh to try again.
   */
  async refreshSession(): Promise<void> {
    const sessionId = this.session?.id;
    // `disabledInteractive` keeps Refresh clickable while it waits.
    if (!sessionId || this.refreshing) return;
    this.refreshing = true;
    try {
      if (!(await this.loadSession(sessionId)) || !this.session) return;
      void this.loadSessionLogs(sessionId);
      // A finished session is no longer paused: `loadSession` saw to that.
      if (!isFinishedSession(this.getSessionStatusValue(this.session))) {
        this.startPolling(sessionId);
      }
    } finally {
      this.refreshing = false;
      // After a reload, Refresh left with the paused notice; after a failed one it keeps the focus.
      focusAfterRenderIfLost(this.injector, () => this.pageHeading?.nativeElement);
    }
  }

  getSessionStatusValue(session: Session): string {
    // Extract status from the session.status object or return a default
    if (typeof session.status === 'object' && session.status !== null) {
      const statusObj = session.status as any;
      if (
        statusObj.status &&
        ['active', 'completed', 'expired', 'failed', 'cancelled'].includes(statusObj.status)
      ) {
        return statusObj.status;
      }
      if (
        statusObj.state &&
        ['active', 'completed', 'expired', 'failed', 'cancelled'].includes(statusObj.state)
      ) {
        return statusObj.state;
      }
    } else if (
      typeof session.status === 'string' &&
      ['active', 'completed', 'expired', 'failed', 'cancelled'].includes(session.status)
    ) {
      return session.status;
    }
    return 'active';
  }

  isPolling(): boolean {
    return this.pollingInterval !== null;
  }

  // Helper to check if this is an issuance session that might have a QR code
  isIssuanceSession(): boolean {
    return !isPresentationSession(this.session);
  }

  // Get the offer URI if available in session data
  getOfferUri(): string | null {
    if (!this.session || this.session.status !== 'active') return null;
    return this.offerUri;
  }

  /** Returns whether the logs were loaded. */
  async loadSessionLogs(sessionId: string): Promise<boolean> {
    try {
      const logs = await this.sessionManagementService.getSessionLogs(sessionId);
      if (logs.length === 0) {
        // Says why there are none.
        this.sessionLogStore = (await this.frontendConfigService.getConfig())?.sessionLogStore;
      }
      const content = this.sessionLogsContent?.nativeElement;
      if (this.sessionLogsState === 'failed' && content?.contains(document.activeElement)) {
        // An update brought the logs while the focus was on Retry, which goes away.
        focusAfterRenderIfLost(this.injector, () => content);
      }
      this.sessionLogs = logs.map((log) => ({ log, view: sessionLogView(log) }));
      this.sessionLogsState = 'loaded';
      return true;
    } catch (error) {
      console.error('Error loading session logs:', error);
      // A failed refresh keeps the entries on the page; the next one tries again.
      if (this.sessionLogsState !== 'loaded') {
        this.sessionLogsError = getApiErrorMessage(error, 'Failed to load the session logs');
        this.sessionLogsState = 'failed';
      }
      return false;
    }
  }

  /** Loads the logs again after a failure, then continues from the tab's content. */
  async retrySessionLogs(sessionId: string): Promise<void> {
    this.sessionLogsState = 'loading';
    if (await this.loadSessionLogs(sessionId)) {
      focusAfterRenderIfLost(this.injector, () => this.sessionLogsContent?.nativeElement);
    }
  }

  getLogLevelClass(level: string): string {
    switch (level) {
      case 'error':
        return 'log-error';
      case 'warn':
        return 'log-warn';
      default:
        return 'log-info';
    }
  }

  openGrafanaLogs(): void {
    if (!this.session) return;
    const url = this.grafanaLinkService.buildSessionLogsUrl(this.session.id, this.sessionStart());
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  }

  openGrafanaTraces(): void {
    if (!this.session) return;
    const url = this.grafanaLinkService.buildSessionTracesUrl(
      this.session.id,
      this.sessionStart(),
      this.sessionEnd()
    );
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  }

  openGrafanaTrace(traceId: string, loggedAt: string): void {
    const time = new Date(loggedAt).getTime();
    const url = this.grafanaLinkService.buildTraceUrl(
      traceId,
      new Date(time - GRAFANA_MARGIN_MS),
      new Date(time + GRAFANA_MARGIN_MS)
    );
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  }

  /** The request that created the session started before `createdAt`. */
  private sessionStart(): Date | undefined {
    return this.session?.createdAt
      ? new Date(new Date(this.session.createdAt).getTime() - GRAFANA_MARGIN_MS)
      : undefined;
  }

  /**
   * Undefined while the session can still change. Tempo refuses to search long time ranges, so
   * the range of a finished session must not grow until today.
   */
  private sessionEnd(): Date | undefined {
    if (!this.session?.updatedAt || !isFinishedSession(this.getSessionStatusValue(this.session))) {
      return undefined;
    }
    return new Date(new Date(this.session.updatedAt).getTime() + GRAFANA_MARGIN_MS);
  }
}

/**
 * Message for a failed Digital Credentials API presentation. When the verifier
 * rejects the wallet's response, it answers 400 with no message, or with a
 * redirect URI whose `error_description` says why.
 */
function dcApiErrorMessage(error: unknown): string {
  if (error instanceof HttpErrorResponse && error.status === 400) {
    const body = error.error as { redirect_uri?: unknown; message?: unknown } | null;
    const description =
      typeof body?.redirect_uri === 'string' ? errorDescription(body.redirect_uri) : null;
    if (description) return `The verifier rejected the presentation: ${description}`;
    if (typeof body?.message !== 'string') {
      return 'The verifier rejected the presentation; the session result shows why.';
    }
  }
  return getHttpErrorMessage(error, 'DC API error');
}

function errorDescription(redirectUri: string): string | null {
  try {
    return new URL(redirectUri, window.location.href).searchParams.get('error_description');
  } catch {
    return null;
  }
}
