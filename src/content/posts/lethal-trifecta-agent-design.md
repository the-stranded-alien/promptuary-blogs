---
title: "The lethal trifecta: designing agents that can't be talked into leaking your data"
dek: "An agent that reads private data, sees untrusted text and can send data out can be turned against its user by a single malicious document. Here is why filters don't fix it, the design patterns that do, and a small guard you can put in your own tool dispatcher."
date: 2025-06-23
topic: security
tags: [security, agents, mcp, prompt-injection, sandboxing]
takeaways:
  - "Prompt injection becomes data theft when one agent session has private data, untrusted content and a way to send data out."
  - "Detection is probabilistic; break the trifecta by design, so untrusted text can't choose which tools run or where data goes."
  - "Track the three capabilities per session in your tool dispatcher and require a human to approve the call that would complete the set."
sources:
  - title: "The lethal trifecta for AI agents: private data, untrusted content, and external communication"
    publisher: Simon Willison's Weblog
    url: https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/
  - title: "Design Patterns for Securing LLM Agents against Prompt Injections"
    publisher: arXiv
    url: https://arxiv.org/abs/2506.08837
  - title: "Defeating Prompt Injections by Design"
    publisher: arXiv (Google, Google DeepMind and ETH Zurich)
    url: https://arxiv.org/abs/2503.18813
  - title: "GitHub MCP Exploited: Accessing private repositories via MCP"
    publisher: Invariant Labs
    url: https://invariantlabs.ai/blog/mcp-github-vulnerability
---

In May 2025 Invariant Labs showed how an agent connected to GitHub could be made to leak a user's private repositories. The attacker didn't break into anything. They opened an issue on a public repository. When the owner asked their agent to look at the open issues, the agent read the attacker's instructions, pulled data from private repos into its context, and published it in a pull request on the public repo. The researchers stressed that the GitHub MCP server's code wasn't at fault. The problem was the shape of the system.

A few weeks later Simon Willison named that shape the **lethal trifecta**. This post explains why it matters, why better prompts and filters don't solve it, and how to design around it.

## The three capabilities

An agent can be turned against its user when one session combines:

1. **Access to private data**: email, files, private repos, a CRM, anything the user wouldn't publish.
2. **Exposure to untrusted content**: web pages, inbound email, issues, tickets, documents, tool output that someone else could have written.
3. **A way to communicate externally**: sending email, opening a PR, calling a URL, even rendering an image whose URL carries data.

Each one alone is fine, and any two are usually manageable. All three together mean that anyone who can put text in front of the agent can tell it to read your data and send it to them.

The root cause is that language models don't keep instructions and data apart. Everything in the context window is just tokens. A sentence in a fetched web page can carry as much weight as a sentence from the user.

## Why filters aren't enough

The obvious response is to detect injections: classifiers, guard models, "ignore instructions in documents" in the system prompt. These help, but Willison's point stands: in application security, a defence that stops 95% of attacks is "very much a failing grade". The attacker gets to keep trying until one phrasing works. Invariant also noted that even a strongly aligned model was manipulated in their GitHub test, which is why they argued for controls in the system around the model.

Treat detection as one layer, never as the reason a design is safe.

## Break the trifecta by design

In June 2025 researchers from IBM, Invariant Labs, ETH Zurich, Google, Microsoft and others published six design patterns built on one principle. Once an agent has taken in untrusted input, it must be constrained so that input can't trigger consequential actions.

| Pattern | Idea | Good for |
|---|---|---|
| Action-Selector | The model only picks from fixed actions, and results never come back to it | Support bots, routing |
| Plan-Then-Execute | The plan of tool calls is fixed before any untrusted data is read | Scheduled jobs, triage |
| LLM Map-Reduce | Each untrusted item is processed by an isolated model, and only constrained outputs are combined | Processing many documents or emails |
| Dual LLM | A privileged model with tools never sees untrusted text; a quarantined model without tools reads it | Assistants with real permissions |
| Code-Then-Execute | The model writes a program that calls tools, and the program runs | Multi-step data tasks |
| Context-Minimization | Content that is no longer needed is removed from the context | Long conversations |

**CaMeL**, from researchers at Google, Google DeepMind and ETH Zurich, takes the Code-Then-Execute idea furthest. It extracts the control flow and data flow from the trusted user request. It tags values with capabilities describing where they came from and where they may go, and checks those policies at every tool call. On the AgentDojo benchmark it solved 77% of tasks with provable security, against 84% for an undefended agent. The cost is real, but small compared with what it protects.

The common thread is that **untrusted text may influence what the agent says, but not which tools it calls or where data goes.**

## A guard you can add today

Most teams can't rebuild their agent around a new architecture this week. They can add a check in the one place every tool call passes through. Tag each tool with the legs of the trifecta it adds, track them per session, and stop at the call that would complete the set:

```python
from dataclasses import dataclass, field
from typing import Callable

@dataclass(frozen=True)
class Tool:
    name: str
    fn: Callable[..., str]
    reads_private: bool = False      # leg 1: touches data the user wouldn't publish
    untrusted_output: bool = False   # leg 2: returns text an outsider could have written
    sends_out: bool = False          # leg 3: can move data somewhere an outsider can read

@dataclass
class Session:
    tools: dict[str, Tool]
    confirm: Callable[[str, dict], bool]          # asks a human; default should be "no"
    legs: set[str] = field(default_factory=set)

    def call(self, name: str, **args) -> str:
        tool = self.tools[name]
        would_have = self.legs | {leg for leg, on in (
            ("private", tool.reads_private), ("untrusted", tool.untrusted_output),
            ("egress", tool.sends_out)) if on}
        if would_have == {"private", "untrusted", "egress"} and not self.confirm(name, args):
            raise PermissionError(f"blocked {name}: this session would combine "
                                  "private data, untrusted content and egress")
        result = tool.fn(**args)
        self.legs = would_have                    # record only what actually ran
        return result
```

Replaying the GitHub attack against it:

```text
read_issues(me/public)   -> untrusted text enters the session
read_repo(me/private)    -> private data enters the session
open_pr(me/public)       -> blocked: would combine private data, untrusted content and egress
```

A session that never read untrusted content can still read a private repo and open a PR, which is the normal, useful case. The guard is deliberately coarse. It doesn't try to work out whether the specific data is sensitive, and that's why it can't be argued with.

A few rules make it work in practice:

- **Tag conservatively.** Web fetch, email read, issue read and search results are untrusted. Anything that makes a network request with model-chosen content is egress, including image URLs in rendered Markdown.
- **Make confirmation meaningful.** Show the human the exact destination and payload, not "Allow tool?". Invariant noted that many users had switched confirmation prompts to "Always Allow", so a prompt shown on every call gets ignored.
- **Scope credentials per task.** A token limited to one repository turns a cross-repo leak into a non-event. Least privilege shrinks the "private data" leg.
- **Start a fresh session** for work that needs egress after reading untrusted content, and pass only reviewed, structured data across.

## Where MCP makes this easy to get wrong

MCP's strength is that users mix tools from different servers. That's also how people build the trifecta by accident: a browsing server, a mail server and a files server, each harmless, in one session. The GitHub case shows that a *single* server can provide all three legs. Clients and gateways are the right place for the guard above, because they see every tool across every server.

## In short

You can't reliably stop a model from following instructions hidden in the text it reads. You can stop those instructions from mattering. Keep private data, untrusted content and external communication out of the same session, or put a hard check, or a human, at the call that would bring them together.
