import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { CredentialConfigService } from '../credential-config.service';
import { CredentialConfigVersionsComponent } from './credential-config-versions.component';

const versions = [
  {
    credentialConfigId: 'pid',
    tenantId: 't',
    version: 2,
    content: { fields: [], lifeTime: 60 },
    createdAt: '2026-12-02T10:00:00Z',
  },
  {
    credentialConfigId: 'pid',
    tenantId: 't',
    version: 1,
    content: { fields: [], lifeTime: 3600 },
    createdAt: '2026-12-01T10:00:00Z',
  },
];

async function render(getVersions: ReturnType<typeof vi.fn>, openAt?: number) {
  TestBed.configureTestingModule({
    imports: [CredentialConfigVersionsComponent],
    providers: [{ provide: CredentialConfigService, useValue: { getVersions } }],
  });
  const fixture = TestBed.createComponent(CredentialConfigVersionsComponent);
  fixture.componentRef.setInput('configId', 'pid');
  fixture.componentRef.setInput('currentVersion', 2);
  if (openAt) fixture.componentRef.setInput('openAt', openAt);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, page: fixture.nativeElement as HTMLElement };
}

describe('CredentialConfigVersionsComponent', () => {
  it('lists the versions newest first with the fields each changed and marks the current one', async () => {
    const { page } = await render(vi.fn().mockResolvedValue(versions));
    const rows = [...page.querySelectorAll('tr.mat-mdc-row')].map((row) =>
      row.textContent?.replace(/\s+/g, ' ').trim()
    );
    expect(rows[0]).toContain('2 Current');
    expect(rows[0]).toContain('lifeTime');
    expect(rows[1]).toContain('Created');
  });

  it('shows the content of a version on request', async () => {
    const { fixture, page } = await render(vi.fn().mockResolvedValue(versions));
    const toggle = page.querySelector<HTMLButtonElement>('button[aria-controls]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(page.querySelector('pre')?.textContent).toContain('"lifeTime": 60');
  });

  it('says when the history cannot be loaded and retries', async () => {
    const getVersions = vi
      .fn()
      .mockRejectedValueOnce({ statusCode: 500, message: 'Down' })
      .mockResolvedValue(versions);
    const { fixture, page } = await render(getVersions);
    expect(page.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load the version history'
    );
    page.querySelector<HTMLButtonElement>('button')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(getVersions).toHaveBeenCalledTimes(2);
    expect(page.querySelectorAll('tr.mat-mdc-row')).toHaveLength(2);
  });

  it('shows nothing for an ID that never had a version', async () => {
    const { page } = await render(
      vi.fn().mockRejectedValue({ statusCode: 404, message: 'No version' })
    );
    expect(page.querySelector('mat-card')).toBeNull();
  });

  it('opens the content of the version a link asks for', async () => {
    const { page } = await render(vi.fn().mockResolvedValue(versions), 1);
    expect(page.querySelector('pre')?.textContent).toContain('"lifeTime": 3600');
  });

  it('does not count reordered keys as a change', async () => {
    const reordered = [
      { ...versions[0], content: { lifeTime: 60, fields: [], config: { b: 1, a: 2 } } },
      { ...versions[1], content: { config: { a: 2, b: 1 }, fields: [], lifeTime: 3600 } },
    ];
    const { fixture } = await render(vi.fn().mockResolvedValue(reordered));
    expect(fixture.componentInstance.changedFields(fixture.componentInstance.versions[0])).toBe(
      'lifeTime'
    );
  });
});
