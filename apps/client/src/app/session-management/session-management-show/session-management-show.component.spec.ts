import { effectiveRoles } from '../../services/role-grants';
import { HttpErrorResponse } from '@angular/common/http';
import { ApplicationRef, Injector } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import type { Session } from '@eudiplo/sdk-core';
import { JwtService } from '../../services/jwt.service';
import { FrontendConfigService, type FrontendConfig } from '../../services/frontend-config.service';
import { GrafanaLinkService } from '../../services/grafana-link.service';
import { CredentialStatusCardComponent } from '../credential-status/credential-status-card.component';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { SessionManagementShowComponent } from './session-management-show.component';
import { SessionManagementService } from '../session-management.service';
import { expectAvailable, expectUnavailable } from '../../common/unavailable-action.testing';
import { findButton } from '../../common/settings-screen.testing';

describe('SessionManagementShowComponent', () => {
  let component: SessionManagementShowComponent;
  let fixture: ComponentFixture<SessionManagementShowComponent>;
  let roles: string[];

  const issuance = {
    id: 'issuance-1',
    status: 'active',
    consumed: false,
    credentialPayload: { credentialConfigurationIds: ['pid'] },
  } as unknown as Session;
  const presentation = {
    id: 'presentation-1',
    status: 'active',
    consumed: false,
    requestId: 'age-check',
  } as unknown as Session;

  beforeEach(async () => {
    roles = [];
    await TestBed.configureTestingModule({
      imports: [SessionManagementShowComponent],
      providers: [
        provideRouter([]),
        {
          provide: JwtService,
          useValue: {
            hasRole: (role: string | string[]) =>
              [role].flat().some((r) => effectiveRoles(roles).includes(r)),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SessionManagementShowComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => component.stopPolling());

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows the back link to the list while the session loads', () => {
    const element = fixture.nativeElement as HTMLElement;
    const back = element.querySelector<HTMLAnchorElement>('a.back-link')!;

    expect(component.session).toBeNull();
    expect(back.getAttribute('aria-label')).toBe('Back to Sessions');
    expect(back.getAttribute('href')).toBe('/');
    expect(element.querySelector('mat-spinner')?.getAttribute('aria-label')).toBe(
      'Loading session'
    );
  });

  it.each([
    ['active', 'status-active', 'Active'],
    ['completed', 'status-completed', 'Completed'],
    ['failed', 'status-failed', 'Failed'],
  ])('shows a %s session in the header with its status badge', (status, tone, label) => {
    roles = ['sessions:read'];
    component.session = {
      ...presentation,
      status,
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
    fixture.detectChanges();

    const hero: HTMLElement = fixture.nativeElement.querySelector('.hero');
    expect(hero.querySelector('h1')?.textContent?.trim()).toBe('Verification Session');
    const badge = hero.querySelector('.status-badge')!;
    expect(badge.classList).toContain(tone);
    expect(badge.textContent?.trim()).toBe(label);
    expect(hero.querySelector('.hero-description')?.textContent).toContain('age-check');
  });

  it('shows an issuance the wallet started with what it requested, not as an offer', () => {
    roles = ['issuance:offer', 'issuance:manage'];
    component.session = {
      ...issuance,
      credentialConfigurationIds: [],
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('.hero-description')?.textContent).toContain('pid');
    expect(page.textContent).toContain('Started by the wallet');
    expect(component.cancelLabel).toBe('Cancel Issuance');
    expect(component.cancelTooltip).not.toContain('offer');
    expect(page.querySelector('.qr-card')).toBeNull();
    expect(component.canRecreateOffer()).toBe(false);
  });

  it('shows an issuance the wallet started at the built-in server by its requested configuration', () => {
    roles = ['issuance:offer', 'issuance:manage'];
    component.session = {
      ...issuance,
      credentialConfigurationIds: null,
      credentialPayload: null,
      requestedConfigurationIds: ['loyalty'],
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('.hero-description')?.textContent).toContain('loyalty');
    expect(page.textContent).toContain('Started by the wallet');
    expect(component.cancelLabel).toBe('Cancel Issuance');
    expect(page.querySelector('.qr-card')).toBeNull();
  });

  it.each([
    { consumed: false, shown: true },
    { consumed: true, shown: false },
  ])(
    'shows the expiry of an issuance: $shown when redeemed is $consumed',
    ({ consumed, shown }) => {
      roles = ['issuance:offer', 'issuance:manage'];
      component.session = {
        ...issuance,
        consumed,
        expiresAt: '2026-10-16T07:06:22.000Z',
        createdAt: '2026-10-16T07:04:22.000Z',
        updatedAt: '2026-10-16T07:04:29.000Z',
        notifications: [],
      } as unknown as Session;
      fixture.detectChanges();

      const page = fixture.nativeElement as HTMLElement;
      expect(page.textContent?.includes('Valid until')).toBe(shown);
    }
  );

  it('keeps the live region for the result in the page before a result arrives', () => {
    roles = ['presentation:request'];
    component.session = {
      ...presentation,
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
    fixture.detectChanges();
    const region = (fixture.nativeElement as HTMLElement).querySelector('[aria-live="polite"]')!;
    expect(region).not.toBeNull();
    expect(region.querySelector('.result-card')).toBeNull();

    component.session = { ...component.session, status: 'cancelled' } as Session;
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[aria-live="polite"] .result-card')
    ).not.toBeNull();
  });

  it('shows sessions:read the credential status but no cancel, recreate or status change', () => {
    roles = ['sessions:read'];
    component.session = issuance;

    expect(component.canReadCredentialStatus()).toBe(true);
    expect(component.canChangeCredentialStatus()).toBe(false);
    expect(component.canCancel()).toBe(false);
    expect(component.canRecreateOffer()).toBe(false);
    expect(component.canSeeOffer()).toBe(false);
  });

  it('cancels and recreates only the sessions of the caller side', () => {
    roles = ['issuance:offer', 'sessions:read'];

    component.session = issuance;
    expect(component.canCancel()).toBe(true);
    expect(component.canRecreateOffer()).toBe(true);

    component.session = presentation;
    expect(component.canCancel()).toBe(false);
    expect(component.canRecreateOffer()).toBe(false);
    expect(component.canSeeOffer()).toBe(false);
    expect(component.canReadCredentialStatus()).toBe(false);
  });

  it('offers Recreate Offer to issuance:offer without issuance:manage, and none without issuance:offer', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    roles = ['sessions:read'];
    component.session = {
      ...issuance,
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
    fixture.detectChanges();
    const recreateButton = () =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Recreate Offer')
      );
    expect(recreateButton()).toBeUndefined();

    // New Issuance needs only issuance:offer.
    roles = ['issuance:offer'];
    fixture.detectChanges();
    const recreate = recreateButton()!;
    expect(recreate.getAttribute('aria-disabled')).not.toBe('true');
    expect(component.recreateTooltip()).toBe('Create a new offer with the same parameters');
    recreate.click();
    expect(navigate).toHaveBeenCalledWith(['/offer/issuance'], {
      state: { offerRequest: issuance.credentialPayload },
    });
  });

  it('keeps Recreate Request available for presentation:request alone', () => {
    roles = ['presentation:request'];
    component.session = presentation;

    expect(component.canRecreateOffer()).toBe(true);
  });

  describe('Cancel Offer', () => {
    let cancelSession: ReturnType<typeof vi.spyOn>;
    let getSession: ReturnType<typeof vi.spyOn>;
    let openDialog: ReturnType<typeof vi.spyOn>;

    function renderCancel(): HTMLButtonElement {
      roles = ['issuance:offer'];
      component.session = {
        ...issuance,
        createdAt: '2026-10-11T10:00:00.000Z',
        updatedAt: '2026-10-11T10:00:00.000Z',
        notifications: [],
      } as unknown as Session;
      fixture.detectChanges();
      return [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'),
      ].find((button) => button.textContent?.includes('Cancel Offer'))!;
    }

    beforeEach(() => {
      const sessions = TestBed.inject(SessionManagementService);
      cancelSession = vi.spyOn(sessions, 'cancelSession');
      getSession = vi.spyOn(sessions, 'getSession');
      vi.spyOn(sessions, 'getSessionLogs').mockResolvedValue([] as never);
      vi.spyOn(sessions, 'getCredentialStatus').mockResolvedValue([]);
      openDialog = vi.spyOn(TestBed.inject(MatDialog), 'open').mockReturnValue({
        afterClosed: () => of({ reason: 'sent to the wrong person' }),
      } as never);
    });

    afterEach(() => vi.restoreAllMocks());

    it('stays focusable while the offer is cancelled: a second click sends one request', async () => {
      cancelSession.mockReturnValue(new Promise(() => undefined));
      const cancel = renderCancel();
      expectAvailable(fixture, cancel, 'Cancel this offer, so a wallet can no longer use it');

      cancel.click();
      fixture.detectChanges();
      cancel.click();
      fixture.detectChanges();

      expect(openDialog).toHaveBeenCalledOnce();
      expect(openDialog).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ data: { offers: 1, requests: 0 } })
      );
      expect(cancelSession).toHaveBeenCalledOnce();
      expectUnavailable(fixture, cancel, 'Cancelling this offer…');
    });

    it('says the same for Cancel Request on a presentation session', async () => {
      cancelSession.mockReturnValue(new Promise(() => undefined));
      roles = ['presentation:request'];
      component.session = {
        ...presentation,
        createdAt: '2026-10-11T10:00:00.000Z',
        updatedAt: '2026-10-11T10:00:00.000Z',
      } as unknown as Session;
      fixture.detectChanges();
      const cancel = [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'),
      ].find((button) => button.textContent?.includes('Cancel Request'))!;
      expectAvailable(fixture, cancel, 'Cancel this request, so a wallet can no longer answer it');

      cancel.click();
      fixture.detectChanges();

      // The dialog asks about a request, not an offer.
      expect(openDialog).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ data: { offers: 0, requests: 1 } })
      );
      expect(cancelSession).toHaveBeenCalledOnce();
      expectUnavailable(fixture, cancel, 'Cancelling this request…');
    });

    it('moves the focus to the heading once the cancelled offer no longer offers Cancel', async () => {
      cancelSession.mockResolvedValue(undefined);
      getSession.mockResolvedValue({ ...component.session, status: 'cancelled' } as never);
      const cancel = renderCancel();
      cancel.focus();

      cancel.click();
      await vi.waitFor(() => expect(component.cancelling).toBe(false));
      fixture.detectChanges();

      expect(fixture.nativeElement.textContent).not.toContain('Cancel Offer');
      await vi.waitFor(() =>
        expect(document.activeElement?.textContent?.trim()).toBe('Issuance Session')
      );
    });
  });

  describe('Stop refresh grant', () => {
    let stopRefreshGrant: ReturnType<typeof vi.spyOn>;
    let confirmSpy: ReturnType<typeof vi.spyOn>;
    let openSnackBar: ReturnType<typeof vi.spyOn>;

    function render(granted: string[]): HTMLElement {
      roles = granted;
      component.session = {
        ...issuance,
        status: 'completed',
        refreshGrantId: 'grant-1',
        createdAt: '2026-12-20T10:00:00.000Z',
        updatedAt: '2026-12-20T10:00:00.000Z',
        notifications: [],
      } as unknown as Session;
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    }

    function stopButton(): HTMLButtonElement | undefined {
      return [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'),
      ].find((button) => button.textContent?.includes('Stop refresh grant'));
    }

    function grantRow(): HTMLElement {
      return [
        ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.info-item'),
      ].find((item) => item.querySelector('dt')?.textContent?.trim() === 'Refresh grant')!;
    }

    beforeEach(() => {
      const sessions = TestBed.inject(SessionManagementService);
      stopRefreshGrant = vi.spyOn(sessions, 'stopRefreshGrant');
      vi.spyOn(sessions, 'getSessionLogs').mockResolvedValue([] as never);
      vi.spyOn(sessions, 'getCredentialStatus').mockResolvedValue([]);
      confirmSpy = vi.spyOn(globalThis, 'confirm').mockReturnValue(true);
      openSnackBar = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
    });

    afterEach(() => vi.restoreAllMocks());

    it.each([[['sessions:read']], [['issuance:offer']]])(
      'is not offered to %j, who cannot change credential status',
      (granted) => {
        render(granted);

        expect(component.canStopRefreshGrant()).toBe(false);
        expect(stopButton()).toBeUndefined();
        expect(grantRow().textContent).toContain('grant-1');
      }
    );

    it.each([[['credentials:status']], [['issuance:manage']]])(
      'is offered to %j instead of the endpoint to call by hand',
      (granted) => {
        render(granted);

        expectAvailable(
          fixture,
          stopButton()!,
          "Stop the wallet's refresh token, without changing a credential status"
        );
        expect(grantRow().textContent).not.toContain('POST /api/session');
      }
    );

    it('is not offered for a session without a refresh grant', () => {
      render(['credentials:status']);
      component.session = { ...component.session!, refreshGrantId: undefined } as Session;
      fixture.detectChanges();

      expect(stopButton()).toBeUndefined();
    });

    it('is not offered for a presentation session', () => {
      render(['credentials:status']);
      component.session = { ...component.session!, requestId: 'age-check' } as Session;
      fixture.detectChanges();

      expect(component.canStopRefreshGrant()).toBe(false);
      expect(stopButton()).toBeUndefined();
    });

    it('asks first, says it cannot be undone and keeps the status, and sends nothing when declined', () => {
      confirmSpy.mockReturnValue(false);
      render(['credentials:status']);

      stopButton()!.click();

      const question = confirmSpy.mock.lastCall?.[0] as string;
      expect(question).toContain('Stop the refresh grant grant-1 of this session?');
      expect(question).toContain('This cannot be undone');
      expect(question).toContain('Credentials already issued keep their status');
      expect(stopRefreshGrant).not.toHaveBeenCalled();
    });

    it('stays focusable while it stops the grant: a second click sends one request', () => {
      stopRefreshGrant.mockReturnValue(new Promise(() => undefined));
      render(['credentials:status']);
      const stop = stopButton()!;

      stop.click();
      fixture.detectChanges();
      stop.click();
      fixture.detectChanges();

      expect(confirmSpy).toHaveBeenCalledOnce();
      expect(stopRefreshGrant).toHaveBeenCalledExactlyOnceWith('issuance-1');
      expectUnavailable(fixture, stop, 'Stopping the refresh grant…');
    });

    it('says it stopped the grant, replaces the button and moves the focus to the note', async () => {
      stopRefreshGrant.mockResolvedValue(undefined);
      render(['credentials:status']);
      const stop = stopButton()!;
      stop.focus();

      stop.click();
      await vi.waitFor(() => expect(component.stoppingRefreshGrant).toBe(false));
      fixture.detectChanges();

      expect(openSnackBar).toHaveBeenCalledWith('Refresh grant stopped', 'Close', {
        duration: 3000,
      });
      expect(stopButton()).toBeUndefined();
      const note = grantRow().querySelector<HTMLElement>('.refresh-grant-stopped')!;
      expect(note.textContent).toContain("Stopped: the wallet's refresh token is refused");
      await vi.waitFor(() => expect(document.activeElement).toBe(note));

      // Polls replace the session; the grant it names stays stopped on this page.
      component.session = { ...component.session! } as Session;
      fixture.detectChanges();
      expect(grantRow().querySelector('.refresh-grant-stopped')).not.toBeNull();
      expect(stopButton()).toBeUndefined();

      // Another grant can be stopped.
      component.session = { ...component.session!, refreshGrantId: 'grant-2' } as Session;
      fixture.detectChanges();
      expect(stopButton()).toBeDefined();
    });

    it("shows the backend's reason and keeps the button and its focus when the session is gone (404)", async () => {
      stopRefreshGrant.mockRejectedValue({ statusCode: 404, message: 'Session not found' });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      render(['credentials:status']);
      const stop = stopButton()!;
      stop.focus();

      stop.click();
      await vi.waitFor(() => expect(component.stoppingRefreshGrant).toBe(false));
      fixture.detectChanges();

      expect(openSnackBar.mock.lastCall?.[0]).toBe(
        'The refresh grant could not be stopped: Session not found'
      );
      expect(stopButton()).toBe(stop);
      expect(document.activeElement).toBe(stop);
    });

    it("shows the backend's reason and keeps the button when the session has no grant (409)", async () => {
      stopRefreshGrant.mockRejectedValue({
        statusCode: 409,
        message:
          'The session belongs to no refresh grant that carries the claims (refreshTokenClaims: "token")',
      });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      render(['credentials:status']);

      stopButton()!.click();
      await vi.waitFor(() => expect(component.stoppingRefreshGrant).toBe(false));
      fixture.detectChanges();

      expect(openSnackBar.mock.lastCall?.[0]).toBe(
        'The refresh grant could not be stopped: The session belongs to no refresh grant that carries the claims (refreshTokenClaims: "token")'
      );
      expectAvailable(
        fixture,
        stopButton()!,
        "Stop the wallet's refresh token, without changing a credential status"
      );
    });
  });

  it('counts the manage roles toward a side, like the backend', () => {
    roles = ['presentation:request', 'issuance:manage'];
    component.session = issuance;
    expect(component.canSeeOffer()).toBe(true);
    expect(component.canCancel()).toBe(true);
    // Recreating opens the offer page, which needs issuance:offer; issuance:manage includes it.
    expect(component.canRecreateOffer()).toBe(true);

    // A manage role counts only for its own side, though it includes a role that cancels sessions.
    roles = ['sessions:read', 'presentation:manage'];
    expect(component.canSeeOffer()).toBe(false);
    expect(component.canCancel()).toBe(false);
    expect(component.canRecreateOffer()).toBe(false);
  });

  it.each([
    [['issuance:manage'], true],
    [['issuance:offer'], false],
  ])('passes %j on to the credential status card as canChange: %s', (granted, allowed) => {
    roles = granted;
    component.session = {
      ...issuance,
      status: 'completed',
      createdAt: '2026-10-11T10:00:00.000Z',
      updatedAt: '2026-10-11T10:00:00.000Z',
      notifications: [],
    } as unknown as Session;
    fixture.detectChanges();

    const card = fixture.debugElement.query(By.directive(CredentialStatusCardComponent));
    expect(card.componentInstance.canChange).toBe(allowed);
  });

  it('shows why a presentation failed, with its failure code, instead of the request link', () => {
    roles = ['presentation:request'];
    component.session = {
      ...presentation,
      status: 'failed',
      requestUrl: 'openid4vp://?request_uri=x',
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
      errorReason: 'Wallet error: invalid_request: MissingRequiredRegistrationCertificate',
      failureCode: 'invalid_request',
      outcome: {
        result: 'failed',
        source: 'wallet',
        error: 'invalid_request',
        message: 'Wallet error: invalid_request: MissingRequiredRegistrationCertificate',
        description: 'MissingRequiredRegistrationCertificate',
      },
    } as unknown as Session;
    fixture.detectChanges();

    const card: HTMLElement = fixture.nativeElement.querySelector('.result-card');
    expect(card.classList).toContain('result-error');
    expect(card.querySelector('.result-title')?.textContent).toContain(
      'The wallet rejected the request'
    );
    expect(card.querySelector('.result-message')?.textContent?.trim()).toBe(
      'The wallet says: MissingRequiredRegistrationCertificate'
    );
    expect(card.querySelector('.result-hint')).not.toBeNull();
    expect(card.querySelector('.result-code code')?.textContent).toBe('invalid_request');
    expect(fixture.nativeElement.querySelector('.qr-card')).toBeNull();
  });

  it('shows the refused credential request of an open session', () => {
    roles = ['issuance:offer'];
    component.session = {
      id: 'issuance-1',
      status: 'active',
      credentialConfigurationIds: ['membership'],
      createdAt: '2026-12-22T18:00:00.000Z',
      updatedAt: '2026-12-22T18:01:12.000Z',
      notifications: [],
      lastIssuanceError: {
        credentialConfigurationId: 'membership',
        error: 'invalid_credential_request',
        message: 'the webhook answered with HTTP 500',
        occurredAt: '2026-12-22T18:01:12.000Z',
      },
    } as unknown as Session;
    fixture.detectChanges();

    const card: HTMLElement = fixture.nativeElement.querySelector(
      '[aria-live="polite"] .result-card'
    );
    expect(card.classList).toContain('result-error');
    expect(card.textContent).toContain('membership: the webhook answered with HTTP 500');
    expect(card.textContent).toContain('invalid_credential_request');
    expect(card.textContent).toContain('the wallet can request the credential again');
    expect(card.textContent).toContain(component.formatDate('2026-12-22T18:01:12.000Z'));
    expect(card.querySelector('.result-code-link')).toBeNull();
    expect(component.isOfferOpen()).toBe(true);
    expect(fixture.nativeElement.querySelector('.qr-card')).not.toBeNull();
  });

  it('hides a redeemed offer after a refused credential request', () => {
    component.session = {
      id: 'issuance-1',
      status: 'active',
      consumed: true,
      credentialConfigurationIds: ['membership'],
      createdAt: '2026-12-22T18:00:00.000Z',
      updatedAt: '2026-12-22T18:01:12.000Z',
      notifications: [],
      lastIssuanceError: {
        credentialConfigurationId: 'membership',
        error: 'invalid_credential_request',
        message: 'the webhook answered with HTTP 500',
        occurredAt: '2026-12-22T18:01:12.000Z',
      },
    } as unknown as Session;
    fixture.detectChanges();

    // No other wallet can use the offer.
    expect(component.isOfferOpen()).toBe(false);
    expect(fixture.nativeElement.querySelector('.qr-card')).toBeNull();
  });

  it('does not claim that every credential was issued after a refused request', () => {
    component.session = {
      id: 'issuance-1',
      status: 'fetched',
      credentialConfigurationIds: ['pid', 'membership'],
      createdAt: '2026-12-22T18:00:00.000Z',
      updatedAt: '2026-12-22T18:01:12.000Z',
      notifications: [],
      lastIssuanceError: {
        credentialConfigurationId: 'membership',
        error: 'invalid_credential_request',
        message: 'the webhook answered with HTTP 500',
        occurredAt: '2026-12-22T18:01:12.000Z',
      },
    } as unknown as Session;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.waiting-card').textContent).toContain(
      'At least one credential was issued'
    );
  });

  it('shows the reason the operator gave for a cancelled request', () => {
    component.session = {
      ...presentation,
      status: 'cancelled',
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
      cancelReason: 'Sent to the wrong person',
    } as unknown as Session;
    fixture.detectChanges();

    const card: HTMLElement = fixture.nativeElement.querySelector('.result-card');
    const messages = [...card.querySelectorAll('.result-message')].map((item) =>
      item.textContent?.trim()
    );
    expect(messages).toEqual([
      'It was cancelled before a wallet answered the request.',
      'Reason: Sent to the wrong person',
    ]);
  });

  it('lists the result of each credential and links to sessions with the same failure', () => {
    component.session = {
      ...presentation,
      status: 'failed',
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
      failureCode: 'signature_invalid',
      outcome: {
        result: 'failed',
        error: 'signature_invalid',
        message: 'A credential could not be verified',
        credentials: [
          { id: 'pid', format: 'dc+sd-jwt', verified: true, trust: { matchedIssuer: 'PID CA' } },
          { id: 'mdl', verified: false, error: 'signature_invalid', message: 'Bad signature' },
        ],
      },
    } as unknown as Session;
    fixture.detectChanges();

    const rows: HTMLElement[] = Array.from(
      fixture.nativeElement.querySelectorAll('.result-credential')
    );
    expect(rows.map((row) => row.classList.contains('verified'))).toEqual([true, false]);
    expect(rows[1].textContent).toContain('Bad signature');
    expect(rows[1].textContent).toContain('signature_invalid');
    const link: HTMLAnchorElement = fixture.nativeElement.querySelector('.result-code-link');
    expect(link.getAttribute('href')).toContain('status=failed&failureCode=signature_invalid');
  });

  it.each([
    ['active', true],
    ['failed', false],
  ])('shows the role hint for a %s session without the offer role: %s', (status, shown) => {
    roles = ['sessions:read'];
    component.session = {
      ...presentation,
      status,
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
    fixture.detectChanges();

    expect(!!fixture.nativeElement.querySelector('.role-hint')).toBe(shown);
  });

  it('shows the QR code of a pending request to its side, and nothing of a result', async () => {
    roles = ['presentation:request'];
    component.session = {
      ...presentation,
      requestUrl: 'openid4vp://?request_uri=x',
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
    await component.generateQRCode('openid4vp://?request_uri=x');
    fixture.detectChanges();

    const card: HTMLElement = fixture.nativeElement.querySelector('.qr-card');
    expect(card.querySelector('img.qr-image')).not.toBeNull();
    expect(card.textContent).toContain('openid4vp://?request_uri=x');
    expect(fixture.nativeElement.querySelector('.result-card')).toBeNull();
  });

  it('shows the claims of a completed presentation with the trusted issuer', () => {
    roles = ['sessions:read'];
    component.session = {
      ...presentation,
      status: 'completed',
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
      credentials: [
        {
          id: 'membership',
          values: [{ vct: 'urn:example:membership', name: 'Max', cnf: { jwk: {} } }],
        },
      ],
      outcome: {
        result: 'success',
        source: 'verifier',
        credentials: [{ id: 'membership', verified: true, trust: { matchedIssuer: 'Club CA' } }],
      },
    } as unknown as Session;
    fixture.detectChanges();

    const card: HTMLElement = fixture.nativeElement.querySelector('.presented-card');
    expect(card.querySelector('.presented-title')?.textContent).toContain('urn:example:membership');
    expect(card.querySelector('.presented-meta')?.textContent).toContain('Trusted issuer: Club CA');
    const rows = Array.from(card.querySelectorAll('tbody tr')).map((row) =>
      Array.from(row.children).map((cell) => cell.textContent?.trim())
    );
    expect(rows).toEqual([['name', 'Max']]);
    // A verified presentation lists no per-credential failures.
    expect(fixture.nativeElement.querySelector('.result-credentials')).toBeNull();
  });

  it('does not claim that the wallet disclosed nothing when the result has no claims', () => {
    component.session = {
      ...presentation,
      status: 'completed',
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
      // An mdoc query without claims whose configuration drops unrequested claims.
      credentials: [{ id: 'mdl', values: [{}] }],
    } as unknown as Session;
    fixture.detectChanges();

    const card: HTMLElement = fixture.nativeElement.querySelector('.presented-card');
    expect(card.textContent).toContain('The result contains no claims.');
    expect(card.textContent).not.toContain('disclosed');
  });

  it('labels an OpenID4VP mdoc with the docType from the outcome', () => {
    component.session = {
      ...presentation,
      status: 'completed',
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
      credentials: [{ id: 'mdl', values: [{ 'org.iso.18013.5.1': { age_over_18: true } }] }],
      outcome: {
        result: 'success',
        source: 'verifier',
        credentials: [{ id: 'mdl', verified: true, docType: 'org.iso.18013.5.1.mDL' }],
      },
    } as unknown as Session;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.presented-type')?.textContent).toContain(
      'org.iso.18013.5.1.mDL'
    );
  });

  it('shows the warnings of a verified presentation', () => {
    component.session = {
      ...presentation,
      status: 'completed',
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
      outcome: {
        result: 'success',
        source: 'verifier',
        credentials: [
          {
            id: 'pid',
            format: 'dc+sd-jwt',
            verified: true,
            warnings: [{ code: 'status_stale', message: 'Stale status list' }],
          },
        ],
      },
    } as unknown as Session;
    fixture.detectChanges();

    const row: HTMLElement = fixture.nativeElement.querySelector('.result-credential');
    expect(row.textContent).toContain('dc+sd-jwt');
    expect(row.querySelector('.result-warning')?.textContent).toContain('Stale status list');
  });

  it.each([[['issuance:offer']], [['sessions:read']]])(
    'tells %j that a fetched issuance was issued and waits for the confirmation',
    (granted) => {
      roles = granted;
      component.session = {
        ...issuance,
        status: 'fetched',
        createdAt: '2026-10-16T07:04:22.000Z',
        updatedAt: '2026-10-16T07:04:29.000Z',
        notifications: [],
      } as unknown as Session;
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.waiting-card').textContent).toContain(
        'The credentials were issued. Waiting for the wallet to confirm them.'
      );
      expect(fixture.nativeElement.querySelector('.qr-card')).toBeNull();
      expect(fixture.nativeElement.querySelector('.role-hint')).toBeNull();
      expect(fixture.nativeElement.querySelector('.result-card')).toBeNull();
    }
  );

  it('lists each credential config of an issuance with its own copy button', () => {
    component.session = {
      ...issuance,
      credentialPayload: { credentialConfigurationIds: ['pid', 'mdl'] },
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
    fixture.detectChanges();

    const labels = Array.from(fixture.nativeElement.querySelectorAll('[aria-label]'))
      .map((el) => (el as HTMLElement).getAttribute('aria-label'))
      .filter((label) => label?.startsWith('Copy configuration ID'));
    expect(labels).toEqual(['Copy configuration ID pid', 'Copy configuration ID mdl']);
  });

  function sessionWithPolicy(): Session {
    return {
      ...issuance,
      credentialPayload: { credentialConfigurationIds: ['pid', 'mdl'] },
      issuancePolicies: [
        {
          credentialConfigurationId: 'pid',
          policyId: 'qeaa',
          version: 2,
          oid: '1.3.6.1.4.1.99999.1',
        },
      ],
      createdAt: '2026-10-16T07:04:22.000Z',
      updatedAt: '2026-10-16T07:04:29.000Z',
      notifications: [],
    } as unknown as Session;
  }

  function policyItems(): HTMLElement[] {
    return Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.info-item')).filter(
      (item) => item.textContent?.includes('Issuance policy of')
    );
  }

  it('shows the issuance policy, version and OID that applied to each credential config', () => {
    roles = ['issuance:read'];
    component.session = sessionWithPolicy();
    fixture.detectChanges();

    const [policy, ...others] = policyItems();
    expect(others).toEqual([]);
    expect(policy.querySelector('dt')?.textContent).toContain('Issuance policy of pid');
    expect(policy.querySelector('dd')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'qeaa · version 2 · OID 1.3.6.1.4.1.99999.1'
    );
    // The link opens the version that applied, not only the current one.
    expect(policy.querySelector('a')?.getAttribute('href')).toBe(
      '/issuance-policies/qeaa?version=2'
    );
  });

  it('shows the credential config version each config was issued under, linking its history', () => {
    roles = ['issuance:read'];
    component.session = {
      ...sessionWithPolicy(),
      credentialConfigVersions: [{ credentialConfigurationId: 'pid', version: 3 }],
    } as unknown as Session;
    fixture.detectChanges();

    const item = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.info-item')).find(
      (entry) => entry.textContent?.includes('Version of pid')
    );
    expect(item?.querySelector('dd')?.textContent?.trim()).toBe('Version 3');
    expect(item?.querySelector('a')?.getAttribute('href')).toBe(
      '/credential-config/pid?tab=versions&version=3'
    );
  });

  it('shows the policy ID as text to callers that cannot read issuance policies', () => {
    roles = ['sessions:read'];
    component.session = sessionWithPolicy();
    fixture.detectChanges();

    const [policy] = policyItems();
    expect(policy.querySelector('a')).toBeNull();
    expect(policy.querySelector('dd')?.textContent).toContain('qeaa');
  });

  it.each([
    [['issuance:offer'], false],
    [['issuance:manage'], true],
    [['credentials:status', 'sessions:read'], true],
  ])('lets %j change credential status: %s', (granted, allowed) => {
    roles = granted;
    component.session = issuance;

    expect(component.canReadCredentialStatus()).toBe(true);
    expect(component.canChangeCredentialStatus()).toBe(allowed);
  });
});

describe('SessionManagementShowComponent errors', () => {
  const base64url = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const requestObject = `${base64url({ alg: 'ES256' })}.${base64url({
    response_uri: 'http://localhost/response',
  })}.signature`;

  let sessionService: {
    cancelSession: ReturnType<typeof vi.fn>;
    getSession: ReturnType<typeof vi.fn>;
  };
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let httpClient: { post: ReturnType<typeof vi.fn> };
  let credentialsGet: ReturnType<typeof vi.fn>;

  function create(session: Partial<Session>): SessionManagementShowComponent {
    const component = new SessionManagementShowComponent(
      sessionService as never,
      { snapshot: { params: { id: 'session' } } } as never,
      snackBar as never,
      { navigate: vi.fn() } as never,
      httpClient as never,
      { getConfig: () => Promise.resolve(), isEnabled: () => false } as never,
      { open: () => ({ afterClosed: () => of({ reason: 'test' }) }) } as never,
      // The caller may change the session, so cancel and the offer are offered.
      { hasRole: () => true } as never,
      TestBed.inject(Injector),
      { getConfig: () => Promise.resolve(null) } as never
    );
    component.session = { id: 'session', status: 'active', ...session } as Session;
    return component;
  }

  beforeEach(() => {
    sessionService = {
      cancelSession: vi.fn(),
      getSession: vi.fn().mockResolvedValue({ id: 'session', status: 'active' }),
    };
    snackBar = { open: vi.fn() };
    httpClient = { post: vi.fn() };
    credentialsGet = vi.fn();
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { get: credentialsGet },
    });
    vi.stubGlobal('DigitalCredential', class {});
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'credentials');
    vi.unstubAllGlobals();
  });

  it.each([
    ['active', true],
    ['failed', false],
  ])('starts polling when an %s session opens: %s', async (status, polling) => {
    sessionService.getSession.mockResolvedValue({ id: 'session', status });
    const component = create({});

    await component.ngOnInit();

    expect(component.isPolling()).toBe(polling);
    component.stopPolling();
  });

  it('stops polling a finished session even when its status did not change', async () => {
    sessionService.getSession.mockResolvedValue({ id: 'session', status: 'failed' });
    const component = create({ status: 'failed' });
    component.startPolling('session');

    await component.fetchSessionStatus('session');

    expect(component.isPolling()).toBe(false);
    expect(snackBar.open).not.toHaveBeenCalled();
  });

  it("shows the backend's reason when cancelling fails for another reason than a conflict", async () => {
    sessionService.cancelSession.mockRejectedValue({
      statusCode: 404,
      message: 'Session not found',
    });

    create({}).cancelSession();

    await vi.waitFor(() =>
      expect(snackBar.open).toHaveBeenCalledWith(
        'The session could not be cancelled: Session not found',
        'Close',
        expect.anything()
      )
    );
  });

  it('keeps the conflict text for a 409 and names the failure when the error says nothing', async () => {
    sessionService.cancelSession
      .mockRejectedValueOnce({ statusCode: 409, message: 'Session is not pending' })
      .mockRejectedValueOnce({});

    create({}).cancelSession();
    await vi.waitFor(() =>
      expect(snackBar.open).toHaveBeenCalledWith(
        'The session could not be cancelled, it is no longer pending',
        'Close',
        expect.anything()
      )
    );
    create({}).cancelSession();
    await vi.waitFor(() =>
      expect(snackBar.open).toHaveBeenCalledWith(
        'The session could not be cancelled',
        'Close',
        expect.anything()
      )
    );
  });

  it('does not take an error of the Digital Credentials API for a network failure', async () => {
    credentialsGet.mockRejectedValue(new TypeError('Malformed request'));

    await create({ requestObject }).getDcApiCall();

    expect(snackBar.open.mock.lastCall?.[0]).toBe('DC API error: Malformed request');
    expect(sessionService.getSession).not.toHaveBeenCalled();
  });

  it.each([
    [
      { statusCode: 400, timestamp: '2026-10-11T12:00:00.000Z', path: '/presentations/s/oid4vp' },
      'The verifier rejected the presentation; the session result shows why.',
    ],
    [
      {
        redirect_uri:
          'https://rp.example/done?error=invalid_request&error_description=Credential%20revoked',
      },
      'The verifier rejected the presentation: Credential revoked',
    ],
  ])(
    'says the verifier rejected the response with body %j and reloads the session',
    async (body, text) => {
      credentialsGet.mockResolvedValue({
        protocol: 'openid4vp-v1-signed',
        data: { response: 'x' },
      });
      httpClient.post.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status: 400, error: body }))
      );

      await create({ requestObject }).getDcApiCall();

      expect(snackBar.open).toHaveBeenCalledWith(text, 'Close', expect.anything());
      expect(sessionService.getSession).toHaveBeenCalledWith('session');
    }
  );

  it("shows the verifier's reason when it rejects the wallet's response", async () => {
    credentialsGet.mockResolvedValue({ protocol: 'openid4vp-v1-signed', data: { response: 'x' } });
    httpClient.post.mockReturnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 400,
            error: { statusCode: 400, message: 'Invalid presentation' },
          })
      )
    );

    await create({ requestObject }).getDcApiCall();

    expect(snackBar.open.mock.lastCall?.[0]).toBe('DC API error: Invalid presentation');
  });

  it("keeps the wallet's own error", async () => {
    credentialsGet.mockResolvedValue({
      data: { error: 'access_denied', error_description: 'User declined' },
    });

    await create({ requestObject }).getDcApiCall();

    expect(snackBar.open.mock.lastCall?.[0]).toBe('DC API error: access_denied: User declined');
    expect(httpClient.post).not.toHaveBeenCalled();
  });
});

describe('SessionManagementShowComponent load error', () => {
  let getSession: ReturnType<typeof vi.fn>;
  let snackBar: { open: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    getSession = vi.fn();
    snackBar = { open: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [SessionManagementShowComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { params: { id: 'session-1' } } } },
        {
          provide: SessionManagementService,
          useValue: { getSession, getSessionLogs: vi.fn().mockResolvedValue([]) },
        },
        { provide: JwtService, useValue: { hasRole: () => true } },
      ],
    })
      .overrideProvider(MatSnackBar, { useValue: snackBar })
      .compileComponents();
  });

  afterEach(() => TestBed.resetTestingModule());

  async function render() {
    const fixture = TestBed.createComponent(SessionManagementShowComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.loading).toBe(false));
    fixture.detectChanges();
    return { fixture, page: fixture.nativeElement as HTMLElement };
  }

  it('stays on the page with the reason, the back link and Retry when the session does not load', async () => {
    getSession.mockRejectedValue({ statusCode: 404, message: 'Session not found' });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    const { fixture, page } = await render();

    expect(page.querySelector('app-load-error')?.textContent).toContain('Session not found');
    expect(page.querySelector('app-load-error a')?.getAttribute('href')).toBe('/');
    expect(findButton(page, 'Retry')).toBeTruthy();
    expect(page.querySelector('mat-spinner')).toBeNull();
    expect(snackBar.open).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(fixture.componentInstance.isPolling()).toBe(false);
  });

  it('shows the session after Retry and moves the focus from the removed card to the heading', async () => {
    getSession
      .mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' })
      .mockResolvedValue({ id: 'session-1', status: 'failed', requestId: 'age-check' });
    const { fixture, page } = await render();
    const retry = findButton(page, 'Retry');

    retry.focus();
    retry.click();
    await vi.waitFor(() => expect(fixture.componentInstance.session).not.toBeNull());
    fixture.detectChanges();
    TestBed.inject(ApplicationRef).tick();

    const heading = page.querySelector<HTMLElement>('h1');
    expect(page.querySelector('app-load-error')).toBeNull();
    expect(heading).not.toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it('polls a pending session once Retry has loaded it', async () => {
    getSession
      .mockRejectedValueOnce({ statusCode: 500, message: 'Unavailable' })
      .mockResolvedValue({ id: 'session-1', status: 'active', requestId: 'age-check' });
    const { fixture, page } = await render();

    findButton(page, 'Retry').click();
    await vi.waitFor(() => expect(fixture.componentInstance.session).not.toBeNull());

    expect(fixture.componentInstance.isPolling()).toBe(true);
    fixture.componentInstance.stopPolling();
  });

  it('keeps a loaded session on the page when a refresh fails, and says why', async () => {
    getSession.mockResolvedValueOnce({ id: 'session-1', status: 'failed', requestId: 'age-check' });
    const { fixture, page } = await render();
    getSession.mockRejectedValue({ statusCode: 500, message: 'Unavailable' });

    await fixture.componentInstance.loadSession('session-1');
    fixture.detectChanges();

    expect(fixture.componentInstance.session?.id).toBe('session-1');
    expect(page.querySelector('app-load-error')).toBeNull();
    expect(snackBar.open.mock.lastCall?.[0]).toBe('Failed to load session: Unavailable');
  });
});

describe('SessionManagementShowComponent live updates', () => {
  let getSession: ReturnType<typeof vi.fn>;
  let cancelSession: ReturnType<typeof vi.fn>;
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let component: SessionManagementShowComponent | undefined;

  beforeEach(async () => {
    getSession = vi.fn().mockResolvedValue({ id: 'session-1', status: 'active' });
    cancelSession = vi.fn().mockResolvedValue(undefined);
    snackBar = { open: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [SessionManagementShowComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { params: { id: 'session-1' } } } },
        {
          provide: SessionManagementService,
          useValue: { getSession, cancelSession, getSessionLogs: vi.fn().mockResolvedValue([]) },
        },
        { provide: JwtService, useValue: { hasRole: () => true } },
      ],
    })
      .overrideProvider(MatSnackBar, { useValue: snackBar })
      .compileComponents();
  });

  afterEach(() => component?.stopPolling());

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  async function render() {
    const fixture = TestBed.createComponent(SessionManagementShowComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.session).toBeDefined());
    fixture.detectChanges();
    component = fixture.componentInstance;
    return { fixture, component, page: fixture.nativeElement as HTMLElement };
  }

  /** The page after polling stopped at its time limit. */
  async function renderPaused() {
    const rendered = await render();
    rendered.component.stopPolling();
    rendered.component.updatesPaused = true;
    rendered.fixture.detectChanges();
    getSession.mockClear();
    return rendered;
  }

  /** The live region of the indicator, which stays in the page while its text changes. */
  const statusRegion = (page: HTMLElement) => page.querySelector('.hero-meta [role="status"]');
  const hasRefresh = (page: HTMLElement) =>
    [...page.querySelectorAll('button')].some((b) => b.textContent?.includes('Refresh'));

  /** The indicator's text without its icon's ligature. */
  const indicator = (page: HTMLElement) => {
    const element = page.querySelector('.polling-indicator')?.cloneNode(true) as
      HTMLElement | undefined;
    element?.querySelectorAll('mat-icon').forEach((icon) => icon.remove());
    return element?.textContent?.replace(/\s+/g, ' ').trim();
  };

  it('says updates paused, with Refresh, once polling a pending session reaches its time limit', async () => {
    const { fixture, component, page } = await render();

    vi.useFakeTimers();
    component.startPolling('session-1');
    vi.advanceTimersByTime(component.MAX_POLLING_DURATION_MS + component.POLLING_INTERVAL_MS);
    fixture.detectChanges();

    expect(component.isPolling()).toBe(false);
    expect(component.updatesPaused).toBe(true);
    expect(indicator(page)).toBe('Updates paused: the status may be out of date.');
    expect(findButton(page, 'Refresh')).toBeTruthy();
  });

  it('announces the indicator from one status region that stays in the page', async () => {
    const { fixture, component, page } = await render();
    await vi.waitFor(() => expect(component.isPolling()).toBe(true));
    fixture.detectChanges();
    const region = statusRegion(page);

    expect(region?.textContent).toContain('Live updates');

    getSession.mockRejectedValue({ statusCode: 503, message: 'Unavailable' });
    await component.fetchSessionStatus('session-1');
    fixture.detectChanges();
    expect(statusRegion(page)).toBe(region);
    expect(region?.textContent).toContain('Updates failing');

    component.stopPolling();
    component.updatesPaused = true;
    fixture.detectChanges();
    expect(statusRegion(page)).toBe(region);
    expect(region?.textContent).toContain('Updates paused');
    // Refresh is an action, not part of the announced text.
    expect(region?.querySelector('button')).toBeNull();
    expect(findButton(page, 'Refresh').closest('.hero-meta')).not.toBeNull();

    getSession.mockResolvedValue({ id: 'session-1', status: 'completed' });
    await component.loadSession('session-1');
    fixture.detectChanges();
    expect(statusRegion(page)).toBe(region);
    expect(region?.textContent?.trim()).toBe('');
  });

  it('loads the session on Refresh and follows it again while it is pending', async () => {
    const { fixture, component, page } = await renderPaused();

    findButton(page, 'Refresh').click();
    await vi.waitFor(() => expect(component.refreshing).toBe(false));
    fixture.detectChanges();

    expect(getSession).toHaveBeenCalledWith('session-1');
    expect(component.isPolling()).toBe(true);
    expect(component.updatesPaused).toBe(false);
    expect(indicator(page)).toContain('Live updates');
  });

  it('moves the focus to the heading once Refresh has left with the paused notice', async () => {
    const { fixture, component, page } = await renderPaused();
    const refresh = findButton(page, 'Refresh');

    refresh.focus();
    refresh.click();
    await vi.waitFor(() => expect(component.refreshing).toBe(false));
    fixture.detectChanges();
    TestBed.inject(ApplicationRef).tick();

    expect(hasRefresh(page)).toBe(false);
    expect(document.activeElement).toBe(page.querySelector('h1'));
  });

  it('stays focusable while Refresh runs: a second click sends one request', async () => {
    const { fixture, page } = await renderPaused();
    getSession.mockReturnValue(new Promise(() => undefined));
    const refresh = findButton(page, 'Refresh');
    expectAvailable(fixture, refresh, 'Load the current status');

    refresh.click();
    fixture.detectChanges();
    refresh.click();
    fixture.detectChanges();

    expect(getSession).toHaveBeenCalledOnce();
    expectUnavailable(fixture, refresh, 'Refreshing the session…');
  });

  it('stays paused, with Refresh, when the reload fails, and says why', async () => {
    const { fixture, component, page } = await renderPaused();
    getSession.mockRejectedValue({ statusCode: 500, message: 'Unavailable' });
    const refresh = findButton(page, 'Refresh');

    refresh.focus();
    refresh.click();
    await vi.waitFor(() => expect(component.refreshing).toBe(false));
    fixture.detectChanges();
    TestBed.inject(ApplicationRef).tick();

    expect(snackBar.open.mock.lastCall?.[0]).toBe('Failed to load session: Unavailable');
    expect(component.isPolling()).toBe(false);
    expect(component.updatesPaused).toBe(true);
    expect(indicator(page)).toBe('Updates paused: the status may be out of date.');
    expect(findButton(page, 'Refresh')).toBe(refresh);
    expect(document.activeElement).toBe(refresh);
  });

  it('stops saying paused when Refresh finds the session finished', async () => {
    const { fixture, component, page } = await renderPaused();
    getSession.mockResolvedValue({ id: 'session-1', status: 'completed' });

    await component.refreshSession();
    fixture.detectChanges();

    expect(component.isPolling()).toBe(false);
    expect(component.updatesPaused).toBe(false);
    expect(page.querySelector('.polling-indicator')).toBeNull();
    expect(hasRefresh(page)).toBe(false);
  });

  it('stops saying paused when the paused session is cancelled', async () => {
    const { fixture, component, page } = await renderPaused();
    vi.spyOn(TestBed.inject(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of({ reason: 'sent to the wrong person' }),
    } as never);
    getSession.mockResolvedValue({ id: 'session-1', status: 'cancelled' });

    component.cancelSession();
    await vi.waitFor(() => expect(snackBar.open).toHaveBeenCalled());
    fixture.detectChanges();

    expect(cancelSession).toHaveBeenCalledWith('session-1', 'sent to the wrong person');
    expect(component.updatesPaused).toBe(false);
    expect(page.querySelector('.polling-indicator')).toBeNull();
    expect(hasRefresh(page)).toBe(false);
  });

  it('offers Refresh when the session was cancelled but could not be loaded again', async () => {
    const { fixture, component, page } = await render();
    await vi.waitFor(() => expect(component.isPolling()).toBe(true));
    vi.spyOn(TestBed.inject(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of({ reason: 'sent to the wrong person' }),
    } as never);
    getSession.mockRejectedValue({ statusCode: 503, message: 'Unavailable' });

    component.cancelSession();
    await vi.waitFor(() => expect(component.cancelling).toBe(false));
    fixture.detectChanges();

    expect(cancelSession).toHaveBeenCalledWith('session-1', 'sent to the wrong person');
    expect(component.isPolling()).toBe(false);
    expect(indicator(page)).toBe('Updates paused: the status may be out of date.');
    expect(hasRefresh(page)).toBe(true);
  });

  it('keeps saying paused when a poll that was under way fails after the pause', async () => {
    const { fixture, component, page } = await renderPaused();
    getSession.mockRejectedValue({ statusCode: 404, message: 'Not found' });

    await component.fetchSessionStatus('session-1');
    fixture.detectChanges();

    expect(component.sessionUnavailable).toBe(false);
    expect(indicator(page)).toBe('Updates paused: the status may be out of date.');
  });

  it('stops saying paused when a refused Cancel finds the session finished', async () => {
    const { fixture, component, page } = await renderPaused();
    vi.spyOn(TestBed.inject(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of({ reason: 'sent to the wrong person' }),
    } as never);
    cancelSession.mockRejectedValue({ statusCode: 409, message: 'Conflict' });
    getSession.mockResolvedValue({ id: 'session-1', status: 'completed' });

    component.cancelSession();
    await vi.waitFor(() => expect(component.session?.status).toBe('completed'));
    fixture.detectChanges();

    expect(component.updatesPaused).toBe(false);
    expect(page.querySelector('.polling-indicator')).toBeNull();
    expect(hasRefresh(page)).toBe(false);
  });

  it('stops saying paused when a poll still under way finds the session finished', async () => {
    const { fixture, component, page } = await renderPaused();
    getSession.mockResolvedValue({ id: 'session-1', status: 'completed' });

    await component.fetchSessionStatus('session-1');
    fixture.detectChanges();

    expect(component.updatesPaused).toBe(false);
    expect(page.querySelector('.polling-indicator')).toBeNull();
    expect(hasRefresh(page)).toBe(false);
  });

  it('says when polls fail instead of "Live updates", and goes back once one succeeds', async () => {
    const { fixture, component, page } = await render();
    getSession.mockRejectedValue({ statusCode: 503, message: 'Unavailable' });

    await component.fetchSessionStatus('session-1');
    fixture.detectChanges();

    expect(component.isPolling()).toBe(true);
    expect(indicator(page)).toBe('Updates failing: Unavailable. Retrying.');
    expect(snackBar.open).not.toHaveBeenCalled();

    getSession.mockResolvedValue({ id: 'session-1', status: 'active' });
    await component.fetchSessionStatus('session-1');
    fixture.detectChanges();

    expect(component.pollFailure).toBe('');
    expect(indicator(page)).toContain('Live updates');
  });

  it('ends the reason of a failing poll with one period when the backend is unreachable', async () => {
    const { fixture, component, page } = await render();
    getSession.mockRejectedValue(new TypeError('Failed to fetch'));

    await component.fetchSessionStatus('session-1');
    fixture.detectChanges();

    const text = indicator(page);
    expect(text).toBe(
      'Updates failing: the backend could not be reached. Check the connection and try again. Retrying.'
    );
    expect(text).not.toContain('..');
    expect(text?.endsWith('Retrying.')).toBe(true);
  });

  it.each([404, 403])(
    'stops polling a session the backend no longer returns (%i), with Refresh instead of "Retrying."',
    async (statusCode) => {
      const { fixture, component, page } = await render();
      getSession.mockRejectedValue({ statusCode, message: 'Session not found' });

      await component.fetchSessionStatus('session-1');
      fixture.detectChanges();

      expect(component.isPolling()).toBe(false);
      expect(indicator(page)).toBe('Updates stopped: the session is no longer available.');
      expect(indicator(page)).not.toContain('Retrying');
      expect(findButton(page, 'Refresh')).toBeTruthy();
      expect(snackBar.open).not.toHaveBeenCalled();
    }
  );

  it('says nothing about paused updates for a session that finished', async () => {
    getSession.mockResolvedValue({ id: 'session-1', status: 'completed' });
    const { component, page } = await render();

    expect(component.isPolling()).toBe(false);
    expect(component.updatesPaused).toBe(false);
    expect(page.querySelector('.polling-indicator')).toBeNull();
  });
});

describe('SessionManagementShowComponent logs', () => {
  const getConfig = vi.fn<() => Promise<Partial<FrontendConfig> | null>>();
  const grafana = {
    getConfig: vi.fn().mockResolvedValue(null),
    isEnabled: vi.fn(() => true),
    buildTraceUrl: vi.fn(),
    buildSessionTracesUrl: vi.fn(),
    buildSessionLogsUrl: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    grafana.isEnabled.mockReturnValue(true);
    getConfig.mockResolvedValue({ sessionLogStore: 'verbose' });
    await TestBed.configureTestingModule({
      imports: [SessionManagementShowComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { params: { id: 'session-1' } } } },
        {
          provide: SessionManagementService,
          useValue: {
            getSession: vi.fn().mockResolvedValue({
              id: 'session-1',
              status: 'failed',
              requestId: 'age-check',
              createdAt: '2026-11-26T15:49:25Z',
              updatedAt: '2026-11-26T15:55:00Z',
            }),
            getSessionLogs: vi.fn().mockResolvedValue([
              {
                id: 'log-1',
                sessionId: 'session-1',
                timestamp: '2026-11-26T15:49:26Z',
                level: 'info',
                stage: 'initialization',
                message: '[OID4VP] Flow started for session session-1 in tenant playground',
                detail: { hasWebhook: false, claims: { given_name: 'Erika' } },
              },
              {
                id: 'log-2',
                sessionId: 'session-1',
                timestamp: '2026-11-26T15:49:27Z',
                level: 'error',
                stage: 'error',
                message: '[OID4VP] Flow error for session session-1: Status is not valid',
                detail: {
                  errorName: 'SdJwtError',
                  errorMessage: 'Status is not valid',
                  errorStack: 'SdJwtError: Status is not valid\n    at checkStatusListEntry',
                  action: 'process_presentation_response',
                  traceId: '0af7651916cd43dd8448eb211c80319c',
                },
              },
            ]),
          },
        },
        { provide: JwtService, useValue: { hasRole: () => true } },
        { provide: FrontendConfigService, useValue: { getConfig } },
        { provide: GrafanaLinkService, useValue: grafana },
      ],
    }).compileComponents();
  });

  afterEach(() => TestBed.resetTestingModule());

  /** The Logs tab of a session for which the backend returns no entries. */
  async function openEmptyLogsTab() {
    const fixture = TestBed.createComponent(SessionManagementShowComponent);
    const page = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const logsTab = [...page.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === 'Logs'
    );
    logsTab!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, page, text: () => page.querySelector('.empty-state')?.textContent ?? '' };
  }

  it('says that session logs are turned off, and how to turn them on', async () => {
    getConfig.mockResolvedValue({ sessionLogStore: 'off' });
    vi.mocked(TestBed.inject(SessionManagementService).getSessionLogs).mockResolvedValue([]);

    const { page, text } = await openEmptyLogsTab();

    expect(text()).toContain('Session logs are turned off');
    expect(text()).toContain('LOG_ENABLE_SESSION_LOGGER=true');
    expect(page.querySelector('.empty-state a')?.getAttribute('href')).toContain('#session-logs');
  });

  it.each([
    ['errors', 'No warnings or errors'],
    ['all', 'No log entries'],
    // A backend that does not report the setting: claim nothing about it.
    [undefined, 'may not store session logs'],
  ] as const)('with stored entries "%s", an empty list says "%s"', async (store, message) => {
    getConfig.mockResolvedValue({ sessionLogStore: store });
    vi.mocked(TestBed.inject(SessionManagementService).getSessionLogs).mockResolvedValue([]);

    const { text } = await openEmptyLogsTab();

    expect(text()).toContain(message);
    expect(text()).not.toContain('turned off');
  });

  it('offers a retry when the logs could not be loaded', async () => {
    const getSessionLogs = vi.mocked(TestBed.inject(SessionManagementService).getSessionLogs);
    getSessionLogs.mockRejectedValueOnce({ message: 'The database is locked' });
    const { fixture, page } = await openEmptyLogsTab();
    // Only an attached page can hold the focus.
    document.body.append(page);
    onTestFinished(() => page.remove());

    const loadError = page.querySelector<HTMLElement>('app-load-error')!;
    expect(loadError.textContent).toContain('The database is locked');
    const retry = loadError.querySelector<HTMLButtonElement>('button')!;
    retry.focus();
    retry.click();
    fixture.detectChanges();
    // The retry shows that it runs, and cannot be clicked twice.
    expect(page.querySelector('app-load-error')).toBeNull();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(page.querySelectorAll('.log-entry')).toHaveLength(2);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Session logs');
  });

  it('says why a retry failed again, and shows the entries once a later request succeeds', async () => {
    const getSessionLogs = vi.mocked(TestBed.inject(SessionManagementService).getSessionLogs);
    getSessionLogs
      .mockRejectedValueOnce({ message: 'The database is locked' })
      .mockRejectedValueOnce({ message: 'The disk is full' });
    const { fixture, page } = await openEmptyLogsTab();
    document.body.append(page);
    onTestFinished(() => page.remove());

    await fixture.componentInstance.retrySessionLogs('session-1');
    fixture.detectChanges();
    expect(page.querySelector('app-load-error')?.textContent).toContain('The disk is full');

    page.querySelector<HTMLButtonElement>('app-load-error button')!.focus();
    await fixture.componentInstance.loadSessionLogs('session-1');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Session logs');
    expect(page.querySelector('app-load-error')).toBeNull();
    expect(page.querySelectorAll('.log-entry')).toHaveLength(2);
  });

  it('keeps the entries on the page when a later request fails', async () => {
    const { fixture } = await openLogsTab();
    const getSessionLogs = vi.mocked(TestBed.inject(SessionManagementService).getSessionLogs);
    getSessionLogs.mockRejectedValueOnce(new Error('Failed to fetch'));

    await fixture.componentInstance.loadSessionLogs('session-1');
    fixture.detectChanges();

    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelectorAll('.log-entry')).toHaveLength(2);
    expect(page.querySelector('app-load-error')).toBeNull();
  });

  it('says nothing about the entries until they are loaded', async () => {
    vi.mocked(TestBed.inject(SessionManagementService).getSessionLogs).mockReturnValue(
      new Promise(() => {})
    );

    const { page } = await openEmptyLogsTab();

    expect(page.querySelector('[aria-label="Loading the session logs"]')).not.toBeNull();
    expect(page.querySelector('.empty-state')).toBeNull();
  });

  it('links an entry to its trace, around the time of the entry', async () => {
    const { entries } = await openLogsTab();

    // Not repeated among the fields, and no button without a trace.
    expect(entries[1].textContent).not.toContain('0af7651916cd43dd8448eb211c80319c');
    expect(entries[0].querySelector('.trace-link-btn')).toBeNull();
    entries[1].querySelector<HTMLButtonElement>('.trace-link-btn')!.click();

    expect(grafana.buildTraceUrl).toHaveBeenCalledWith(
      '0af7651916cd43dd8448eb211c80319c',
      new Date('2026-11-26T15:39:27Z'),
      new Date('2026-11-26T15:59:27Z')
    );
  });

  it('shows the trace ID as text without Grafana', async () => {
    grafana.isEnabled.mockReturnValue(false);
    const { entries } = await openLogsTab();

    expect(entries[1].querySelector('.trace-link-btn')).toBeNull();
    expect(entries[1].querySelector('.log-fields')?.textContent).toContain(
      '0af7651916cd43dd8448eb211c80319c'
    );
  });

  it('searches traces and logs of the session from shortly before its creation', async () => {
    const { fixture } = await openLogsTab();
    const start = new Date('2026-11-26T15:39:25Z');

    fixture.componentInstance.openGrafanaTraces();
    fixture.componentInstance.openGrafanaLogs();
    expect(grafana.buildSessionTracesUrl).toHaveBeenLastCalledWith(
      'session-1',
      start,
      new Date('2026-11-26T16:05:00Z')
    );
    // The credential status can still change after the session has finished.
    expect(grafana.buildSessionLogsUrl).toHaveBeenLastCalledWith('session-1', start);

    fixture.componentInstance.session!.status = 'active';
    fixture.componentInstance.openGrafanaTraces();
    expect(grafana.buildSessionTracesUrl).toHaveBeenLastCalledWith('session-1', start, undefined);
  });

  async function openLogsTab() {
    const fixture = TestBed.createComponent(SessionManagementShowComponent);
    fixture.detectChanges();
    await vi.waitFor(() => expect(fixture.componentInstance.sessionLogs).toHaveLength(2));
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const logsTab = [...page.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes('Logs (2)')
    );
    logsTab!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, entries: [...page.querySelectorAll<HTMLElement>('.log-entry')] };
  }

  function disclosure(entry: HTMLElement, label: string): HTMLDetailsElement | undefined {
    return [...entry.querySelectorAll<HTMLDetailsElement>('details.log-disclosure')].find((d) =>
      d.querySelector('summary')?.textContent?.includes(label)
    );
  }

  it('shows an error entry with its error name and fields, and the stack collapsed', async () => {
    const { entries } = await openLogsTab();
    const entry = entries[1];

    expect(entry.querySelector('.log-error-name')?.textContent?.trim()).toBe('SdJwtError');
    expect(entry.querySelector('.log-fields')?.textContent).toContain(
      'process_presentation_response'
    );
    expect(entry.querySelector('.log-fields')?.textContent).not.toContain('Status is not valid');
    expect(disclosure(entry, 'Details')).toBeUndefined();
    const stack = disclosure(entry, 'Stack trace')!;
    expect(stack.open).toBe(false);
    expect(stack.querySelector('pre')?.textContent).toContain('at checkStatusListEntry');
  });

  it('shows object values collapsed under Details, without a stack trace', async () => {
    const { entries } = await openLogsTab();
    const entry = entries[0];

    expect(entry.querySelector('.log-error-name')).toBeNull();
    expect(entry.querySelector('.log-fields')?.textContent).toContain('hasWebhook');
    expect(disclosure(entry, 'Stack trace')).toBeUndefined();
    const details = disclosure(entry, 'Details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('pre')?.textContent).toContain('"given_name": "Erika"');
  });

  it('copies the stack trace as stored', async () => {
    const { fixture, entries } = await openLogsTab();
    const copy = vi.spyOn(fixture.componentInstance, 'copyValue').mockResolvedValue();

    const button = disclosure(entries[1], 'Stack trace')!.querySelector<HTMLButtonElement>(
      'button'
    )!;
    expect(button.getAttribute('aria-label')).toMatch(/^Copy stack trace of the entry at \S/);
    button.click();

    expect(copy).toHaveBeenCalledWith(
      'SdJwtError: Status is not valid\n    at checkStatusListEntry'
    );
  });

  it('copies the Details JSON as shown', async () => {
    const { fixture, entries } = await openLogsTab();
    const copy = vi.spyOn(fixture.componentInstance, 'copyValue').mockResolvedValue();

    disclosure(entries[0], 'Details')!.querySelector<HTMLButtonElement>('button')!.click();

    expect(copy).toHaveBeenCalledWith(JSON.stringify({ claims: { given_name: 'Erika' } }, null, 2));
  });
});
