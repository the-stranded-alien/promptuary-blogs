---
title: "Defending against npm worms: install scripts, stolen tokens and trusted publishing"
dek: "The Shai-Hulud worms spread by running code at install time, stealing publish tokens and secrets, and republishing infected packages. Here is the chain step by step, how to audit which of your dependencies run code on install, and the settings that break each link: blocked scripts, release-age delays, lockfiles and token-free publishing."
date: 2026-06-08
topic: security
tags: [security, supply-chain, npm, javascript, ci-cd]
takeaways:
  - "An npm worm needs three things: code that runs on install, a credential it can reach, and permission to publish. Remove any one and it stops spreading."
  - "Most projects have very few dependencies that genuinely need install scripts; audit them, block the rest, and install from a lockfile with npm ci."
  - "Publish from CI with trusted publishing (OIDC) and disallow token publishing, so there is no long-lived npm token on any laptop or runner to steal."
sources:
  - title: "Our plan for a more secure npm supply chain"
    publisher: GitHub Blog
    url: https://blog.github.com/security/supply-chain-security/our-plan-for-a-more-secure-npm-supply-chain/
  - title: "What We Know About the NPM Supply Chain Attack"
    publisher: Trend Micro Research
    url: https://www.trendmicro.com/en/research/25/i/npm-supply-chain-attack.html
  - title: "scripts (lifecycle scripts)"
    publisher: npm Docs
    url: https://docs.npmjs.com/cli/v11/using-npm/scripts
  - title: "Trusted publishing for npm packages"
    publisher: npm Docs
    url: https://docs.npmjs.com/trusted-publishers
  - title: "Build settings (allowBuilds, strictDepBuilds)"
    publisher: pnpm
    url: https://pnpm.io/settings/build
further:
  - title: "npm ci"
    publisher: npm Docs
    url: https://docs.npmjs.com/cli/v11/commands/npm-ci
  - title: "Dependency resolution settings (minimumReleaseAge)"
    publisher: pnpm
    url: https://pnpm.io/settings/dependency-resolution
---

In September 2025, GitHub described **Shai-Hulud** as "a self-replicating worm that infiltrated the npm ecosystem via compromised maintainer accounts". It injected malicious post-install scripts into popular packages, and GitHub removed more than 500 compromised packages from the registry. A second wave followed in November. Most JavaScript projects install hundreds of transitive dependencies on every CI run, so the lesson applies to nearly everyone.

This post takes the chain apart and shows what breaks each link.

## The chain

According to GitHub and Trend Micro's write-ups, the attack worked like this:

1. **Execution at install.** An infected version carried a lifecycle script, run automatically by `npm install`. No one had to import the package.
2. **Credential harvesting.** The script went after the secrets a developer machine or CI runner typically holds: npm tokens, GitHub tokens and cloud keys. Trend Micro describes it downloading TruffleHog to scan for keys and high-entropy strings.
3. **Exfiltration and persistence.** With a GitHub token, it created public repositories to leak data, and pushed a branch with a workflow file (`.github/workflows/shai-hulud-workflow.yml`) that sent CI secrets to an attacker's endpoint.
4. **Propagation.** With an npm token able to publish, it pushed infected versions of other packages the victim maintained. Every new victim's install then started the cycle again.

Each step depends on the one before it. That makes it defensible: break any link and the worm stops at the current victim.

## Link 1: code that runs on install

npm runs a dependency's `preinstall`, `install` and `postinstall` scripts when it installs it. A package with a `binding.gyp` and no install script gets an implicit `node-gyp rebuild`. npm's own docs say you should "almost never have to explicitly set a preinstall or install script", and that the only valid use is compilation that must happen on the target architecture.

So how many of *your* dependencies need one? This script walks `node_modules` and lists them:

```js
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const HOOKS = ['preinstall', 'install', 'postinstall']   // prepare also runs for git dependencies
const found = []

function walk(dir) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue
    const pkgDir = join(dir, name)
    if (name.startsWith('@')) { walk(pkgDir); continue }
    try {
      const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
      const hooks = HOOKS.filter((h) => pkg.scripts?.[h])
      if (!hooks.length && existsSync(join(pkgDir, 'binding.gyp'))) hooks.push('install (binding.gyp)')
      if (hooks.length) found.push(`${pkg.name}@${pkg.version}  ${hooks.join(', ')}`)
    } catch { /* not a package */ }
    walk(join(pkgDir, 'node_modules'))
  }
}
walk('node_modules')
console.log(found.join('\n') || 'no install-time scripts')
```

On this blog's own repository (React, Vite, Tailwind and ESLint; 272 top-level packages in `node_modules`), the answer was **one**: `esbuild`, whose `postinstall` fetches its platform binary. Everything else installs as plain files. That's typical of many front-end projects, and it means you can deny install scripts by default and allow the few you've reviewed.

- **pnpm** does this out of the box. Dependency build scripts are blocked unless listed in `allowBuilds`, and with `strictDepBuilds` (on by default) an install with unreviewed build scripts fails:

  ```yaml
  # pnpm-workspace.yaml
  allowBuilds:
    esbuild: true
  ```

- **npm**: set `ignore-scripts=true` in the project's `.npmrc`, then run the scripts you need explicitly (for example `npm rebuild esbuild`). Note that `--ignore-scripts` also skips your own pre- and post- hooks around `npm run`.

## Link 2: a fresh malicious version reaching you

Worm versions are usually detected and removed within hours or days. Two habits keep them off your machines in that window:

- **Install from the lockfile.** `npm ci` installs exactly what `package-lock.json` says. If the lockfile and `package.json` disagree it exits with an error instead of resolving new versions, and it never writes to either file. A new malicious patch release can't slip into CI that way. It has to arrive through a lockfile change you can review.
- **Delay new releases.** pnpm's `minimumReleaseAge` (in minutes; the docs list 1440, one day, as the default) refuses versions newer than that, transitive ones included. Updating dependencies a day or a week late costs little and avoids most short-lived malicious versions.

## Link 3: credentials within reach

Install-time code runs with your user's permissions, so it can read whatever you can: `~/.npmrc`, `~/.config/gh`, `~/.aws`, and environment variables in CI.

- **Don't keep long-lived publish tokens on laptops.** If you publish, use the approach in the next section.
- **Scope CI secrets to the jobs that need them.** The install-and-test job shouldn't have deploy keys. Give the workflow's `GITHUB_TOKEN` read-only permissions by default.
- **Watch for new workflow files and branches.** A push that adds `.github/workflows/*.yml` from an unexpected account is a strong signal. Branch protection and CODEOWNERS on `.github/` make it harder.

## Link 4: permission to publish

This link is what makes it a *worm*, and it's the one npm has done most to remove. GitHub's plan after Shai-Hulud limits publishing to three methods: local publishing with required two-factor authentication, granular tokens with a short lifetime, and **trusted publishing**. Classic tokens are being retired, and token publishing is disallowed by default.

Trusted publishing uses OpenID Connect: your CI provider (GitHub Actions, GitLab CI/CD or CircleCI) proves to npm which workflow is running, and npm issues a short-lived credential for that publish only. There's no npm token to steal. On GitHub Actions the workflow needs `id-token: write`, npm CLI 11.5.1 or later and Node 22.14.0 or later:

```yaml
permissions:
  contents: read
  id-token: write
steps:
  - uses: actions/checkout@v4
  - uses: actions/setup-node@v4
    with: { node-version: 24, registry-url: 'https://registry.npmjs.org' }
  - run: npm ci
  - run: npm publish
```

Public packages published this way from GitHub Actions or GitLab also get **provenance attestations** automatically, linking each version to the commit and workflow that built it. After switching, the npm docs recommend setting the package's publishing access to "Require two-factor authentication and disallow tokens" and revoking old automation tokens. A worm that lands on a maintainer's laptop then has nothing to publish with.

## A checklist

- Run the install-script audit on your repository. Allow only what you've reviewed: `allowBuilds` in pnpm, or `ignore-scripts` plus explicit rebuilds in npm.
- Use `npm ci` (or `pnpm install --frozen-lockfile`) in CI, and review lockfile diffs like code.
- Add a release-age delay for dependency updates.
- Keep publish tokens off developer machines. Publish only via trusted publishing and disallow token publishing.
- Give CI jobs the narrowest secrets and token permissions they need.

## In short

An npm worm needs install-time execution, reachable credentials and the right to publish. Most projects need almost no install scripts, so block them by default. Install from lockfiles and let new versions age before you take them. Move publishing to trusted publishing so there's no token for the next worm to find.
