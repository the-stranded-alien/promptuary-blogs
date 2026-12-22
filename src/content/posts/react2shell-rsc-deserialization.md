---
title: "React2Shell, explained from the patch: why deserialising Server Function requests led to remote code execution"
dek: "CVE-2025-55182 let an unauthenticated request run code on servers using React Server Components. Here is what Server Functions decode, what the fix in React 19.2.1 actually changed, the general bug class behind it, and what to do beyond upgrading."
date: 2025-12-08
topic: security
tags: [security, react, nextjs, typescript, supply-chain]
takeaways:
  - "Any app that supports React Server Components could be attacked, even with no Server Functions of its own, because the server decodes client-sent payloads before your code runs."
  - "The fix adds own-property checks wherever a client-supplied name or path is looked up, and moves internal state out of reach of the payload."
  - "Upgrade React and your framework to the newest patch in your line; the original fix was followed by further DoS and source-exposure CVEs."
sources:
  - title: "Critical Security Vulnerability in React Server Components"
    publisher: React blog
    url: https://react.dev/blog/2025/12/03/critical-security-vulnerability-in-react-server-components
  - title: "Summary of CVE-2025-55182"
    publisher: Vercel
    url: https://vercel.com/changelog/cve-2025-55182
  - title: "Critical Security Vulnerability in React Server Components (Security Advisory 2025-041)"
    publisher: CERT-EU
    url: https://cert.europa.eu/publications/security-advisories/2025-041/
  - title: "Comparing v19.2.0...v19.2.1"
    publisher: GitHub (facebook/react)
    url: https://github.com/facebook/react/compare/v19.2.0...v19.2.1
---

On 3 December 2025 the React team disclosed **CVE-2025-55182**, rated CVSS 10.0. A crafted HTTP request, with no authentication, could execute code on a server running React Server Components. Lachlan Davidson reported it through Meta's bug bounty on 29 November. Within days it was widely known as "React2Shell", and every framework built on RSC, Next.js first among them, shipped emergency releases.

The React team's advisory deliberately held back the mechanics until the fix had rolled out. The patch itself is public, though, and it's a clear lesson in a bug class that every framework author and API designer should recognise. This post explains it from the diff.

## What the server decodes

React **Server Functions** (the `'use server'` functions you call from the client) work by serialisation. The client turns a call and its arguments into an HTTP request using React's Flight reply format. The server decodes that payload back into JavaScript values and a reference to the function to run.

Decoding is richer than `JSON.parse`. The format can express references between parts of the payload (one value pointing at another, optionally down a property path), promises, files and streams, and references to server modules by ID and export name. To support all that, the decoder builds internal "chunk" objects, resolves references between them, and looks up exports by name.

The key point from the advisory: **your app could be vulnerable even if it defined no Server Functions**, as long as it supported React Server Components. The decoding happens in the framework's request handling, before any of your code decides whether a request is legitimate.

## What the fix changed

The `v19.2.0...v19.2.1` comparison shows the security changes in two places.

**1. Export lookups by name.** In each bundler integration (`react-server-dom-webpack`, `-turbopack`, `-parcel`), `requireModule` used to return `moduleExports[metadata[NAME]]` directly. The name comes from the client. After the fix:

```js
if (hasOwnProperty.call(moduleExports, metadata[NAME])) {
  return moduleExports[metadata[NAME]];
}
return undefined;
```

**2. Walking reference paths.** In `ReactFlightReplyServer.js`, the code that follows a reference down a property path now only steps into keys the object actually owns:

```js
const name = path[i];
if (typeof value === 'object' && hasOwnProperty.call(value, name)) {
  value = value[name];
}
```

The same file also restructures the chunk objects. Internal state such as the `_response` back-pointer is removed from the chunk and kept behind a private `Symbol`, so a value assembled from the payload can no longer pose as, or reach into, the decoder's own internals.

## The bug class: client-controlled property names

The common thread is a lookup like `obj[nameFromClient]`. In JavaScript, every ordinary object inherits properties it doesn't own: `constructor`, `__proto__`, `toString` and more. Walk a path an attacker chooses and you can leave the data entirely:

```js
function resolvePathUnsafe(root, path) {
  let v = root
  for (const key of path) v = v[key]
  return v
}
function resolvePathSafe(root, path) {
  let v = root
  for (const key of path) {
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, key)) return undefined
    v = v[key]
  }
  return v
}

const payload = { user: { name: 'Ada' } }
resolvePathUnsafe(payload, ['user', 'constructor', 'constructor']) // => Function
resolvePathSafe(payload, ['user', 'constructor', 'constructor'])   // => undefined
resolvePathSafe(payload, ['user', 'name'])                          // => 'Ada'
```

`{}.constructor` is `Object`, and `Object.constructor` is `Function`, which turns a string into executable code. Getting from "I can reach `Function`" to "I can call it with my string" depends on what the decoder does with resolved values next. With promise-like objects and callbacks in the mix, as in a streaming decoder, there are plenty of places where something gets called. Public write-ups after the disclosure describe such chains; the patch removes the first step by never resolving names the object doesn't own.

The demo above is a generic illustration, not a working exploit for React. The point is the pattern: **if a client can name a property, the lookup must be own-property only, or go through an explicit allow-list.**

## What to do

### Upgrade, to the newest patch, not the first one

The vulnerable packages were `react-server-dom-webpack`, `react-server-dom-parcel` and `react-server-dom-turbopack` at 19.0, 19.1.0, 19.1.1 and 19.2.0. The first fixed releases were 19.0.1, 19.1.2 and 19.2.1, and Next.js shipped patched releases on every affected line from 15.0 to 16.0, plus canaries. The React advisory was later updated with **four follow-up CVEs** (three denial-of-service issues and one source-code exposure), so the right target is the newest patch release in your line, as listed in the advisory, not the first fix.

```bash
npm ls react-server-dom-webpack react-server-dom-turbopack react-server-dom-parcel
npm install react@latest react-dom@latest react-server-dom-webpack@latest   # or your framework's patched version
```

Check the lockfile afterwards. Frameworks often *bundle* these packages, so the framework version matters as much as your direct dependencies.

### Don't stop at the WAF

Vercel and other hosts deployed WAF rules quickly. Both Vercel and the React team said explicitly not to rely on them. Pattern-matching a rich serialisation format is a race the defender loses.

### Assume compromise if you were exposed and slow

If you ran a vulnerable version on the public internet after disclosure, treat it as an incident. Review logs for unusual POSTs to RSC endpoints, look for unexpected processes or outbound connections, and rotate the secrets the server process could read: environment variables, database credentials, API keys.

### Make the next one smaller

- **Least privilege for the render server.** A frontend server that can only reach a backend API through scoped tokens leaks far less than one holding database admin credentials.
- **Egress controls.** RCE payloads usually phone home or download a second stage. Blocking unexpected outbound traffic turns many exploits into failed attempts.
- **Track your framework's security feed.** Framework-level deserialisation bugs land in your app without you writing a line of code.

## In short

Server Functions mean your server decodes a rich, client-supplied format before your code runs. React2Shell came from looking up client-chosen names and paths without checking that the object owned them, which let a payload walk into JavaScript's own machinery. The fix is own-property checks and private internals. Your part is to upgrade to the latest patch, treat exposure as an incident, and limit what a compromised render server can reach.
