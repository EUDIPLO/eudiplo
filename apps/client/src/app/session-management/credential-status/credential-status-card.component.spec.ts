import { ApplicationRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import type { CredentialStatusDto } from '@eudiplo/sdk-core';
import { from, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionManagementService } from '../session-management.service';
import { CredentialStatusCardComponent } from './credential-status-card.component';
import { expectAvailable, expectUnavailable } from '../../common/unavailable-action.testing';

describe('CredentialStatusCardComponent', () => {
  let fixture: ComponentFixture<CredentialStatusCardComponent>;
  let sessions: {
    getCredentialStatus: ReturnType<typeof vi.fn>;
    updateCredentialStatus: ReturnType<typeof vi.fn>;
    getStatusChangeReasons: ReturnType<typeof vi.fn>;
    formatDate: SessionManagementService['formatDate'];
  };
  let dialog: { open: ReturnType<typeof vi.fn> };
  let snackBar: { open: ReturnType<typeof vi.fn> };

  const valid: CredentialStatusDto = {
    credentialConfigurationId: 'pid',
    statusListId: 'list-1',
    index: 4,
    status: 0,
    bits: 1,
  };

  /**
   * A dialog that is confirmed with `why`: it makes the change and closes
   * with `true`, or stays open on a failure until the user goes back.
   */
  function confirmedWith(why: Record<string, string> = {}) {
    return (_component: unknown, config: { data: { submit: (w: unknown) => Promise<void> } }) => ({
      afterClosed: () =>
        from(
          config.data.submit(why).then(
            () => true,
            () => false
          )
        ),
    });
  }

  async function render(entries: CredentialStatusDto[], canChange = true): Promise<HTMLElement> {
    sessions.getCredentialStatus.mockResolvedValue(entries);
    fixture = TestBed.createComponent(CredentialStatusCardComponent);
    fixture.componentRef.setInput('sessionId', 'session-1');
    fixture.componentRef.setInput('canChange', canChange);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function buttons(element: HTMLElement): string[] {
    return [...element.querySelectorAll('button')].map((button) => button.textContent!.trim());
  }

  beforeEach(async () => {
    sessions = {
      getCredentialStatus: vi.fn(),
      updateCredentialStatus: vi.fn().mockResolvedValue(undefined),
      getStatusChangeReasons: vi.fn().mockResolvedValue(['fraud', 'custom_code']),
      formatDate: SessionManagementService.prototype.formatDate,
    };
    dialog = { open: vi.fn(confirmedWith()) };
    snackBar = { open: vi.fn() };
    await TestBed.configureTestingModule({
      imports: [CredentialStatusCardComponent],
      providers: [
        { provide: SessionManagementService, useValue: sessions },
        { provide: MatDialog, useValue: dialog },
        { provide: MatSnackBar, useValue: snackBar },
      ],
    }).compileComponents();
  });

  it('renders nothing for a session without credential status', async () => {
    const element = await render([]);

    expect(sessions.getCredentialStatus).toHaveBeenCalledWith('session-1');
    expect(element.querySelector('mat-card')).toBeNull();
  });

  it('says that the status could not be read and shows it after a retry', async () => {
    sessions.getCredentialStatus.mockRejectedValue({ statusCode: 503, message: 'Unavailable' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fixture = TestBed.createComponent(CredentialStatusCardComponent);
    fixture.componentRef.setInput('sessionId', 'session-1');
    fixture.componentRef.setInput('canChange', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    const error = element.querySelector('app-load-error')!;
    expect(error.textContent).toContain('Failed to load the credential status: Unavailable');
    expect(error.textContent).toContain('cannot be revoked, suspended or reinstated here');
    expect(buttons(element)).toEqual(['refresh Retry']);

    sessions.getCredentialStatus.mockResolvedValue([valid]);
    const retry = element.querySelector<HTMLButtonElement>('app-load-error button')!;
    retry.focus();
    retry.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      TestBed.inject(ApplicationRef).tick();
      expect(element.querySelector('app-load-error')).toBeNull();
      // The focused Retry is gone with its card, so the card title takes the focus.
      expect(document.activeElement?.textContent?.trim()).toBe('Credential Status');
    });
    expect(element.textContent).toContain('1 valid');
    expect(buttons(element)).toContain('block Revoke');
  });

  it('says there is no status after a retry that finds none, instead of losing the focus', async () => {
    sessions.getCredentialStatus.mockRejectedValue({ statusCode: 503, message: 'Unavailable' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fixture = TestBed.createComponent(CredentialStatusCardComponent);
    fixture.componentRef.setInput('sessionId', 'session-1');
    fixture.componentRef.setInput('canChange', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    sessions.getCredentialStatus.mockResolvedValue([]);
    const retry = element.querySelector<HTMLButtonElement>('app-load-error button')!;
    retry.focus();
    retry.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      TestBed.inject(ApplicationRef).tick();
      expect(element.querySelector('app-load-error')).toBeNull();
      expect(document.activeElement?.textContent?.trim()).toBe('Credential Status');
    });
    expect(element.querySelector('.no-status')?.textContent?.trim()).toBe(
      'No credential of this session is in a status list.'
    );
    expect(buttons(element)).toEqual([]);

    // A new status of the same session keeps the card and its focused title.
    fixture.componentRef.setInput('sessionStatus', 'completed');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector('.no-status')).not.toBeNull();

    // Another session without status entries hides the card, as on a first load.
    fixture.componentRef.setInput('sessionId', 'session-2');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(sessions.getCredentialStatus).toHaveBeenLastCalledWith('session-2');
    });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector('.no-status')).toBeNull();
  });

  it('leaves the hint about changes out for a caller that may only read the status', async () => {
    sessions.getCredentialStatus.mockRejectedValue({ statusCode: 503, message: 'Unavailable' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fixture = TestBed.createComponent(CredentialStatusCardComponent);
    fixture.componentRef.setInput('sessionId', 'session-1');
    fixture.componentRef.setInput('canChange', false);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const error = (fixture.nativeElement as HTMLElement).querySelector('app-load-error')!;
    expect(error.textContent).toContain('Failed to load the credential status');
    expect(error.textContent).not.toContain('cannot be revoked');
  });

  it('shows the status and only the changes the list allows', async () => {
    const element = await render([valid]);

    expect(element.textContent).toContain('1 valid');
    expect(buttons(element).map((text) => text.replace(/^\w+\s+/, ''))).toEqual(['Revoke']);
  });

  it('shows when the status of a configuration last changed', async () => {
    const changedAt = '2026-10-25T14:03:00.000Z';
    const element = await render([{ ...valid, status: 1, statusUpdatedAt: changedAt }]);
    const shown = new Date(changedAt).toLocaleString();

    expect(element.querySelector('.last-changed')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      `Last change: list-1 #4 revoked, ${shown}`
    );
    expect(fixture.componentInstance.entryTooltip(fixture.componentInstance.groups[0])).toBe(
      `list-1 #4: revoked (changed ${shown})`
    );
  });

  it('shows no change time for a status that never changed', async () => {
    const element = await render([valid]);

    expect(element.querySelector('.last-changed')).toBeNull();
    expect(fixture.componentInstance.entryTooltip(fixture.componentInstance.groups[0])).toBe(
      'list-1 #4: valid'
    );
  });

  it('shows the status without changes to a caller that may only read it', async () => {
    const element = await render([valid], false);

    expect(element.textContent).toContain('1 valid');
    expect(buttons(element)).toEqual([]);
    expect(element.textContent).toContain('needs the credentials:status or issuance:manage role');
  });

  function revokeButton(element: HTMLElement): HTMLButtonElement {
    return [...element.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Revoke')
    )!;
  }

  it('keeps the actions focusable while a change runs: a second click sends one request', async () => {
    sessions.updateCredentialStatus.mockReturnValue(new Promise(() => undefined));
    const element = await render([valid]);
    const revoke = revokeButton(element);
    expectAvailable(fixture, revoke);

    revoke.click();
    fixture.detectChanges();
    await vi.waitFor(() => expect(sessions.updateCredentialStatus).toHaveBeenCalled());
    revoke.click();
    fixture.detectChanges();

    expect(dialog.open).toHaveBeenCalledOnce();
    expect(sessions.updateCredentialStatus).toHaveBeenCalledOnce();
    expectUnavailable(fixture, revoke, 'Changing the credential status…');
  });

  it('keeps the actions unavailable until the changed status is shown', async () => {
    const element = await render([valid]);
    sessions.getCredentialStatus.mockReturnValue(new Promise(() => undefined));
    const revoke = revokeButton(element);

    revoke.click();
    await vi.waitFor(() => expect(sessions.getCredentialStatus).toHaveBeenCalledTimes(2));
    fixture.detectChanges();

    expect(sessions.updateCredentialStatus).toHaveBeenCalledOnce();
    expectUnavailable(fixture, revoke, 'Changing the credential status…');
  });

  it('moves the focus to the card title when the used action goes away with the change', async () => {
    const element = await render([valid]);
    sessions.getCredentialStatus.mockResolvedValue([{ ...valid, status: 1 }]);
    const revoke = revokeButton(element);
    revoke.focus();

    revoke.click();
    await vi.waitFor(() => expect(sessions.getCredentialStatus).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(revokeButton(element)).toBeUndefined();
    });

    await vi.waitFor(() =>
      expect(document.activeElement?.textContent?.trim()).toBe('Credential Status')
    );
  });

  it('revokes the credentials of a configuration after confirmation and reads the status again', async () => {
    await render([valid]);
    sessions.getCredentialStatus.mockResolvedValue([{ ...valid, status: 1 }]);

    const component = fixture.componentInstance;
    component.change(component.groups[0], 1);
    await vi.waitFor(() => expect(sessions.getCredentialStatus).toHaveBeenCalledTimes(2));

    expect(dialog.open.mock.lastCall?.[1].data).toEqual({
      status: 1,
      credentialConfigurationId: 'pid',
      count: 1,
      reasons: ['fraud', 'custom_code'],
      defaultReasons: false,
      // The session belongs to no refresh grant.
      refreshGrant: false,
      submit: expect.any(Function),
    });
    expect(sessions.updateCredentialStatus).toHaveBeenCalledWith('session-1', 1, 'pid', {});
    await vi.waitFor(() => expect(component.groups[0].canRevoke).toBe(false));
  });

  it('tells the dialog when the session belongs to a refresh grant', async () => {
    await render([valid]);
    fixture.componentRef.setInput('refreshGrantId', 'grant-1');

    fixture.componentInstance.change(fixture.componentInstance.groups[0], 1);
    await vi.waitFor(() => expect(dialog.open).toHaveBeenCalled());

    expect(dialog.open.mock.lastCall?.[1].data.refreshGrant).toBe(true);
  });

  it('sends the reason and comment chosen in the dialog', async () => {
    await render([valid]);
    const why = { reason: 'fraud', comment: 'Reported by the bank' };
    dialog.open.mockImplementation(confirmedWith(why));

    fixture.componentInstance.change(fixture.componentInstance.groups[0], 1);
    await vi.waitFor(() => expect(sessions.updateCredentialStatus).toHaveBeenCalled());

    expect(sessions.updateCredentialStatus).toHaveBeenCalledWith('session-1', 1, 'pid', why);
  });

  it('shows the reason and requester of the last change', async () => {
    const element = await render([
      {
        ...valid,
        status: 1,
        statusUpdatedAt: '2026-12-01T10:00:00Z',
        cause: 'api',
        reason: 'attribute_invalid',
        comment: 'Wrong birth date',
        changedBy: { type: 'user', id: 'alice', display: 'web-client' },
      },
    ]);

    const text = element.querySelector('.last-changed')?.textContent ?? '';
    expect(text).toContain('Reason: Attribute no longer valid');
    expect(text).toContain('By: User alice via web-client');
    expect(text).toContain('Wrong birth date');
  });

  it('says what caused an automatic change', async () => {
    const element = await render([
      {
        ...valid,
        status: 1,
        statusUpdatedAt: '2026-12-01T10:00:00Z',
        cause: 'active_credentials',
        reason: 'other',
        changedBy: { type: 'system' },
      },
    ]);

    const text = element.querySelector('.last-changed')?.textContent ?? '';
    expect(text).toContain('Replaced by a newer credential');
    expect(text).toContain('By: System');
  });

  it('says when reconciling re-applied a change from the event register', async () => {
    const element = await render([
      {
        ...valid,
        status: 1,
        statusUpdatedAt: '2026-12-01T10:00:00Z',
        cause: 'reconcile',
        reason: 'fraud',
        changedBy: { type: 'system' },
      },
    ]);

    const text = element.querySelector('.last-changed')?.textContent ?? '';
    expect(text).toContain('Re-applied from the event register');
    expect(text).toContain('By: System');
  });

  it('offers the default reason codes when the configured ones cannot be read', async () => {
    sessions.getStatusChangeReasons.mockRejectedValue(new Error('offline'));
    await render([valid]);

    await fixture.componentInstance.change(fixture.componentInstance.groups[0], 1);

    expect(dialog.open.mock.lastCall?.[1].data).toMatchObject({
      reasons: expect.arrayContaining(['subject_request']),
      defaultReasons: true,
    });
  });

  it('changes nothing when the dialog is dismissed', async () => {
    await render([valid]);
    dialog.open.mockReturnValue({ afterClosed: () => of(false) });

    await fixture.componentInstance.change(fixture.componentInstance.groups[0], 1);

    expect(sessions.updateCredentialStatus).not.toHaveBeenCalled();
    expect(sessions.getCredentialStatus).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.updating).toBe(false);
  });

  it('reads the status again after a failed attempt, without a success message', async () => {
    await render([valid]);
    sessions.updateCredentialStatus.mockRejectedValue({ statusCode: 409, message: 'final' });

    await fixture.componentInstance.change(fixture.componentInstance.groups[0], 0);
    await vi.waitFor(() => expect(sessions.getCredentialStatus).toHaveBeenCalledTimes(2));

    expect(snackBar.open).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(fixture.componentInstance.updating).toBe(false));
  });
});
