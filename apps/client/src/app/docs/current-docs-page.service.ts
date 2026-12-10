import { Injectable, inject, signal } from '@angular/core';
import { type ActivatedRouteSnapshot, NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs/operators';

import { DOCS_ROUTE_DATA_KEY } from './docs-pages';

/**
 * The documentation page of the deepest route that names one, from the root down to the
 * activated leaf. Reads each route's own data, so it does not depend on how Angular
 * inherits data from parent routes.
 */
export function docsPageOf(root: ActivatedRouteSnapshot): string | undefined {
  let page: string | undefined;
  for (let route: ActivatedRouteSnapshot | null = root; route; route = route.firstChild) {
    const own = route.routeConfig?.data?.[DOCS_ROUTE_DATA_KEY];
    if (typeof own === 'string') page = own;
  }
  return page;
}

/** The documentation page of the page that is open, updated after every navigation. */
@Injectable({ providedIn: 'root' })
export class CurrentDocsPageService {
  private readonly router = inject(Router);
  private readonly current = signal(docsPageOf(this.router.routerState.snapshot.root));

  /** The documentation page, as a path below DOCS_BASE_URL, or undefined for none. */
  readonly page = this.current.asReadonly();

  constructor() {
    this.router.events
      .pipe(filter((event) => event instanceof NavigationEnd))
      .subscribe(() => this.current.set(docsPageOf(this.router.routerState.snapshot.root)));
  }
}
