---
title: "Proving where your software came from: SLSA build levels, Sigstore keyless signing and artifact attestations"
dek: "A signature tells you who published a binary. Provenance tells you which source, which workflow and which build platform produced it, and that's what stops a tampered artifact or a stolen upload token. This post explains SLSA's build levels, how Sigstore signs without long-lived keys, and how to produce and verify attestations in CI."
date: 2026-03-30
topic: security
tags: [supply-chain, slsa, sigstore, ci-cd, attestations]
takeaways:
  - "SLSA Build L1 means provenance exists, L2 means it's signed by a hosted build platform, and L3 means builds are isolated and user steps can't reach the signing key."
  - "Sigstore signs with a throwaway key and a short-lived certificate tied to the CI job's OIDC identity, and records the event in the Rekor transparency log."
  - "Attestations only help if consumers verify them against a policy (expected repository, workflow and ref); they prove where an artifact came from, not that it's safe."
sources:
  - title: "SLSA v1.0: Security levels"
    publisher: SLSA (OpenSSF)
    url: https://slsa.dev/spec/v1.0/levels
  - title: "Sigstore overview"
    publisher: Sigstore documentation
    url: https://docs.sigstore.dev/about/overview/
  - title: "Artifact attestations"
    publisher: GitHub Docs
    url: https://docs.github.com/en/actions/concepts/security/artifact-attestations
---

When you download a release binary or pull a container image, what do you actually know about it? Perhaps that it was signed by a key the publisher controls. You don't know which commit it was built from, whether it was built by CI or on someone's laptop, or whether a stolen registry token was used to upload something else under the same name. Supply-chain attacks live in that gap. **Build provenance** closes it: a signed, machine-checkable statement of *how* an artifact was produced.

## SLSA: a vocabulary for build integrity

**SLSA** (Supply-chain Levels for Software Artifacts, an OpenSSF project) defines a **build track** with increasing guarantees:

| Level | Requirement | Protects against |
|---|---|---|
| **L0** | Nothing | — |
| **L1: provenance exists** | A consistent build process that generates provenance (build platform, process, top-level inputs) and distributes it | Release **mistakes**, such as building from a commit that isn't in the repository. Easy to forge |
| **L2: hosted build platform** | Builds run on dedicated hosted infrastructure, which **signs** the provenance | **Tampering after the build**: an artifact that doesn't match its signed provenance is rejected |
| **L3: hardened builds** | Runs are **isolated** from each other, and signing material is **inaccessible to user-defined build steps** | **Tampering during the build**, including by other builds, compromised credentials or insiders |

L3's second requirement is the important one. If your build script could read the signing key, a compromised dependency running in the build could sign anything. At L3, the platform signs the provenance outside the user's control.

SLSA also notes a practical win: with verified provenance, a stolen **package upload credential** isn't enough to ship malware. An attacker would also need to compromise the build process, because consumers reject artifacts without matching provenance.

## Sigstore: signing without keys to lose

Traditional signing means a long-lived private key that someone must protect, rotate and eventually leaks. **Sigstore** replaces it with identity-based, *keyless* signing:

1. **Cosign** (the client) creates a **temporary key pair** and sends the public key, with an **OIDC identity token**, to **Fulcio**.
2. **Fulcio**, a certificate authority, verifies the token and issues a **short-lived certificate** binding that identity to the public key. In CI, the identity is the workflow run: repository, workflow file and ref.
3. Cosign signs the artifact, and **the private key is discarded**.
4. The signature, certificate and artifact digest go into **Rekor**, an append-only **transparency log**, so every signing event is publicly auditable.

Verification checks the signature against the certificate, the certificate's **identity** against what you expect, the chain to Sigstore's root, and inclusion in Rekor. Nothing long-lived exists to steal. An attacker would need to run code *as your workflow* to sign as it, and even then the event is logged.

## Artifact attestations in GitHub Actions

GitHub's artifact attestations package this up. An attestation records:

- a link to the **workflow** that built the artifact,
- the **repository, organization, environment, commit SHA and triggering event**,
- other details from the job's OIDC token,
- optionally, an **SBOM**.

Public repositories sign with the **Sigstore public-good instance**, so attestations appear in the public transparency log. Private repositories use **GitHub's own Sigstore instance**, which has no public log.

```yaml
permissions:
  id-token: write        # mint the OIDC identity for signing
  attestations: write    # store the attestation
  contents: read

steps:
  - run: make dist                     # produces dist/tool-linux-amd64
  - uses: actions/attest@<pinned-sha>  # pin to a commit; see the action's README
    with:
      subject-path: dist/tool-linux-amd64
```

With only a subject and no other predicate, the action generates SLSA build provenance. Check its README for the exact permissions your version needs.

On their own, GitHub says, attestations provide **SLSA v1.0 Build Level 2**. Running the build in a **reusable workflow** shared across repositories, which isolates the build from the calling workflow, can reach **Build Level 3**.

## Verification is the point

Provenance nobody checks is decoration. Consumers, whether your deploy pipeline, a Kubernetes admission controller or a user installing your CLI, should verify against a **policy**:

```bash
gh attestation verify dist/tool-linux-amd64 --repo acme/tool
```

A useful policy pins more than "signed by someone":

- **Repository:** the artifact came from `acme/tool`, not a fork with a similar name.
- **Workflow:** it was built by `.github/workflows/release.yml`, ideally a specific reusable workflow, not an arbitrary one.
- **Ref:** it was built from a tag or `main`, not a feature branch.
- **Digest:** the attestation's subject matches the exact bytes you have.

For containers, the same idea applies at deploy time: an admission policy that refuses images without valid provenance from your build workflow means a pushed image that skipped CI never runs.

## What provenance doesn't do

GitHub's docs say it plainly: an attestation is "not a guarantee that an artifact is secure." Provenance proves *where an artifact came from*. It doesn't prove:

- that the **source** was free of vulnerabilities or a malicious commit,
- that **dependencies** pulled during the build were trustworthy (SBOMs and dependency review address that),
- that the **workflow** itself wasn't modified by someone with write access (branch protection and code review address that).

It turns "trust whoever uploaded this" into "trust this repository's reviewed build process", which is a much smaller and more defensible thing to trust.

## A rollout plan

1. **Produce attestations** for release artifacts and images in CI (`id-token: write`, `attestations: write`).
2. **Move release builds into a reusable workflow** to isolate them, which can reach SLSA Build L3.
3. **Verify in your own pipeline first:** deploy only images whose provenance names your repository and workflow.
4. **Publish verification instructions** for users (`gh attestation verify ... --repo ...`, or `cosign verify` with identity flags).
5. **Retire long-lived signing keys** once consumers verify provenance instead.

## In short

SLSA's build levels describe how much you can trust that an artifact matches its source: provenance exists (L1), is signed by a hosted platform (L2), and comes from isolated builds whose signing keys user code can't reach (L3). Sigstore makes signing keyless by binding short-lived certificates to CI identities and logging every event. Artifact attestations bring both to GitHub Actions, but they only protect you when consumers verify them against a policy of expected repository, workflow and ref.
