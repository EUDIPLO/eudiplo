import { Component } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { describe, expect, it, vi } from 'vitest';

import {
  OTHER_TEST_ROOT_CERTIFICATE_PEM,
  pemToBase64Der,
  TEST_ROOT_CERTIFICATE_PEM,
} from '../certificate-validator.testing';
import { CertificateInputComponent } from './certificate-input.component';

const root = pemToBase64Der(TEST_ROOT_CERTIFICATE_PEM);
const other = pemToBase64Der(OTHER_TEST_ROOT_CERTIFICATE_PEM);
const rootPem = TEST_ROOT_CERTIFICATE_PEM.trim();
const otherPem = OTHER_TEST_ROOT_CERTIFICATE_PEM.trim();

function derFile(base64: string, name: string): File {
  return new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name);
}

@Component({
  imports: [ReactiveFormsModule, CertificateInputComponent],
  template: `<app-certificate-input
    label="Signer certificate"
    inputId="signer"
    [mode]="mode"
    [format]="format"
    requiredMessage="Enter the signer certificate."
    [formControl]="control"
  />`,
})
class ReactiveHostComponent {
  control = new FormControl('', { nonNullable: true, validators: Validators.required });
  mode: 'single' | 'chain' = 'single';
  format: 'base64Der' | 'pem' = 'base64Der';
}

@Component({
  imports: [FormsModule, CertificateInputComponent],
  template: `<app-certificate-input
    label="Verification certificate"
    [(ngModel)]="value"
    [ngModelOptions]="{ standalone: true }"
  />`,
})
class NgModelHostComponent {
  value = '';
}

describe('CertificateInputComponent', () => {
  function render(setup: (host: ReactiveHostComponent) => void = () => {}) {
    TestBed.configureTestingModule({ imports: [ReactiveHostComponent] });
    const fixture = TestBed.createComponent(ReactiveHostComponent);
    setup(fixture.componentInstance);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      host: fixture.componentInstance,
      element,
      textarea: element.querySelector('textarea') as HTMLTextAreaElement,
    };
  }

  function type(fixture: ComponentFixture<unknown>, textarea: HTMLTextAreaElement, text: string) {
    textarea.value = text;
    textarea.dispatchEvent(new Event('input'));
    textarea.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
  }

  async function choose(fixture: ComponentFixture<unknown>, files: File[]) {
    const input = (fixture.nativeElement as HTMLElement).querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change'));
    const field = fixture.debugElement.children[0].componentInstance as CertificateInputComponent;
    await vi.waitFor(() => expect(field.text.value || field.fileError).toBeTruthy());
    fixture.detectChanges();
  }

  function error(element: HTMLElement): string | undefined {
    return element.querySelector('mat-error')?.textContent?.trim();
  }

  it('gives the control base64 DER for a pasted PEM certificate and keeps the text', () => {
    const { fixture, host, textarea } = render();

    type(fixture, textarea, TEST_ROOT_CERTIFICATE_PEM);

    expect(host.control.value).toBe(root);
    expect(host.control.valid).toBe(true);
    expect(host.control.dirty).toBe(true);
    expect(textarea.value).toBe(TEST_ROOT_CERTIFICATE_PEM);
  });

  it('gives the control PEM for pasted base64 DER when the field sends PEM', () => {
    const { fixture, host, textarea } = render((h) => (h.format = 'pem'));

    type(fixture, textarea, root.replace(/.{64}/g, '$&\n'));

    expect(host.control.value).toBe(rootPem);
  });

  it('reads a DER certificate file into the same value as the pasted certificate', async () => {
    const { fixture, host, textarea } = render();

    await choose(fixture, [derFile(root, 'signer.cer')]);

    expect(host.control.value).toBe(root);
    expect(host.control.dirty).toBe(true);
    expect(host.control.touched).toBe(true);
    expect(textarea.value).toBe(rootPem);
  });

  it('reads a chain from several files, PEM and DER, in their order', async () => {
    const { fixture, host, element } = render((h) => {
      h.mode = 'chain';
      h.format = 'pem';
    });
    const input = element.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.multiple).toBe(true);

    await choose(fixture, [
      new File([TEST_ROOT_CERTIFICATE_PEM], 'leaf.pem'),
      derFile(other, 'ca.der'),
    ]);

    expect(host.control.value).toBe(`${rootPem}\n${otherPem}`);
    expect(host.control.valid).toBe(true);
  });

  it('gives a chain pasted as base64 DER to the control as PEM blocks', () => {
    const { fixture, host, textarea } = render((h) => (h.mode = 'chain'));
    const der = [...atob(root), ...atob(other)].join('');

    type(fixture, textarea, btoa(der));

    expect(host.control.value).toBe(`${rootPem}\n${otherPem}`);
  });

  it('keeps a value that is not a certificate and says why', () => {
    const { fixture, host, element, textarea } = render();

    type(fixture, textarea, 'not a certificate');

    expect(host.control.value).toBe('not a certificate');
    expect(host.control.hasError('certificate')).toBe(true);
    expect(error(element)).toBe(
      'Enter one X.509 certificate as PEM or Base64 DER, or load a certificate file.'
    );
  });

  it('refuses a chain in a field for one certificate', () => {
    const { fixture, host, element, textarea } = render();

    type(fixture, textarea, TEST_ROOT_CERTIFICATE_PEM + OTHER_TEST_ROOT_CERTIFICATE_PEM);

    expect(host.control.hasError('multipleCertificates')).toBe(true);
    expect(error(element)).toBe('Enter only one certificate, not a chain.');
  });

  it('says what is missing in an empty required field once it was left', () => {
    const { fixture, element, textarea } = render();
    expect(error(element)).toBeUndefined();
    expect(textarea.required).toBe(true);

    textarea.dispatchEvent(new Event('blur'));
    fixture.detectChanges();

    expect(error(element)).toBe('Enter the signer certificate.');
  });

  it("shows the backend's issue before its own", () => {
    const { fixture, host, element } = render((h) => h.control.setValue(root));

    host.control.setErrors({ server: 'The certificate has expired.' });
    host.control.markAsTouched();
    fixture.detectChanges();

    expect(error(element)).toBe('The certificate has expired.');
  });

  it('does not read a file larger than any certificate file', async () => {
    const { fixture, host, element } = render((h) => h.control.setValue(root));

    await choose(fixture, [new File([new Uint8Array(1024 * 1024 + 1)], 'backup.zip')]);

    expect(host.control.value).toBe(root);
    expect(host.control.invalid).toBe(true);
    expect(error(element)).toBe(
      'backup.zip is larger than 1 MiB, which no certificate file is. Choose another file or edit the field.'
    );
  });

  it('keeps the control invalid after a file that cannot be read, until the text changes', async () => {
    const { fixture, host, element, textarea } = render((h) => h.control.setValue(root));
    const unreadable = new File([TEST_ROOT_CERTIFICATE_PEM], 'gone.pem');
    unreadable.arrayBuffer = () => Promise.reject(new Error('NotReadableError'));

    await choose(fixture, [unreadable]);
    await vi.waitFor(() => expect(host.control.hasError('file')).toBe(true));
    fixture.detectChanges();

    expect(error(element)).toBe(
      'gone.pem could not be read. Choose another file or edit the field.'
    );

    type(fixture, textarea, TEST_ROOT_CERTIFICATE_PEM);

    expect(host.control.valid).toBe(true);
  });

  it('shows a stored value and locks the field and its file button when disabled', () => {
    const { fixture, host, element, textarea } = render((h) => h.control.setValue(root));

    expect(textarea.value).toBe(root);
    host.control.disable();
    fixture.detectChanges();

    expect(textarea.disabled).toBe(true);
    const button = element.querySelector('button') as HTMLButtonElement;
    // Keeps focus, so its tooltip can say why.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    const picker = element.querySelector('input[type="file"]') as HTMLInputElement;
    const click = vi.spyOn(picker, 'click');
    button.click();
    expect(click).not.toHaveBeenCalled();
  });

  it('ignores files chosen while the field is disabled', async () => {
    const { fixture, host, element } = render((h) => h.control.setValue(root));
    host.control.disable();
    fixture.detectChanges();
    const input = element.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [derFile(other, 'other.cer')] });

    input.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    const field = fixture.debugElement.children[0].componentInstance as CertificateInputComponent;
    expect(host.control.value).toBe(root);
    expect(field.fileError).toBe('');
  });

  it('names its file button after the field', () => {
    const { element } = render();

    expect(element.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Load Certificate File for Signer certificate'
    );
    expect(element.querySelector('#signer-file')).not.toBeNull();
  });

  it('works with ngModel', async () => {
    TestBed.configureTestingModule({ imports: [NgModelHostComponent] });
    const fixture = TestBed.createComponent(NgModelHostComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const textarea = (fixture.nativeElement as HTMLElement).querySelector(
      'textarea'
    ) as HTMLTextAreaElement;

    type(fixture, textarea, TEST_ROOT_CERTIFICATE_PEM);

    expect(fixture.componentInstance.value).toBe(root);
  });
});
