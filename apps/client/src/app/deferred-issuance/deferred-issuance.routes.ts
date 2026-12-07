import type { Routes } from '@angular/router';

export const deferredIssuanceRoutes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./deferred-list/deferred-list.component').then((m) => m.DeferredListComponent),
  },
  {
    path: ':transactionId',
    loadComponent: () =>
      import('./deferred-show/deferred-show.component').then((m) => m.DeferredShowComponent),
  },
];
