---
title: "47-day TLS certificates: automating renewal with ACME and ARI before manual renewal becomes impossible"
dek: "Public TLS certificate lifetimes are shrinking on a fixed schedule: 200 days since March 2026, 100 in 2027 and 47 in 2029, with domain validation reuse cut to 10 days. Yearly manual renewal is ending. This post explains the schedule, how ACME automates issuance, how ACME Renewal Information lets the CA tell clients when to renew, and how to find and automate every certificate you have."
date: 2026-11-02
topic: security
tags: [tls, certificates, acme, pki, automation]
takeaways:
  - "Under CA/Browser Forum ballot SC-081, maximum public TLS certificate validity drops from 398 days to 200 (from 15 March 2026), 100 (15 March 2027) and 47 days (15 March 2029), and domain validation reuse eventually falls to 10 days."
  - "ACME (RFC 8555) automates the whole loop: an account key, an order, a challenge proving domain control (an HTTP file at /.well-known/acme-challenge/ or a DNS TXT record at _acme-challenge), then finalize with a CSR and download."
  - "ACME Renewal Information (RFC 9773) lets the CA suggest each certificate's renewal window, so clients spread load and renew early during mass revocations; inventory every certificate, automate each one, and monitor expiry independently."
sources:
  - title: "Ballot SC-081v3: Introduce Schedule of Reducing Validity and Data Reuse Periods"
    publisher: CA/Browser Forum
    url: https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/
  - title: "Baseline Requirements for TLS Server Certificates (section 6.3.2)"
    publisher: CA/Browser Forum (GitHub)
    url: https://github.com/cabforum/servercert/blob/main/docs/BR.md
  - title: "RFC 8555: Automatic Certificate Management Environment (ACME)"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc8555
  - title: "RFC 9773: ACME Renewal Information (ARI) Extension"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9773
---

For years, a TLS certificate was something you renewed once a year, usually after an expiry warning, sometimes after an outage. That approach is running out of road. In April 2025 the CA/Browser Forum, the body of certificate authorities and browser makers that sets rules for publicly trusted certificates, adopted a schedule that cuts certificate lifetimes by nearly 90% by 2029.

## The schedule

Ballot SC-081v3 passed with 25 certificate issuers in favor (none against, 5 abstaining) and all 4 certificate consumers (browsers) in favor. Section 6.3.2 of the Baseline Requirements now sets maximum validity by issue date:

| Issued on or after | Issued before | Maximum validity |
|---|---|---|
| | 15 March 2026 | 398 days |
| 15 March 2026 | 15 March 2027 | **200 days** |
| 15 March 2027 | 15 March 2029 | **100 days** |
| 15 March 2029 | | **47 days** |

The ballot also cuts how long a CA may **reuse domain validation**: from 398 days down to **10 days** by the end of the schedule. Today a CA can rely on proof that you control a domain for months. Eventually it must re-check almost every time it issues.

The requirements also advise CAs not to issue for the exact maximum by default, because a "day" is measured as exactly 86,400 seconds and anything beyond counts as an extra day.

The ballot's background points out that the Baseline Requirements have always required CAs to revoke certificates within 24 hours in certain circumstances, which assumes every certificate can be replaced within a day, while real-world certificate management hasn't matched that expectation. Shorter lifetimes push practice towards it. The practical effect is that **renewal must be automated**. Renewing every 47 days, with validation reused for at most 10, isn't a calendar reminder.

## ACME: how automated issuance works

The **Automatic Certificate Management Environment** protocol (RFC 8555) automates the full loop:

1. **Account.** The client creates an account with the CA, identified by a key pair. Every request is a signed JWS message.
2. **Order.** The client requests a certificate for a set of identifiers (domain names, wildcards allowed).
3. **Authorization and challenge.** For each name, the CA issues challenges. The client proves control by completing one.
4. **Finalize.** Once authorized, the client submits a CSR for its certificate key.
5. **Download.** The CA issues the certificate, and the client installs it.

### Challenges

Every challenge uses a **key authorization**: the challenge token joined with a SHA-256 thumbprint of the account key, so only the account holder can answer.

- **HTTP-01:** serve the key authorization at `http://<domain>/.well-known/acme-challenge/<token>`. Easy for a single web server, harder behind load balancers (every node must serve it) and impossible for hosts that aren't publicly reachable over HTTP.
- **DNS-01:** publish a TXT record at `_acme-challenge.<domain>`. It works for internal hosts and wildcard names and decouples validation from web servers, but the client needs **API access to your DNS**. Scope those credentials as narrowly as your DNS provider allows: they're powerful.

With validation reuse shrinking to 10 days, challenges will run on nearly every renewal, so whichever you use has to be **reliable unattended**.

## ARI: letting the CA say when to renew

Many ACME clients renew on a fixed rule, such as when a set fraction of the lifetime remains. The RFC points out that fixed rules cause renewals to cluster, and when a CA must **revoke** large numbers of certificates quickly, as happens after a validation bug, clients have no idea they should renew early.

**ACME Renewal Information** (RFC 9773, June 2025) fixes both:

- The CA's directory advertises a **`renewalInfo`** URL.
- The client asks about each certificate, identified by its **Authority Key Identifier** and **serial number**, and gets back a **suggested renewal window**.
- The client picks a **random time within the window** and renews then. A `Retry-After` header says when to check again.
- If the chosen time is already in the past, the client renews **immediately**. The RFC's examples include a CA suggesting that clients renew **before a mass-revocation event**, or earlier than usual to smooth out an upcoming renewal spike.
- New orders can include a **`replaces`** field naming the certificate being renewed, so the CA can link the two.

If your ACME client supports ARI, turn it on. It turns renewal timing from a guess into a conversation with the CA.

## Getting ready

### 1. Find every certificate

Outages happen on the certificate nobody remembered: the old API host, the load balancer someone configured by hand, the appliance, the cert pasted into a Kubernetes secret. Build an inventory from:

- Your cloud providers' certificate managers and load balancers
- Kubernetes secrets and ingress or gateway configuration
- Certificate Transparency logs, which record publicly trusted certificates issued for your domains
- Scans of your own endpoints

### 2. Automate each one

- **Managed certificates** from your cloud or CDN, where the provider handles renewal, are the easiest path.
- **ACME clients** for servers you run, including those built into web servers and reverse proxies.
- **cert-manager** or similar controllers for Kubernetes.
- For devices and appliances without ACME support, put a proxy in front or plan their replacement. They're the hardest part of a 47-day world.

### 3. Reload, not just renew

A renewed certificate on disk does nothing if the server keeps serving the old one from memory. Make sure renewal triggers a **reload** (or the software watches its files), and test it.

### 4. Monitor independently

Don't let the automation monitor itself. Probe your endpoints externally and **alert on remaining validity**, well before expiry, such as at a third of the lifetime. Alert on renewal failures too.

### 5. Rehearse

Shorten the timeline in staging: issue short-lived certificates against a staging CA and confirm renewal, reload and alerting all work. Then you're ready for any lifetime.

## In short

Public TLS certificate lifetimes are falling on a fixed schedule: 200 days now, 100 from March 2027, and 47 from March 2029, with domain validation reuse eventually limited to 10 days. Manual renewal won't survive that. ACME automates issuance with HTTP-01 or DNS-01 challenges, and ARI lets the CA tell each client when to renew, including urgently after mass revocations. Inventory every certificate, automate each one, make renewal reload the server, and monitor expiry from outside.
