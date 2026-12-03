import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import type { StatusListPublicationDto } from '@eudiplo/sdk-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StatusListManagementService } from '../status-list-management.service';
import {
  PUBLICATIONS_PER_PAGE,
  StatusListPublicationsComponent,
} from './status-list-publications.component';

function publication(
  sequence: number,
  overrides: Partial<StatusListPublicationDto> = {}
): StatusListPublicationDto {
  return {
    eventId: `event-${sequence}`,
    sequence,
    timestamp: '2026-12-01T10:00:00.000Z',
    trigger: 'status_changed',
    listVersion: sequence,
    previousListVersion: sequence - 1,
    iat: 1_764_583_200,
    exp: 1_764_586_800,
    ttl: 3600,
    jwtDigest: `sha-256:${'a'.repeat(63)}${sequence % 10}`,
    cwtDigest: `sha-256:${'b'.repeat(63)}${sequence % 10}`,
    changes: { count: 2, firstSequence: sequence - 2, lastSequence: sequence - 1 },
    ...overrides,
  };
}

describe('StatusListPublicationsComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function render(getPublications: ReturnType<typeof vi.fn>) {
    const snackBar = { open: vi.fn() };
    TestBed.configureTestingModule({
      imports: [StatusListPublicationsComponent],
      providers: [
        { provide: StatusListManagementService, useValue: { getPublications } },
        { provide: MatSnackBar, useValue: snackBar },
      ],
    });
    const fixture = TestBed.createComponent(StatusListPublicationsComponent);
    fixture.componentInstance.listId = 'list-1';
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement, snackBar };
  }

  async function settled(fixture: ComponentFixture<StatusListPublicationsComponent>) {
    await vi.waitFor(() => {
      expect(fixture.componentInstance.loading).toBe(false);
      expect(fixture.componentInstance.loadingMore).toBe(false);
    });
    fixture.detectChanges();
  }

  function rows(element: HTMLElement): string[] {
    return [...element.querySelectorAll('tr.mat-mdc-row')].map(
      (row) => row.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    );
  }

  it('shows a loading state, then the publications newest first', async () => {
    let resolve!: (value: StatusListPublicationDto[]) => void;
    const getPublications = vi.fn(
      () => new Promise<StatusListPublicationDto[]>((r) => (resolve = r))
    );
    const { fixture, element } = render(getPublications);

    expect(element.querySelector('mat-spinner')?.getAttribute('aria-label')).toBe(
      'Loading the publication history'
    );

    resolve([
      publication(9),
      publication(4, {
        trigger: 'created',
        changes: { count: 0, firstSequence: null, lastSequence: null, eventIds: [] },
      }),
    ]);
    await settled(fixture);

    expect(getPublications).toHaveBeenCalledWith('list-1', PUBLICATIONS_PER_PAGE, undefined);
    const [newest, oldest] = rows(element);
    expect(newest).toContain('Status changed');
    expect(newest).toMatch(/Status changed 2 /);
    expect(newest).toContain('sha-256:aaaaaaaaaaaa…');
    expect(oldest).toContain('List created');
    expect(oldest).toMatch(/List created 0 /);
    expect(element.textContent).toContain('2 publications');
    expect(element.querySelector('.paging')).toBeNull();
  });

  it('says so when the list has no recorded publication', async () => {
    const { fixture, element } = render(vi.fn().mockResolvedValue([]));
    await settled(fixture);

    expect(element.querySelector('.empty-state')?.textContent).toContain(
      'No publications recorded yet.'
    );
    expect(element.querySelector('table')).toBeNull();
  });

  it('shows the error and loads again on Retry', async () => {
    const getPublications = vi
      .fn()
      .mockRejectedValueOnce(new Error('Service unavailable'))
      .mockResolvedValueOnce([publication(3)]);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fixture, element } = render(getPublications);
    await settled(fixture);

    expect(element.querySelector('app-load-error')?.textContent).toContain('Service unavailable');
    const retry = [...element.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Retry')
    );
    retry!.click();
    await settled(fixture);

    expect(element.querySelector('app-load-error')).toBeNull();
    expect(rows(element)).toHaveLength(1);
  });

  it('loads older publications before the oldest one shown', async () => {
    const firstPage = Array.from({ length: PUBLICATIONS_PER_PAGE }, (_, i) => publication(100 - i));
    const getPublications = vi
      .fn()
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce([publication(50)]);
    const { fixture, element } = render(getPublications);
    await settled(fixture);

    const loadOlder = element.querySelector<HTMLButtonElement>('.paging button');
    expect(loadOlder?.textContent).toContain('Load older');
    loadOlder!.click();
    await settled(fixture);

    expect(getPublications).toHaveBeenLastCalledWith(
      'list-1',
      PUBLICATIONS_PER_PAGE,
      firstPage.at(-1)!.sequence
    );
    expect(rows(element)).toHaveLength(PUBLICATIONS_PER_PAGE + 1);
    expect(element.querySelector('.paging')).toBeNull();
  });

  it('keeps the shown publications when an older page fails', async () => {
    const getPublications = vi
      .fn()
      .mockResolvedValueOnce(
        Array.from({ length: PUBLICATIONS_PER_PAGE }, (_, i) => publication(100 - i))
      )
      .mockRejectedValueOnce(new Error('Gateway timeout'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fixture, element, snackBar } = render(getPublications);
    await settled(fixture);

    element.querySelector<HTMLButtonElement>('.paging button')!.click();
    await settled(fixture);

    expect(rows(element)).toHaveLength(PUBLICATIONS_PER_PAGE);
    expect(snackBar.open).toHaveBeenCalledWith(
      expect.stringContaining('Gateway timeout'),
      expect.anything(),
      expect.anything()
    );
  });

  it('names each copy button by its token and publication', async () => {
    const { fixture, element } = render(vi.fn().mockResolvedValue([publication(7)]));
    await settled(fixture);

    const buttons = [...element.querySelectorAll('.digest button')];
    const shown = element.querySelector('td.mat-column-timestamp')?.textContent?.trim();
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      `Copy JWT digest of the publication of ${shown}`,
      `Copy CWT digest of the publication of ${shown}`,
    ]);
  });

  it('keeps the rows while Reload reads the newest page, then shows it', async () => {
    let resolveReload!: (value: StatusListPublicationDto[]) => void;
    const getPublications = vi
      .fn()
      .mockResolvedValueOnce([publication(3)])
      .mockImplementationOnce(
        () => new Promise<StatusListPublicationDto[]>((r) => (resolveReload = r))
      );
    const { fixture, element } = render(getPublications);
    await settled(fixture);

    const reload = [...element.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('Reload')
    )!;
    reload.focus();
    reload.click();
    fixture.detectChanges();
    expect(element.querySelector('mat-spinner')).toBeNull();
    expect(rows(element)).toHaveLength(1);
    expect(reload.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(reload);

    resolveReload([publication(5), publication(3)]);
    await vi.waitFor(() => expect(fixture.componentInstance.reloading).toBe(false));
    fixture.detectChanges();
    expect(rows(element)).toHaveLength(2);
  });

  it('says so when Load older finds nothing more', async () => {
    const getPublications = vi
      .fn()
      .mockResolvedValueOnce(
        Array.from({ length: PUBLICATIONS_PER_PAGE }, (_, i) => publication(100 - i))
      )
      .mockResolvedValueOnce([]);
    const { fixture, element, snackBar } = render(getPublications);
    await settled(fixture);

    element.querySelector<HTMLButtonElement>('.paging button')!.click();
    await settled(fixture);

    expect(snackBar.open).toHaveBeenCalledWith('No older publications', 'Close', {
      duration: 3000,
    });
    expect(element.querySelector('.paging')).toBeNull();
    expect(rows(element)).toHaveLength(PUBLICATIONS_PER_PAGE);
  });

  it('drops an older page that a Reload overtook', async () => {
    let resolveOlder!: (value: StatusListPublicationDto[]) => void;
    const firstPage = Array.from({ length: PUBLICATIONS_PER_PAGE }, (_, i) => publication(100 - i));
    const getPublications = vi
      .fn()
      .mockResolvedValueOnce(firstPage)
      .mockImplementationOnce(
        () => new Promise<StatusListPublicationDto[]>((r) => (resolveOlder = r))
      )
      .mockResolvedValueOnce([publication(101)]);
    const { fixture, element } = render(getPublications);
    await settled(fixture);

    element.querySelector<HTMLButtonElement>('.paging button')!.click();
    await vi.waitFor(() => expect(getPublications).toHaveBeenCalledTimes(2));
    await fixture.componentInstance.reload();
    resolveOlder([publication(10)]);
    await settled(fixture);

    expect(rows(element)).toHaveLength(1);
    expect(fixture.componentInstance.loadingMore).toBe(false);
  });
});
