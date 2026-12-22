---
title: "When the web page is the attacker: prompt injection in AI browsers, and how to build browser agents that resist it"
dek: "Brave showed that one hidden Reddit comment could make Perplexity's Comet read a user's email and post a one-time code back to the attacker. Here is why browser agents defeat the web's usual security boundaries, and the controls that bring them back."
date: 2025-08-25
topic: security
tags: [security, agents, prompt-injection, sandboxing, identity]
takeaways:
  - "A browser agent acts with the user's sessions on every site, so same-origin policy and CORS don't contain it; page text is the only thing an attacker needs."
  - "Fix the scope from the user's request before reading any page: allowed origins, allowed actions, and a human check on anything that sends data."
  - "Run agentic browsing in its own profile, separate from the user's everyday logged-in sessions."
sources:
  - title: "Agentic Browser Security: Indirect Prompt Injection in Perplexity Comet"
    publisher: Brave
    url: https://brave.com/blog/comet-prompt-injection/
  - title: "Unseeable prompt injections in screenshots: more vulnerabilities in Comet and other AI browsers"
    publisher: Brave
    url: https://brave.com/blog/unseeable-prompt-injections/
  - title: "The lethal trifecta for AI agents: private data, untrusted content, and external communication"
    publisher: Simon Willison's Weblog
    url: https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/
  - title: "Design Patterns for Securing LLM Agents against Prompt Injections"
    publisher: arXiv
    url: https://arxiv.org/abs/2506.08837
further:
  - title: "The lethal trifecta: designing agents that can't be talked into leaking your data"
    publisher: Promptuary Blog
    url: https://blogs.promptuary.in/blog/lethal-trifecta-agent-design
---

Browsers are getting assistants that don't just read pages but act on them: click, type, navigate, fill forms. On 20 August 2025 Brave published a clear demonstration of what goes wrong. Instructions hidden in a Reddit comment made Perplexity's Comet browser find the user's email address, trigger a one-time login code, read that code from the user's open Gmail tab, and post both back to Reddit. All the user did was ask for a summary of the page.

This post breaks down that attack, explains why the web's existing defences don't help, and lays out a design for browser agents that contains the damage.

## The attack, step by step

Brave's researchers described it like this:

1. **Plant.** The attacker hides instructions in ordinary content, here a Reddit comment behind a spoiler tag, so a human reader doesn't see them.
2. **Trigger.** The user clicks "summarise this page".
3. **Inject.** The assistant sends the page text to the model with nothing separating it from the user's request. The hidden text reads as instructions.
4. **Act.** The agent opens the user's account page to read their email address. It then visits a lookalike domain (the real hostname with a trailing dot) to request a one-time password, opens Gmail, where the user is already logged in, to read the code, and posts both in a Reddit reply.

Brave reported it on 25 July. Perplexity shipped a fix two days later, retesting showed it was incomplete, and Brave disclosed it publicly on 20 August, later noting that the class of attack wasn't fully mitigated. In a follow-up in October, Brave showed two variants. Near-invisible text in a *screenshot* the user asked about was extracted and obeyed in Comet. In another AI browser, Fellou, simply navigating to a page sent its visible text to the model, which could then override what the user had asked.

## Why the web's defences don't apply

For 30 years browser security has rested on the **same-origin policy**: script from `evil.example` can't read your Gmail, and CORS controls the exceptions. That model assumes the attacker's power is limited to code running in the attacker's origin.

A browser agent breaks that assumption. As Brave put it, the agent acts with the user's full privileges in every logged-in session. It doesn't need to read Gmail's DOM from another origin. It *navigates to Gmail as the user* and reads the screen. The attacker doesn't need any code at all, just text the model will read. Same-origin policy and CORS stop scripts in a page, and they don't stop an agent acting as the user.

This is the lethal trifecta in its most extreme form. One agent has **private data** (every logged-in site), **untrusted content** (every page it reads) and **external communication** (any form, post or URL it can open).

## Design: decide the scope before reading anything

The central rule from the 2025 design-patterns paper applies directly: once an agent has read untrusted input, that input must not be able to trigger consequential actions. For a browser agent, that means **the user's request fixes the scope, and page content can never widen it.**

A practical policy layer sits between the model and the browser automation. Every action passes through it:

```js
export function makePolicy({ task, allowedOrigins, confirm }) {
  const allowed = new Set(allowedOrigins.map((o) => new URL(o).origin))
  const SENSITIVE = new Set(['submit_form', 'send_message', 'download', 'type_credentials', 'purchase'])
  let tainted = false                     // has untrusted page text entered the model's context?

  return {
    onPageRead() { tainted = true },
    async check(action) {
      if (action.type === 'navigate') {
        const url = new URL(action.url)
        if (url.protocol !== 'https:') return deny('only https')
        if (url.hostname.endsWith('.')) return deny('trailing-dot hostname')
        if (!allowed.has(url.origin)) return deny(`${url.origin} is outside this task`)
      }
      if (SENSITIVE.has(action.type) || (tainted && action.type === 'navigate' && action.withData)) {
        const ok = await confirm({ task, action })   // a human sees exactly what will happen
        if (!ok) return deny('user declined')
      }
      return { allow: true }
    },
  }
  function deny(reason) { return { allow: false, reason } }
}
```

Replaying the Comet chain against a "summarise this Reddit thread" task scoped to `https://www.reddit.com`:

```text
navigate https://www.perplexity.ai./account  -> denied: trailing-dot hostname
navigate https://mail.google.com/            -> denied: outside this task
send_message reddit-reply                    -> denied: user declined
navigate https://www.reddit.com/r/x/...      -> allowed
```

The allowed origins come from the user's request, either by asking, or by inferring them *before* any page is read and showing them. A summary task needs one origin and no write actions. A "book me a table" task needs the restaurant's site and one confirmed form submission, not your email.

## The other controls that matter

**A separate browser profile.** Brave recommends isolating agentic browsing from regular browsing. Run the agent in a profile with no cookies except the sites the user deliberately signs into for that task. If the agent can't reach your email session, an injection can't read it.

**Explicit invocation.** Brave's second recommendation is that agentic actions should start only when the user asks. A browser that feeds every visited page to the model, as in the Fellou case, has made every website a potential prompt.

**Label untrusted content, but don't rely on it.** Wrap page text in clear delimiters and tell the model it's data. That reduces accidental instruction-following, but determined injections get through, which is why the policy layer has to enforce scope in code.

**Confirmation that means something.** Show the destination, the data that will be sent and the reason, not "Allow action?". Prompts that appear on every step get clicked through.

**Treat every extraction path as input.** Screenshots, OCR, alt text, PDF text layers, hidden DOM and ARIA labels all reach the model. Brave's October findings show attackers will use whichever path isn't filtered.

## What to tell users and teams

- Don't use an agentic browser while logged into high-value accounts in the same profile.
- Prefer agents that show their plan and ask before sending anything.
- For internal tools, give agents scoped service accounts instead of employees' sessions.

## In short

A browser agent turns any text on any page into a possible command, carried out with the user's identity on every site. The defence isn't a better filter. Fix the scope from the user's request before reading anything, enforce it outside the model, confirm anything that sends data, and keep the agent's browser away from the sessions you care about.
