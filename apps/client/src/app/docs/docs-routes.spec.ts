import type { Route, Routes } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { routes } from '../app.routes';
import { RoleGuard } from '../guards/roles.guard';
import { DOCS_PAGES, DOCS_ROUTE_DATA_KEY } from './docs-pages';

/** Pages that need no documentation page of their own: the login and the not-found page. */
const WITHOUT_DOCS = new Set(['login', '**']);

interface Page {
  path: string;
  docs: unknown;
}

/** Every route that shows a component, with the documentation page it names or inherits. */
function pagesOf(list: Routes, parent = '', inherited?: unknown): Page[] {
  return list.flatMap((route) => {
    if (route.redirectTo !== undefined) return [];
    const path = [parent, route.path].filter(Boolean).join('/');
    const docs = route.data?.[DOCS_ROUTE_DATA_KEY] ?? inherited;
    const own = route.component || route.loadComponent ? [{ path, docs }] : [];
    return [...own, ...pagesOf(route.children ?? [], path, docs)];
  });
}

// scripts/check-docs-links.mts checks that each of these pages exists in apps/docs.
describe('Documentation pages of the routes', () => {
  const pages = pagesOf(routes);

  it('finds the pages of the feature routes', () => {
    expect(pages.map((page) => page.path)).toContain('issuance-policies/:id/edit');
  });

  it('names a documentation page for every page', () => {
    const missing = pages.filter((page) => !page.docs && !WITHOUT_DOCS.has(page.path));
    expect(missing.map((page) => page.path)).toEqual([]);
  });

  it('names only pages from DOCS_PAGES', () => {
    const known = new Set<unknown>(Object.values(DOCS_PAGES));
    const unknown = pages.filter((page) => page.docs !== undefined && !known.has(page.docs));
    expect(unknown).toEqual([]);
  });

  // A route that spreads requireRole(...) and then sets its own data loses the role.
  it('keeps the role of every route that RoleGuard protects', () => {
    const withoutRole: string[] = [];
    const visit = (list: Routes, parent = '') => {
      for (const route of list as Route[]) {
        const path = [parent, route.path].filter(Boolean).join('/');
        if (route.canActivate?.includes(RoleGuard) && route.data?.['role'] === undefined) {
          withoutRole.push(path);
        }
        visit(route.children ?? [], path);
      }
    };
    visit(routes);
    expect(withoutRole).toEqual([]);
  });

  it.each([
    ['issuance-policies', DOCS_PAGES.issuancePolicies],
    ['issuance-policies/:id', DOCS_PAGES.issuancePolicies],
    ['status-lists', DOCS_PAGES.statusLists],
    ['status-lists/publication', DOCS_PAGES.statusListPublication],
    ['session-management', DOCS_PAGES.sessions],
    ['session-management/config', DOCS_PAGES.sessionSettings],
  ])('opens the right page for %s', (path, docs) => {
    expect(pages.find((page) => page.path === path)?.docs).toBe(docs);
  });
});
