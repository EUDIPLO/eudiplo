import { AbstractControl, ValidationErrors } from '@angular/forms';

// A quick shape check before the request; the backend parses the certificate
// in full where it uses it and reports what is wrong with it.

const PEM_BEGIN = '-----BEGIN CERTIFICATE-----';
const PEM_END = '-----END CERTIFICATE-----';

const DER_SEQUENCE = 0x30;
const DER_BIT_STRING = 0x03;

/**
 * The bodies of the PEM certificate blocks in `value`, or the whole value when
 * it has none. Text outside the blocks is ignored, as OpenSSL and the backend
 * ignore it: `openssl pkcs12` writes `Bag Attributes`, `subject=` and
 * `issuer=` lines, `openssl s_client -showcerts` a line per certificate.
 * Undefined when a block is not closed or base64 is outside the blocks.
 * Searches with indexOf, not a regular expression, so the time stays linear
 * in the length of the value.
 */
function pemBodies(value: string): string[] | undefined {
  if (!value.includes(PEM_BEGIN)) return [value];
  const bodies: string[] = [];
  let offset = 0;
  while (true) {
    const begin = value.indexOf(PEM_BEGIN, offset);
    if (holdsBase64Line(value.slice(offset, begin === -1 ? undefined : begin))) return undefined;
    if (begin === -1) return bodies;
    const end = value.indexOf(PEM_END, begin + PEM_BEGIN.length);
    if (end === -1) return undefined;
    bodies.push(value.slice(begin + PEM_BEGIN.length, end));
    offset = end + PEM_END.length;
  }
}

/**
 * Whether text outside the PEM blocks has a line of base64 only, such as a
 * certificate pasted as base64 DER next to PEM blocks. That would be dropped
 * without a word, so the value is refused instead; OpenSSL's lines have spaces,
 * `=` or `:` in them and are short.
 */
function holdsBase64Line(text: string): boolean {
  return text.split('\n').some((line) => /^[A-Za-z0-9+/]{40,}={0,2}$/.test(line.trim()));
}

/** The tag of the DER element at `offset` and where its content starts and ends. */
function readDerElement(
  der: Uint8Array,
  offset: number,
  limit: number
): { tag: number; start: number; end: number } | undefined {
  if (offset + 2 > limit) return undefined;
  let length = der[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    // Long form. DER has no indefinite length (0x80), and four length bytes
    // are more than any certificate needs.
    const lengthBytes = length & 0x7f;
    if (lengthBytes === 0 || lengthBytes > 4 || start + lengthBytes > limit) return undefined;
    length = 0;
    for (let i = 0; i < lengthBytes; i++) {
      length = length * 256 + der[start + i];
    }
    start += lengthBytes;
  }
  const end = start + length;
  return end <= limit ? { tag: der[offset], start, end } : undefined;
}

/**
 * Walks DER bytes that hold X.509 certificates one after the other. Each must
 * have the outer shape of RFC 5280, section 4.1: a SEQUENCE of tbsCertificate
 * (SEQUENCE), signatureAlgorithm (SEQUENCE) and signatureValue (BIT STRING).
 * Returns the DER of each certificate, or undefined for anything else.
 */
function readDerCertificates(der: Uint8Array): Uint8Array[] | undefined {
  const certificates: Uint8Array[] = [];
  let offset = 0;
  while (offset < der.length) {
    const certificate = readDerElement(der, offset, der.length);
    if (certificate?.tag !== DER_SEQUENCE) return undefined;
    let field = certificate.start;
    for (const tag of [DER_SEQUENCE, DER_SEQUENCE, DER_BIT_STRING]) {
      const element = readDerElement(der, field, certificate.end);
      if (element?.tag !== tag) return undefined;
      field = element.end;
    }
    if (field !== certificate.end) return undefined;
    certificates.push(der.subarray(offset, certificate.end));
    offset = certificate.end;
  }
  return certificates.length ? certificates : undefined;
}

/** The base64 of `bytes`. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Reads the X.509 certificates in a value of PEM blocks or base64 DER, each
 * as base64 DER, in their order. Text outside PEM blocks is ignored; base64
 * may contain line breaks. Two base64 DER certificates
 * written one after the other count as two when the first has no `=` padding,
 * and are malformed otherwise. Returns undefined when the value is empty or
 * not made of certificates. Only the outer structure of each certificate is
 * checked.
 */
export function readCertificates(value: string): string[] | undefined {
  const bodies = pemBodies(value);
  if (!bodies) return undefined;
  const certificates: string[] = [];
  for (const body of bodies) {
    const base64 = body.replace(/\s/g, '');
    if (!base64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) {
      return undefined;
    }
    const der = readDerCertificates(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    if (!der) return undefined;
    certificates.push(...der.map(toBase64));
  }
  return certificates.length ? certificates : undefined;
}

/** A certificate in base64 DER as a PEM block of 64-character lines. */
export function certificatePem(base64Der: string): string {
  const lines = base64Der.match(/.{1,64}/g) ?? [];
  return `${PEM_BEGIN}\n${lines.join('\n')}\n${PEM_END}`;
}

/** Whether a field takes one certificate or a chain of them. */
export type CertificateMode = 'single' | 'chain';

/** The form a field that takes one certificate sends; a chain is always PEM. */
export type CertificateFormat = 'base64Der' | 'pem';

/**
 * The certificates of a value of PEM blocks or base64 DER in the form a field
 * sends: one certificate as base64 DER or PEM, a chain as PEM blocks
 * separated by line breaks. Undefined when the value does not have the certificates the mode
 * allows, so the field keeps what was entered and its validator says why.
 */
export function normalizeCertificates(
  value: string,
  mode: CertificateMode,
  format: CertificateFormat
): string | undefined {
  const certificates = readCertificates(value);
  if (!certificates) return undefined;
  if (mode === 'chain') return certificates.map(certificatePem).join('\n');
  if (certificates.length > 1) return undefined;
  return format === 'pem' ? certificatePem(certificates[0]) : certificates[0];
}

/**
 * The base64 DER of a certificate in base64 DER or PEM, the form the backend
 * stores. Send this instead of the raw value of a field that
 * `certificateValidator` accepted.
 */
export function certificateBase64(value: string): string {
  return readCertificates(value)?.[0] ?? value;
}

/**
 * Accepts exactly one X.509 certificate in base64 DER or PEM, by the rule the
 * backend applies to x509 trusted authorities. It checks the outer structure
 * of the certificate, not its contents. An empty value passes, so combine it
 * with `Validators.required`. The error keys are `certificate` for a value
 * that is not a certificate and `multipleCertificates` (with the `count`) for
 * a chain or several certificates.
 */
export function certificateValidator(control: AbstractControl): ValidationErrors | null {
  const value = `${control.value ?? ''}`;
  if (!value) return null;
  const certificates = readCertificates(value);
  if (!certificates) return { certificate: true };
  return certificates.length > 1 ? { multipleCertificates: { count: certificates.length } } : null;
}

/**
 * Accepts one or more X.509 certificates in base64 DER or PEM, such as a
 * certificate chain. Like `certificateValidator`, it checks the outer
 * structure only and lets an empty value pass; the error key is `certificate`.
 */
export function certificateChainValidator(control: AbstractControl): ValidationErrors | null {
  const value = `${control.value ?? ''}`;
  if (!value) return null;
  return readCertificates(value) ? null : { certificate: true };
}
