import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { describe, expect, it, vi } from 'vitest';
import { CredentialStatusDialogComponent } from './credential-status-dialog.component';

describe('CredentialStatusDialogComponent', () => {
  function create(
    status = 1,
    submit = vi.fn().mockResolvedValue(undefined),
    refreshGrant?: boolean
  ) {
    const dialogRef = { close: vi.fn(), disableClose: false };
    TestBed.configureTestingModule({
      imports: [CredentialStatusDialogComponent],
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            status,
            credentialConfigurationId: 'pid',
            count: 2,
            reasons: ['fraud', 'custom_code'],
            refreshGrant,
            submit,
          },
        },
        { provide: MatDialogRef, useValue: dialogRef },
      ],
    });
    const fixture = TestBed.createComponent(CredentialStatusDialogComponent);
    fixture.detectChanges();
    return { fixture, dialog: fixture.componentInstance, dialogRef, submit };
  }

  it('makes the change with no reason by default and closes', async () => {
    const { dialog, dialogRef, submit } = create();

    await dialog.confirm();

    expect(submit).toHaveBeenCalledWith({});
    expect(dialogRef.close).toHaveBeenCalledWith(true);
  });

  it('makes the change with the chosen reason and the trimmed comment', async () => {
    const { dialog, submit } = create();
    dialog.reason.setValue('fraud');
    dialog.comment.setValue('  Reported by the bank  ');

    await dialog.confirm();

    expect(submit).toHaveBeenCalledWith({ reason: 'fraud', comment: 'Reported by the bank' });
  });

  it('stays open with the input and the error when the change fails', async () => {
    const submit = vi
      .fn()
      .mockRejectedValue({ statusCode: 400, message: 'Unknown reason "fraud"' });
    const { fixture, dialog, dialogRef } = create(1, submit);
    dialog.comment.setValue('Reported by the bank');

    await dialog.confirm();
    fixture.detectChanges();

    expect(dialogRef.close).not.toHaveBeenCalled();
    expect(dialogRef.disableClose).toBe(false);
    expect(dialog.comment.value).toBe('Reported by the bank');
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain(
      'Unknown reason'
    );
  });

  it('offers the configured reason codes, with labels for the known ones', async () => {
    const { fixture } = create();
    fixture.nativeElement.querySelector('mat-select').click();
    fixture.detectChanges();
    await fixture.whenStable();

    const options = [...document.querySelectorAll('mat-option')].map((o) => o.textContent?.trim());
    expect(options).toEqual(['No reason given', 'Fraud', 'custom_code']);
  });

  it('asks for the reason of a reinstatement', () => {
    const { fixture } = create(0);
    expect(fixture.nativeElement.textContent).toContain('Reason for reinstating');
    expect(fixture.nativeElement.textContent).toContain('Reinstate 2 credentials?');
  });

  it('says that a revocation or suspension stops the refresh grant of the session', () => {
    expect(create(1, undefined, true).fixture.nativeElement.textContent).toContain(
      'stops working for good'
    );
    TestBed.resetTestingModule();
    expect(create(2, undefined, true).fixture.nativeElement.textContent).toContain(
      'while any credential of the grant is suspended'
    );
    TestBed.resetTestingModule();
    expect(create(1).fixture.nativeElement.textContent).not.toContain('refresh token');
  });
});
