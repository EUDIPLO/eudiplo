import { TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import type { DeferredTransactionDetailDto } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JwtService, type Role } from '../../services/jwt.service';
import { DeferredIssuanceService } from '../deferred-issuance.service';
import { DeferredShowComponent } from './deferred-show.component';

const pending: DeferredTransactionDetailDto = {
  transactionId: 't-1',
  sessionId: 's-1',
  credentialConfigurationId: 'membership',
  status: 'pending',
  awaitingApproval: true,
  datasetDigest: 'digest',
  approvalsRequired: 2,
  approvals: [],
  checks: {
    keyProof: 'verified',
    keyAttestation: 'none',
    walletAttestation: 'none',
    presentation: 'none',
  },
  claims: { town: 'Berlin' },
  createdAt: '2026-12-01T10:00:00Z',
  expiresAt: '2026-12-02T10:00:00Z',
};

async function render(transaction: DeferredTransactionDetailDto, roles: Role[], subject = 'me') {
  const service = {
    get: vi.fn().mockResolvedValue(transaction),
    approve: vi.fn().mockResolvedValue({ ...transaction, status: 'ready' }),
    reject: vi.fn().mockResolvedValue({ ...transaction, status: 'rejected' }),
  };
  TestBed.configureTestingModule({
    imports: [DeferredShowComponent],
    providers: [
      provideRouter([]),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      { provide: DeferredIssuanceService, useValue: service },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { paramMap: convertToParamMap({ transactionId: 't-1' }) } },
      },
      {
        provide: JwtService,
        useValue: {
          hasRole: (role: Role | Role[]) => [role].flat().some((r) => roles.includes(r)),
          getCaller: () => ({ subject, tenantId: 't', roles }),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(DeferredShowComponent);
  fixture.detectChanges();
  await vi.waitFor(() => {
    fixture.detectChanges();
    expect(fixture.componentInstance.transaction).toBeDefined();
  });
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement, service };
}

const button = (element: HTMLElement, name: string) =>
  Array.from(element.querySelectorAll('button')).find((b) => b.textContent?.includes(name));

describe('DeferredShowComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the data and the digest an approver approves', async () => {
    const { element, service } = await render(pending, ['issuance:approve']);
    expect(element.textContent).toContain('"town": "Berlin"');
    expect(element.textContent).toContain('digest');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    button(element, 'Approve')!.click();
    await vi.waitFor(() => expect(service.approve).toHaveBeenCalledWith('t-1', 'digest'));
  });

  it('names the request in the confirmation and sends nothing when it is declined', async () => {
    const { element, service } = await render(pending, ['issuance:approve']);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    button(element, 'Approve')!.click();
    expect(confirm.mock.calls[0][0]).toContain('membership (transaction t-1)');
    expect(service.approve).not.toHaveBeenCalled();
  });

  it('keeps an approver from approving twice with four eyes', async () => {
    const { element, fixture, service } = await render(
      {
        ...pending,
        approvals: [
          { approver: 'client:me', approvedAt: '2026-12-01T11:00:00Z', datasetDigest: 'digest' },
        ],
      },
      ['issuance:approve']
    );
    const approve = button(element, 'Approve')!;
    expect(approve.getAttribute('aria-disabled')).toBe('true');
    expect(fixture.componentInstance.busyTooltip('approve')).toContain('second person');
    approve.click();
    expect(service.approve).not.toHaveBeenCalled();
  });

  it('shows the subject-binding check that held the claims, without values', async () => {
    const { element } = await render(
      {
        ...pending,
        subjectBinding: {
          credentialConfigurationId: 'membership',
          stage: 'deferred_completion',
          outcome: 'mismatch',
          action: 'defer',
          checkedAt: '2026-12-01T11:00:00Z',
          fields: [
            {
              presented: ['family_name'],
              source: ['surname'],
              result: 'mismatch',
              presentedDigest: 'hmac-sha-256:aa',
              sourceDigest: 'hmac-sha-256:bb',
            },
          ],
        },
      },
      ['issuance:approve']
    );
    expect(element.textContent).toContain(
      'The claims differ from the presented credential; held for review'
    );
    expect(element.textContent).toContain('family_name / surname');
    expect(element.textContent).toContain('Differs');
    expect(element.textContent).not.toContain('hmac-sha-256');
  });

  it('shows why a transaction failed', async () => {
    const { element } = await render(
      {
        ...pending,
        status: 'failed',
        awaitingApproval: false,
        claims: null,
        errorMessage: 'Lifetime exhausted',
      },
      ['issuance:approve']
    );
    expect(element.querySelector('[data-testid="deferred-failure"]')?.textContent).toContain(
      'Lifetime exhausted'
    );
    expect(element.textContent).toContain('was not issued');
  });

  it('offers rejecting only to issuance:approve and the session link only to session readers', async () => {
    const { element } = await render(pending, ['issuance:offer']);
    expect(button(element, 'Reject')).toBeUndefined();
    expect(element.textContent).toContain('needs the issuance:approve role');
    expect(element.textContent).toContain('Open the session');

    TestBed.resetTestingModule();
    const approver = await render(pending, ['issuance:approve']);
    expect(button(approver.element, 'Reject')).toBeDefined();
    expect(approver.element.textContent).not.toContain('Open the session');
  });

  it('asks for a reason before rejecting', async () => {
    const { element, fixture, service } = await render(pending, ['issuance:approve']);
    button(element, 'Reject')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.reasonMissing).toBe(true);
    expect(service.reject).not.toHaveBeenCalled();
  });
});
