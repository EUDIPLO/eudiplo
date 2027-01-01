// Interfaces for credential configuration forms

export interface DisplayFormValue {
  name: string;
  description?: string;
  locale: string;
  background_color?: string;
  text_color?: string;
  logo?: {
    uri?: string;
    url?: string;
  };
  background_image?: {
    uri?: string;
    url?: string;
  };
}

/** Key attestation levels (HAIP) the form offers, with the names both pages show. */
export const KEY_ATTESTATION_LEVELS = [
  { label: 'ISO 18045 High', value: 'iso_18045_high' },
  { label: 'ISO 18045 Moderate', value: 'iso_18045_moderate' },
];

/** Interactive authorization steps a configuration can require, with the names both pages show. */
export const IAE_ACTION_TYPES = [
  { value: 'openid4vp_presentation', label: 'OID4VP Presentation', icon: 'verified_user' },
  { value: 'redirect_to_web', label: 'Redirect to Web', icon: 'open_in_browser' },
  {
    value: 'authentic_source_authorization',
    label: 'Authentic Source Sign-in',
    icon: 'account_balance',
  },
];

/** How an SD-JWT VC names its issuer for trust, with the names both pages show. */
export const SD_JWT_TRUST_FORMATS = [
  { value: 'x5c', label: 'X.509 certificate chain (x5c header)' },
  { value: 'federation', label: 'OpenID Federation (iss claim)' },
];

/** Wallet reuse methods of the ARF Annex II reuse policy, with the names both pages show. */
export const REUSE_POLICY_METHODS = [
  { value: 'once_only', label: 'Once only' },
  { value: 'limited_time', label: 'Limited time' },
  { value: 'rotating-batch', label: 'Rotating batch' },
  { value: 'per-relying-party', label: 'Per relying party' },
];
