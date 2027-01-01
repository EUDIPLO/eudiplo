import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

// This runs in Node.js - Don't use client-side code here (browser APIs, JSX...)

// Manually curated sidebar: cookbooks first, then single-topic guides
// (Issuance, Presentation, Trust, Operate), reference, concepts, contributor
// material and upgrade guides. Every page under docs/ (except `_`-prefixed
// paths) must be listed here; `pnpm --filter @eudiplo/docs test` fails on
// orphans (scripts/check-sidebar-orphans.ts).
const sidebars: SidebarsConfig = {
  docsSidebar: [
    'intro',
    {
      type: 'category',
      label: '🚀 Cookbooks',
      link: {type: 'doc', id: 'cookbooks/index'},
      items: [
        // Grouped by goal; the overview page shows the same groups as tables.
        {
          type: 'category',
          label: 'Get started',
          collapsed: false,
          items: [
            {
              // One recipe in three chapters; the other cookbooks are single pages.
              type: 'category',
              label: 'Issue and verify a credential',
              collapsed: false,
              items: [
                'cookbooks/foundation',
                'cookbooks/first-credential',
                'cookbooks/first-presentation',
              ],
            },
            'cookbooks/integrate-backend',
          ],
        },
        {
          type: 'category',
          label: 'Issue credentials',
          collapsed: false,
          items: [
            'cookbooks/issue-after-login',
            'cookbooks/issue-after-review',
            'cookbooks/issue-after-pid',
            'cookbooks/revocable-credentials',
            'cookbooks/mdoc-credentials',
          ],
        },
        {
          type: 'category',
          label: 'Verify credentials',
          collapsed: false,
          items: ['cookbooks/sign-in-with-wallet', 'cookbooks/trusted-issuers'],
        },
        {
          type: 'category',
          label: 'Run in production',
          collapsed: false,
          items: [
            'cookbooks/production-vm',
            'cookbooks/eudi-hub-certificates',
            'cookbooks/secret-references',
            'cookbooks/manage-with-cli',
            'cookbooks/multiple-organizations',
          ],
        },
        'troubleshooting',
      ],
    },
    {
      type: 'category',
      label: '📤 Issuance',
      link: {type: 'doc', id: 'issuance/index'},
      items: [
        'issuance/credential-configuration',
        'issuance/issuance-configuration',
        'issuance/issuance-policies',
        'issuance/claims',
        'issuance/attribute-provider',
        'issuance/authentic-sources',
        'issuance/deferred-issuance',
        'issuance/credential-offers',
        'issuance/authorization-servers',
        'issuance/interactive-authorization',
        'issuance/revocation',
        'issuance/notifications',
      ],
    },
    {
      type: 'category',
      label: '📥 Presentation',
      link: {type: 'doc', id: 'presentation/index'},
      items: [
        'presentation/configure-verification',
        'presentation/requests',
        'presentation/dcql',
        'presentation/transaction-data',
        'presentation/receive-results',
        'presentation/openid-connect',
      ],
    },
    {
      type: 'category',
      label: '🔐 Trust',
      link: {type: 'doc', id: 'trust/index'},
      items: [
        'trust/keys-and-certificates',
        'trust/credential-certificate-headers',
        'trust/eudi-hub',
        'trust/registration-certificates',
        'trust/trust-lists',
        'trust/trust-list-profiles',
        'trust/federation',
        'trust/attestation',
        'trust/wallet-registrars',
      ],
    },
    {
      type: 'category',
      label: '⚙️ Operate',
      link: {type: 'doc', id: 'operate/index'},
      items: [
        'operate/docker-compose',
        'operate/kubernetes',
        'operate/tls',
        'operate/waf',
        'operate/outbound-requests',
        'operate/cli',
        'operate/configuration-as-code',
        'operate/tenant-folders-in-git',
        'operate/tenants-and-access',
        'operate/keycloak',
        'operate/oidc-provider',
        'operate/database',
        'operate/data-retention',
        'operate/event-checkpoints',
        'operate/encryption-keys',
        'operate/secret-references',
        'operate/secrets',
        'operate/object-storage',
        'operate/kms',
        'operate/logging',
        'operate/monitoring',
        'operate/load-testing',
        'operate/production-checklist',
      ],
    },
    {
      type: 'category',
      label: '📖 Reference',
      link: {
        type: 'generated-index',
        title: 'Reference',
        slug: '/reference',
        description:
          'Exact facts to look up: supported standards and wallets, the API and its payloads, configuration formats, environment variables, roles and CLI commands.',
      },
      items: [
        // Standards and wallets.
        'reference/protocols',
        'reference/wallet-compatibility',
        'reference/qeaa-profile',
        // The management API and the payloads EUDIPLO sends or expects.
        'reference/api',
        'reference/webhooks',
        'reference/webhook-events',
        'reference/attribute-provider-api',
        'reference/session-outcome',
        'reference/event-register',
        'reference/tenant-export',
        // Configuration and operation.
        'reference/credential-configuration',
        'reference/presentation-configuration',
        'reference/config-bundle-format',
        'reference/kms-config',
        'reference/environment-variables',
        'reference/roles',
        'reference/cli',
      ],
    },
    {
      type: 'category',
      label: '🏗 Concepts',
      link: {type: 'doc', id: 'concepts/index'},
      items: [
        'concepts/issuance',
        'concepts/presentation',
        'concepts/sessions',
        'concepts/event-register',
        'concepts/security-model',
        'concepts/technology-choices',
      ],
    },
    {
      type: 'category',
      label: '🛠 Contributing',
      link: {type: 'doc', id: 'contributing/index'},
      items: [
        'contributing/development-setup',
        'contributing/backend-architecture',
        'contributing/client',
        'contributing/cli',
        'contributing/testing',
        'contributing/documentation',
        'contributing/releases',
        'contributing/code-quality',
        'contributing/configuration-schemas',
      ],
    },
    {
      type: 'category',
      label: '🔄 Upgrade',
      link: {type: 'doc', id: 'upgrade/index'},
      items: ['upgrade/12.x-fixes', 'upgrade/11.x-to-12.0', 'upgrade/11.x-fixes', 'upgrade/10.x-fixes', 'upgrade/10.x-to-11.0', 'upgrade/9.x-to-10.0', 'upgrade/8.x-to-9.0', 'upgrade/7.x-to-8.0', 'upgrade/6.x-to-7.0'],
    },
    'showcase',
    'brand',
  ],
};

export default sidebars;
