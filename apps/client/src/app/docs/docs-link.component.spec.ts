import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';

import { CurrentDocsPageService } from './current-docs-page.service';
import { DocsLinkComponent } from './docs-link.component';
import { DOCS_BASE_URL } from './docs-pages';

describe('DocsLinkComponent', () => {
  const routePage = signal<string | undefined>('issuance/issuance-policies');

  beforeEach(() => {
    routePage.set('issuance/issuance-policies');
    TestBed.configureTestingModule({
      imports: [DocsLinkComponent],
      providers: [{ provide: CurrentDocsPageService, useValue: { page: routePage } }],
    });
  });

  function render(inputs: { compact?: boolean } = {}) {
    const fixture = TestBed.createComponent(DocsLinkComponent);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('opens the page that the route names in a new tab', () => {
    const link = render().querySelector('a')!;
    expect(link.getAttribute('href')).toBe(`${DOCS_BASE_URL}issuance/issuance-policies`);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener');
    expect(link.textContent).toContain('Documentation');
    expect(link.querySelector('.visually-hidden')?.textContent).toContain('opens in a new tab');
  });

  it('names the compact icon button', () => {
    const link = render({ compact: true }).querySelector('a')!;
    expect(link.getAttribute('aria-label')).toBe('Documentation (opens in a new tab)');
    expect(link.textContent?.trim()).toBe('description');
  });

  it('shows nothing when no page is named', () => {
    routePage.set(undefined);
    expect(render().querySelector('a')).toBeNull();
  });
});
