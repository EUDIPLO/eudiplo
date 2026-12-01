import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WebhookSigningSecretDialogComponent } from './webhook-signing-secret-dialog.component';

describe('WebhookSigningSecretDialogComponent', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function render() {
    TestBed.configureTestingModule({
      imports: [WebhookSigningSecretDialogComponent],
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: { endpoint: 'Order events', signingSecret: 'whsec_c2VjcmV0' },
        },
        { provide: MatDialogRef, useValue: { close: vi.fn() } },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(WebhookSigningSecretDialogComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('shows the secret once, with a copy button and how the receiver uses it', () => {
    const page = render();

    expect(page.querySelector('.credential .label')?.textContent).toBe(
      'Signing secret of Order events'
    );
    expect(page.querySelector('.value.secret')?.textContent).toBe('whsec_c2VjcmV0');
    expect(page.querySelector('.credential button')?.getAttribute('aria-label')).toBe(
      'Copy signing secret'
    );
    expect(page.querySelector('[role="note"]')?.textContent).toContain('shown only once');
    expect(page.querySelector('.hint')?.textContent).toContain('webhook-signature');
  });

  it('copies the secret to the clipboard', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const page = render();

    page.querySelector<HTMLButtonElement>('.credential button')!.click();

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('whsec_c2VjcmV0'));
  });
});
