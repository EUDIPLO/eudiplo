import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { IssuanceConfigNotReadComponent } from './issuance-config-not-read.component';

@Component({
  imports: [IssuanceConfigNotReadComponent],
  template: `
    <p id="page">
      <app-issuance-config-not-read>names this trust anchor</app-issuance-config-not-read>
    </p>
    <p id="form">
      <app-issuance-config-not-read form>names this trust anchor</app-issuance-config-not-read>
    </p>
  `,
})
class HostComponent {}

describe('IssuanceConfigNotReadComponent', () => {
  function render(id: string): HTMLElement {
    TestBed.configureTestingModule({ imports: [HostComponent], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`#${id}`)!;
  }

  it('says on a page why it did not look, and where the answer is', () => {
    const page = render('page');

    expect(page.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'This page could not find out whether the tenant has an issuance configuration, because the backend did not answer the request for the issuer metadata of the tenant (a proxy has to let /.well-known/openid-credential-issuer through). So with the issuance:manage role it did not read the configuration: that would create a default one for a tenant that has none, and so does opening Issuer Settings. To see whether it names this trust anchor, open Issuer Settings and choose Edit (in guided setup, then Show all settings).'
    );
    const link = page.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/issuance-config');
    expect(link.getAttribute('target')).toBeNull();
    expect(link.textContent?.trim()).toBe('Issuer Settings');
  });

  it('opens Issuer Settings in a new tab from a form, and says so', () => {
    const form = render('form');

    expect(form.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'This form could not find out whether the tenant has an issuance configuration, because the backend did not answer the request for the issuer metadata of the tenant (a proxy has to let /.well-known/openid-credential-issuer through). So with the issuance:manage role it did not read the configuration: that would create a default one for a tenant that has none, and so does opening Issuer Settings. To see whether it names this trust anchor, open Issuer Settings (opens in a new tab) and choose Edit (in guided setup, then Show all settings).'
    );
    const link = form.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/issuance-config');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener');
    expect(link.textContent?.trim()).toBe('Issuer Settings (opens in a new tab)');
  });
});
