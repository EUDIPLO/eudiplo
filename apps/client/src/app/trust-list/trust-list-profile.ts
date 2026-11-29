import {
  TRUST_LIST_IDENTIFIER_KEYS,
  TRUST_LIST_PROFILE_IDENTIFIERS,
  type TrustListProfile,
} from '@eudiplo/config-format/trust-list-profile.js';

/** The profiles a list can have, as the profile select names them. */
export const TRUST_LIST_PROFILE_OPTIONS: readonly {
  value: TrustListProfile;
  label: string;
  hint: string;
}[] = [
  {
    value: 'eaa-providers',
    label: 'Attestation (EAA) providers',
    hint: 'Issuers of electronic attestations of attributes. No ETSI profile exists for them, so the list publishes EUDIPLO-defined identifiers unless you set your own.',
  },
  {
    value: 'pid-providers',
    label: 'PID providers (ETSI TS 119 602 Annex D)',
    hint: 'Issuers of person identification data. Each entity needs its EU Member State, a postal address with country and street, a telephone number and an information URI.',
  },
  {
    value: 'wallet-providers',
    label: 'Wallet providers (ETSI TS 119 602 Annex E)',
    hint: 'Wallet and key attestation providers. Each entity needs its EU Member State, a postal address with country and street, a telephone number, an information URI and its wallet solution.',
  },
];

/** The labels of the identifier fields of an eaa-providers list. */
export const IDENTIFIER_FIELDS: readonly {
  key: (typeof TRUST_LIST_IDENTIFIER_KEYS)[number];
  label: string;
  default: string;
}[] = TRUST_LIST_IDENTIFIER_KEYS.map((key) => ({
  key,
  label: {
    loteType: 'List type (LoTEType)',
    statusDeterminationApproach: 'Status determination approach',
    schemeTypeCommunityRules: 'Scheme rules',
    issuanceServiceType: 'Issuance service type',
    revocationServiceType: 'Revocation service type',
  }[key],
  default: TRUST_LIST_PROFILE_IDENTIFIERS['eaa-providers'][key],
}));
