import type { AbstractControl, ValidationErrors } from '@angular/forms';

/** The placeholder as written, and as an encoded URI contains it. */
const SESSION_ID_PLACEHOLDER = /(?:\{|%7[Bb])sessionId(?:\}|%7[Dd])/g;

/** Stands in for the session ID, as in the backend's check. */
const EXAMPLE_SESSION_ID = '00000000-0000-4000-8000-000000000000';

/** Schemes the backend refuses: they run code or read local data. */
const REFUSED_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:']);

/**
 * Why the backend refuses `value` as the redirect URI of a presentation, or
 * null when it accepts it. Mirrors the backend rule: an absolute URI of any
 * scheme but the refused ones, checked with the `{sessionId}` placeholder
 * filled in. Empty means no redirect.
 */
export function presentationRedirectUriProblem(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  let url: URL;
  try {
    url = new URL(value.replace(SESSION_ID_PLACEHOLDER, EXAMPLE_SESSION_ID));
  } catch {
    return 'Not an absolute URI. Write the complete URI with its scheme, such as https://shop.example/done or myapp://done.';
  }
  if (REFUSED_SCHEMES.has(url.protocol)) {
    return `The scheme ${url.protocol} is not allowed. Use https: or the scheme of your app.`;
  }
  return null;
}

export function presentationRedirectUriValidator(
  control: AbstractControl
): ValidationErrors | null {
  const problem = presentationRedirectUriProblem(control.value);
  return problem ? { redirectUri: problem } : null;
}
