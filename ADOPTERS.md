# EUDIPLO Adopters

This page lists organizations that use EUDIPLO to issue or verify credentials
for EUDI Wallets. Each entry was added or confirmed by the organization, so
every entry is a public statement by that organization. The
[Who uses EUDIPLO](https://docs.eudiplo.com/showcase) page of the
documentation is generated from this list when the documentation is
published.

If your organization uses EUDIPLO, please add it. The list shows the project's
maintainers and the
[LF Decentralized Trust](https://www.lfdecentralizedtrust.org/) community where
EUDIPLO is used. It also helps other organizations find someone to talk to
before they adopt it.

## Adopters

| Organization | Role | Stage | Description |
| --- | --- | --- | --- |
| Aioblak | Issuer and verifier | Evaluation | [EUDI Web Client Demo](https://eudi-web-client.h.aioblak.com/): public instance of the EUDIPLO Web Client for trying issuance and presentation flows. |
| conet | Issuer and verifier | Evaluation | [conet](https://conet.de): research and evaluation of EUDI Wallet workflows for public and private organizations. |
| eIDAS2.CLICK | Issuer and verifier | Evaluation | [eIDAS2.CLICK Playground](https://playground.eidas2.click/): an independent experimental and educational laboratory exploring the European Digital Identity Wallet ecosystem through practical use cases, including credential issuance and verification, digital onboarding, OpenID Connect authentication, age verification and payment authorisation. |
| espuni | Verifier | Production | [Multi-tenant age verification as a service](https://www.espuni.com/) for online platforms subject to DSA Article 28, following the EU age verification blueprint. |
| Freie Universität Berlin | Issuer and verifier | Pilot | Issuing [Student IDs](https://www.fu-berlin.de/campusleben/campus/2026/260928-eudi-wallet/index.html) as EAAs to students and verifying them in proximity and remote use cases. |
| German EUDI Wallet Ecosystem | Issuer and verifier | Pilot | [EUDI Wallet Playground](https://playground.eudi-wallet.org/) for testing wallets of the German EUDI ecosystem and their interoperability. |
| Open Elements | Issuer and verifier | Evaluation | [EUDI Wallet Examples](https://eudi.solutions/) for testing general EUDI features on concrete examples. |

**Role**: `Issuer`, `Verifier` or `Issuer and verifier`.

**Stage**:

- `Evaluation`: testing EUDIPLO, not yet serving real users.
- `Pilot`: serving real users in a limited trial, for example a large-scale
  pilot or a sandbox.
- `Production`: serving real users in a live service.

## Add your organization

1. Fork the repository and add a row to the table above, in alphabetical order
   by organization name. In **Description**, write one or two sentences on what
   you issue or verify and for whom, with an optional link to a public page
   about the service, a case study or a blog post. Use absolute `https://`
   links: the table is also shown in the documentation.
2. Open a pull request titled `docs: add <organization> to adopters`.
3. Open the pull request from an account that belongs to the organization, or
   say in the pull request description how we can confirm the entry, for
   example by a contact address on the organization's domain.

Every commit needs a DCO sign-off (`git commit -s`), as described in
[CONTRIBUTING.MD](./CONTRIBUTING.MD).

If you would rather not edit the file yourself, ask in
[Discord](https://discord.gg/5Q4bgBQABa) and a maintainer will add the entry
once you confirm it in writing.

## Update or remove an entry

To change your entry, for example when you move from pilot to production,
open a pull request as described above. To remove it, open a pull request or
ask a maintainer. Maintainers remove entries on request without asking why.

Maintainers may also remove an entry that can no longer be confirmed, for
example when its link no longer works and nobody at the organization answers.
