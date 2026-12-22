---
title: "Dangling DNS and subdomain takeover: how a forgotten CNAME hands attackers your domain"
dek: "Delete a cloud app but leave its DNS record behind, and anyone who claims the same resource name can serve content on your subdomain, with a valid TLS certificate and access to cookies scoped to your parent domain. This post explains how subdomain takeover works through CNAME, NS and expired-domain records, how to find dangling records, and the provider features and processes that prevent it."
date: 2026-11-11
topic: security
tags: [dns, subdomain-takeover, cloud-security, appsec, attack-surface]
takeaways:
  - "A takeover needs two things: a DNS record pointing at a resource that no longer exists (a deleted app, an unclaimed hosting site, an expired domain) and a provider that lets someone else claim that name without proving they own your domain."
  - "The attacker gets a real subdomain of yours: they can get a valid TLS certificate, read cookies scoped to the parent domain, phish convincingly, receive email via MX records, and abuse trust in CORS, CSP or OAuth configurations."
  - "Prevention is lifecycle discipline: remove DNS before deleting resources, use provider domain verification (Azure asuid TXT records, GitHub Pages verified domains), prefer alias records tied to resources, avoid wildcard records, and scan DNS continuously."
sources:
  - title: "Prevent dangling DNS entries and avoid subdomain takeover"
    publisher: Microsoft Learn (Azure security)
    url: https://learn.microsoft.com/en-us/azure/security/fundamentals/subdomain-takeover
  - title: "Test for Subdomain Takeover (WSTG-CONF-10)"
    publisher: OWASP Web Security Testing Guide v4.2
    url: https://wstg.owasp.org/v4.2/4-Web_Application_Security_Testing/02-Configuration_and_Deployment_Management_Testing/10-Test_for_Subdomain_Takeover/
  - title: "Verifying your custom domain for GitHub Pages"
    publisher: GitHub Docs
    url: https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages
---

Organizations create and delete cloud resources constantly: preview environments, marketing microsites, temporary demos, migrated services. Each one tends to get a friendly name, like `promo.example.com`, pointed at the provider's hostname. When the resource is deleted and the DNS record isn't, you have a **dangling DNS record**. If someone else can claim what it points to, they now control a subdomain of yours.

Microsoft's Azure guidance calls subdomain takeover a **common, high-severity threat** for organizations that regularly create and delete many resources.

## How it happens

Microsoft's walkthrough:

1. **Creation.** You deploy an app at `app-contogreat-dev-001.azurewebsites.net` and add a CNAME: `greatapp.contoso.com → app-contogreat-dev-001.azurewebsites.net`.
2. **Deprovisioning.** You delete the app but leave the CNAME. It still advertises a name that resolves to nothing you control.
3. **Takeover.** An attacker finds the dangling record, creates a resource with the **same provider hostname** in their own account, and traffic to `greatapp.contoso.com` now reaches their content.

OWASP's testing guide summarizes the two preconditions: a DNS record pointing to a **non-existent or inactive** resource or external service, and a provider that **doesn't properly verify subdomain ownership**.

### Variations

- **Hosted services.** OWASP's example: a company points `coderepo.victim.com` at GitHub, later migrates elsewhere, and forgets the record. An attacker claims the name with **GitHub Pages** on their own account.
- **Expired domains.** `www.victim.com` is a CNAME to `victimotherdomain.com`. That other domain **expires**, someone registers it, and they now control what `www.victim.com` serves.
- **NS delegation.** If a zone is delegated to nameservers on a domain that has expired (`nameserver.expireddomain.com`), whoever registers that domain controls **the whole delegated zone**, not just one record.
- **MX records.** Microsoft notes dangling MX records can let attackers **receive email** sent to legitimate subdomains.

## Why it's worse than a defaced page

Because the attacker serves content from **your** domain, they inherit trust:

- **Valid TLS.** Microsoft stresses that TLS doesn't protect you here: the attacker can obtain a **valid certificate** for the hijacked subdomain, since they genuinely control what it serves.
- **Cookies.** Many apps scope session cookies to the parent domain (`Domain=example.com`), so **every subdomain receives them**, `Secure` cookies included once the attacker has HTTPS. A taken-over subdomain can collect them. (This is one reason this blog's cookie post recommends host-only `__Host-` cookies.)
- **Phishing.** A login page on `account-help.example.com` is far more convincing than a lookalike domain.
- **Broken trust assumptions.** Microsoft lists escalation into XSS, CSRF and **CORS bypass**: anything that trusts `*.example.com`, such as CORS allow-lists, CSP sources, OAuth redirect URIs or `postMessage` origin checks, now trusts the attacker.
- **Leaked secrets.** If any application still sends data or OAuth credentials to the dangling name, Microsoft warns that data may now go to a third party.

## Finding dangling records

OWASP's testing approach:

1. **Enumerate** your DNS: from the zone files if you have them, otherwise with DNS enumeration tools.
2. For each **CNAME**, resolve the target. Responses like **NXDOMAIN**, **SERVFAIL** or **REFUSED** warrant investigation, as do provider "no such app" or default pages.
3. For **NS** records, check that the nameserver domains are still registered and yours. If a nameserver's domain is available to buy, the zone is vulnerable.
4. Check that every target belongs to **your** accounts, not just that it exists.

Microsoft adds an inventory angle: regularly export the FQDNs of your cloud resources (Azure offers a script, Get-DanglingDnsRecords, built on Azure Resource Graph) and compare them with your DNS zones. Every CNAME into a provider domain such as `*.azurewebsites.net` should match a resource **you own**.

## Preventing takeover

### Provider features

- **Domain verification.** Azure App Service supports an `asuid.<subdomain>` **TXT record** with your verification ID. With it in place, **no other subscription can validate** your custom domain, so even if someone recreates the app name, they can't serve traffic for your domain. GitHub Pages lets you **verify** a domain for your account or organization, after which only your repositories can publish Pages sites on that domain and its **immediate** subdomains.
- **Alias records.** Azure DNS alias records tie a DNS record to the **lifecycle of the resource**. Delete the resource and the record becomes empty instead of dangling. Coverage is limited (Front Door, Traffic Manager, CDN endpoints, public IPs), so use them where available.
- **Avoid wildcard DNS.** GitHub warns that wildcards like `*.example.com` put you at **immediate risk** of takeover even with verification: verifying `example.com` protects `a.example.com`, but `b.a.example.com` can still be claimed under the wildcard.
- **Detection.** Some platforms alert on dangling records. Microsoft Defender for App Service, for example, flags an App Service site that was removed while its custom domain still points at it.

### Process

Most takeovers are a **decommissioning** bug. Microsoft's recommendations:

- Put **"remove DNS entry"** on the required checklist for decommissioning any service. Better still, manage DNS and resources together in infrastructure as code, so deleting one deletes the other.
- Use **delete locks** on resources that have custom DNS names, as a reminder that the mapping must go first.
- Keep a **service catalog** of endpoints and their owners, and review DNS regularly against it.
- When you find a dangling record: **remove it** (or point it back to a resource you own), **investigate** whether it was already exploited, and find out **why** it was missed.

OWASP's summary of remediation is the same: remove the vulnerable records, and monitor continuously.

## A checklist

- [ ] DNS managed alongside the resources it points to, removed in the same change
- [ ] Domain verification enabled on every provider that offers it
- [ ] Alias records where supported, and no wildcard records pointing at shared platforms
- [ ] Automated scan: every CNAME, NS and MX target resolves to something you own, and every delegated domain is still registered
- [ ] Session cookies host-only (`__Host-`), not shared with all subdomains
- [ ] Trust lists (CORS, CSP, OAuth redirects) name exact hosts, not `*.example.com`

## In short

A dangling DNS record, a CNAME, NS or MX pointing at something you no longer own, lets anyone who claims that resource serve content on your subdomain, with a valid certificate, access to parent-domain cookies, and every trust your other systems extend to your domain. Find dangling records by checking every target resolves to a resource you own, remove DNS when you remove resources, turn on provider domain verification, avoid wildcards, and keep cookies and trust lists scoped to exact hosts.
