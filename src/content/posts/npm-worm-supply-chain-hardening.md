---
title: "Anatomy of an npm worm, and the five settings that would have stopped it"
dek: "Shai-Hulud spread through npm by running an install script, stealing every token it found, and publishing itself into the victims' other packages. Here is how it worked, step by step, and the concrete controls for package managers, CI and publishing that break each step."
date: 2025-09-29
topic: security
tags: [supply-chain, npm, ci-cd, github-actions, secrets]
takeaways:
  - "Install scripts are code execution. Turn them off by default and allow-list the few packages that need them."
  - "Don't install versions published minutes ago. A release-age delay of a day or more keeps you off malicious versions that are caught and pulled quickly."
  - "Publish from CI with trusted publishing (OIDC) and short-lived credentials, so there is no long-lived npm token on a laptop to steal."
sources:
  - title: "Widespread Supply Chain Compromise Impacting npm Ecosystem"
    publisher: CISA
    url: https://www.cisa.gov/news-events/alerts/2025/09/23/widespread-supply-chain-compromise-impacting-npm-ecosystem
  - title: "Shai-Hulud: Ongoing Package Supply Chain Worm Delivering Data-Stealing Malware"
    publisher: Wiz
    url: https://www.wiz.io/blog/shai-hulud-npm-supply-chain-attack
  - title: "Our plan for a more secure npm supply chain"
    publisher: The GitHub Blog
    url: https://blog.github.com/security/supply-chain-security/our-plan-for-a-more-secure-npm-supply-chain/
  - title: "Trusted publishing for npm packages"
    publisher: npm Docs
    url: https://docs.npmjs.com/trusted-publishers
  - title: "Build Settings"
    publisher: pnpm
    url: https://pnpm.io/settings/build
  - title: "Dependency Resolution settings"
    publisher: pnpm
    url: https://pnpm.io/settings/dependency-resolution
further:
  - title: "Giving AI agents their own identity: delegation, scopes and audit with OAuth"
    publisher: Promptuary Blog
    url: https://blogs.promptuary.in/blog/agent-identity-and-delegated-access
---

On 15 September 2025, malicious versions of popular npm packages started appearing. Within about a week, CISA counted **over 500 compromised packages**. This was not a single hijacked package: the malware published new versions of other packages by itself. Wiz called it the first successful self-propagating attack in the npm ecosystem, and it was named after the sandworms of *Dune*: **Shai-Hulud**.

The worm was technically unsophisticated. It succeeded because it chained together several defaults that most JavaScript teams still run with. Each link in that chain can be broken with a setting.

## The kill chain

From the CISA alert and Wiz's analysis:

1. **Install.** A developer or CI job installs a compromised version. Its **post-install script** runs automatically with that user's permissions.
2. **Harvest.** The payload runs **TruffleHog**, a legitimate secret scanner, over the machine. It also reads environment variables and cloud metadata endpoints. Targets included GitHub personal access tokens, npm tokens, and AWS, Google Cloud and Azure keys.
3. **Exfiltrate.** Secrets were sent to a `webhook.site` endpoint and also committed, double base64-encoded, to a new **public** GitHub repository named `Shai-Hulud` in the victim's account.
4. **Persist.** Using the stolen GitHub token, it pushed a GitHub Actions workflow to every repository it could reach, on a branch named `shai-hulud`, so that repository secrets were exfiltrated whenever the workflow ran.
5. **Expose.** In some cases it migrated **private** organisation repositories to public copies with a `-migration` suffix.
6. **Propagate.** If it found an npm token with publish rights, it injected itself into the other packages that token could publish, and published new versions. Every maintainer it infected became a new source.

Step 6 is what made it a worm. Steps 1 and 6 are also the easiest ones to break.

## Control 1: no install scripts by default

Lifecycle scripts (`preinstall`, `install`, `postinstall`) are arbitrary code that runs when you install, before you have imported or reviewed anything. Very few packages need them: native modules, a few binary downloaders.

**pnpm** now blocks them by default. Dependencies not listed in `allowBuilds` don't run build scripts, and with `strictDepBuilds` (on by default) the install fails until you review them:

```yaml
# pnpm-workspace.yaml
allowBuilds:
  esbuild: true        # reviewed: downloads its platform binary
  sharp: true
strictDepBuilds: true  # fail on any new, unreviewed build script
```

**npm** and **Yarn** still run scripts unless you opt out. In CI, install with scripts off and run the few you need explicitly:

```bash
npm ci --ignore-scripts
npm rebuild esbuild sharp   # only the packages you trust to build
```

## Control 2: wait before installing new versions

Malicious versions are often spotted and pulled within hours or days. If you never install anything that new, you sidestep many of them. pnpm's `minimumReleaseAge` sets how many minutes must pass after a version is published before pnpm will install it. It applies to transitive dependencies too, and the current docs give a default of **1440** (one day):

```yaml
minimumReleaseAge: 4320          # three days
minimumReleaseAgeExclude:
  - "@myorg/*"                   # our own packages can update immediately
```

Pair it with a lockfile that CI respects (`npm ci`, `pnpm install --frozen-lockfile`) so nothing floats to a new version between review and build. And when you upgrade, keep that a separate, reviewed change.

## Control 3: no long-lived publish tokens

The worm propagated with npm tokens it found on disk and in environment variables. The fix is to stop having them. With **trusted publishing**, npm accepts publishes from one specific CI workflow, authenticated by short-lived OIDC credentials instead of a stored token:

```yaml
# .github/workflows/publish.yml
on:
  push:
    tags: ['v*']

permissions:
  id-token: write   # lets the job request an OIDC token
  contents: read

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: '24'
          registry-url: 'https://registry.npmjs.org'
      - run: npm ci --ignore-scripts
      - run: npm test
      - run: npm publish
```

Trusted publishing needs npm CLI 11.5.1 or later and works from GitHub Actions, GitLab CI/CD and CircleCI on hosted runners. For public packages from public repositories on GitHub or GitLab, npm also generates **provenance** automatically, so consumers can verify which workflow built each version.

After the attack, GitHub announced it would push npm in this direction: publishing only through local 2FA, granular tokens or trusted publishing; granular tokens that expire after seven days; publishing with tokens disallowed by default; and phasing out classic tokens and TOTP-based 2FA in favour of FIDO keys.

## Control 4: shrink what a stolen token can do

Assume some token will leak anyway. Limit the blast radius:

- **Fine-grained GitHub tokens** scoped to specific repositories, not classic tokens with `repo` on everything.
- **Phishing-resistant MFA** (passkeys or security keys) on GitHub and npm, as CISA recommends.
- **No cloud keys on developer laptops.** Use SSO-issued, short-lived credentials (for example, AWS IAM Identity Center sessions).
- **Branch protection and required review** on every repository, so a pushed workflow on a new branch cannot run with production secrets.
- **Environment-scoped secrets** in GitHub Actions, gated on protected branches, so a workflow on a random branch sees nothing valuable.

## Control 5: watch for the signals

Shai-Hulud was noisy. Each of these is cheap to alert on:

- A repository's visibility changing from private to public (GitHub audit log).
- New repositories named `Shai-Hulud` or ending in `-migration`.
- New workflow files added outside your normal review process.
- Outbound connections from build machines to paste and webhook services. CISA recommends blocking `webhook.site` outright.
- npm publishes that did not come from your publishing workflow (trusted publishing makes this a simple check).

## If you were hit

CISA's list, in order: find affected versions in lockfiles (including transitive ones) and in artifact caches; pin to releases from before 16 September 2025; **rotate every developer credential** that was present on an affected machine, not just npm tokens; remove unknown GitHub Apps, OAuth apps and webhooks; and turn on secret scanning and Dependabot alerts.

## The pattern

Each control maps to one step of the chain:

| Step | Control |
|---|---|
| Install runs code | Scripts off by default, allow-list builds |
| Brand-new malicious version | Minimum release age, frozen lockfile |
| Steals publish token | Trusted publishing, no stored tokens |
| Steals other tokens | Short-lived, narrowly scoped credentials, MFA |
| Exfiltrates and persists | Egress rules, audit-log alerts, branch protection |

None of these settings is exotic, and most take minutes to enable. The worm worked because, in late 2025, very few projects had turned on even one of them.
