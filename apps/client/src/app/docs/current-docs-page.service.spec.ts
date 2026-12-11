import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, type ActivatedRouteSnapshot } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, expect, it } from 'vitest';

import { CurrentDocsPageService, docsPageOf } from './current-docs-page.service';

@Component({ template: '' })
class BlankComponent {}

function snapshot(docs: string | undefined, child: ActivatedRouteSnapshot | null) {
  return {
    routeConfig: docs === undefined ? {} : { data: { docs } },
    firstChild: child,
  } as unknown as ActivatedRouteSnapshot;
}

describe('docsPageOf', () => {
  it('takes the page of the deepest route that names one', () => {
    const leaf = snapshot(undefined, null);
    const middle = snapshot('issuance/revocation#manage-status-lists', leaf);
    expect(docsPageOf(snapshot('concepts', middle))).toBe(
      'issuance/revocation#manage-status-lists'
    );
  });

  it('is undefined when no route names a page', () => {
    expect(docsPageOf(snapshot(undefined, snapshot(undefined, null)))).toBeUndefined();
  });
});

describe('CurrentDocsPageService', () => {
  it('follows the navigation', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'policies',
            data: { docs: 'issuance/issuance-policies' },
            children: [{ path: ':id', component: BlankComponent }],
          },
          { path: 'login', component: BlankComponent },
        ]),
      ],
    });
    const harness = await RouterTestingHarness.create();
    const service = TestBed.inject(CurrentDocsPageService);

    await harness.navigateByUrl('/policies/qeaa');
    expect(service.page()).toBe('issuance/issuance-policies');

    await harness.navigateByUrl('/login');
    expect(service.page()).toBeUndefined();
  });
});
