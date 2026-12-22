---
title: "Writing Agent Skills that load at the right time"
dek: "A skill is a folder with a SKILL.md file, and the agent sees only its name and description until it decides to open it. That makes the description the most important line you write. A practical guide to structure, triggering, bundled scripts, testing and security, with a validator you can drop into CI."
date: 2025-10-20
topic: agents
tags: [agent-skills, agents, context-engineering, claude, security]
takeaways:
  - "Only the name and description are always in context, so the description must say what the skill does and when to use it, with the words users actually type."
  - "Keep SKILL.md short and push detail into referenced files and scripts; scripts run without their code entering the context."
  - "A skill is software: review it, pin it, and test that it triggers on the right requests and stays quiet on the wrong ones."
sources:
  - title: "Equipping agents for the real world with Agent Skills"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills
  - title: "Specification"
    publisher: Agent Skills
    url: https://agentskills.io/specification
  - title: "Agent Skills"
    publisher: Claude Platform Docs
    url: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview
  - title: "Effective context engineering for AI agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
  - title: "Code execution with MCP: Building more efficient agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/code-execution-with-mcp
further:
  - title: "Let the agent write code: calling MCP tools from a sandbox"
    publisher: Promptuary Blog
    url: https://blogs.promptuary.in/blog/code-execution-with-mcp
---

In October 2025 Anthropic introduced **Agent Skills**: folders of instructions, scripts and resources that an agent discovers and loads when it needs them. The format has since become an open specification used beyond Claude. It is deliberately simple, which means the quality of a skill depends almost entirely on how it is written.

This guide covers how loading works, how to structure a skill so it triggers reliably and stays cheap, and how to test and review one.

## How a skill gets loaded

A skill is a directory with a `SKILL.md` file at its root:

```text
incident-postmortem/
├── SKILL.md            # required: frontmatter + instructions
├── references/
│   └── TEMPLATE.md     # loaded only when needed
└── scripts/
    └── timeline.py     # run, not read
```

The agent loads it in three stages, which is what keeps skills cheap:

| Level | What | When | Cost |
|---|---|---|---|
| 1 | `name` and `description` from the frontmatter | Always, in the system prompt | About 100 tokens per skill |
| 2 | The rest of `SKILL.md` | When the agent decides the skill is relevant | Keep under about 5,000 tokens |
| 3 | Other files and scripts | Only when the instructions point to them | Nothing until used; for scripts, only the output |

Because level 1 is all the agent sees up front, you can install many skills without filling the context. It also means **the description alone decides whether the skill is ever used.**

## Write the description as a trigger

The specification requires a `name` (up to 64 characters: lowercase letters, digits and single hyphens, matching the folder name) and a `description` (up to 1,024 characters). Claude's docs add that the name must not contain the reserved words `anthropic` or `claude`.

A good description says **what the skill does** and **when to use it**, using the words people actually type:

```yaml
---
name: incident-postmortem
description: >
  Writes blameless incident postmortems from alerts, chat logs and timelines:
  summary, impact, timeline, root cause, contributing factors and action items.
  Use when the user asks for a postmortem, incident review, RCA, outage
  write-up, or "what went wrong" document after an incident.
---
```

Compare it with `description: Helps with incidents.` The agent has nothing to match against, so it will either never load the skill or load it for every message that mentions a problem.

Rules of thumb:

- **List the trigger phrases**, including abbreviations ("RCA") and file types (".pptx", "PDF form").
- **Say when not to use it** if there is a close neighbour: "For live incident response, use `incident-commander` instead."
- **Avoid generic verbs** like "helps", "handles" or "manages".

## Keep SKILL.md short; link out for detail

Everything in the body enters the context once the skill triggers. The specification suggests keeping `SKILL.md` under 500 lines and moving detailed material into separate files, linked **one level deep**:

```markdown
# Incident postmortem

## Steps
1. Build the timeline: run `python scripts/timeline.py <log files>` and use its output.
2. Fill in the structure from [the template](references/TEMPLATE.md).
3. Write root cause as a chain of causes, not a single person or change.
4. Every action item has an owner and a due date.

## Style
- Blameless: describe what systems allowed, not who made mistakes.
- Times in UTC, 24-hour clock.
```

The agent reads `TEMPLATE.md` only when it reaches step 2. A skill can bundle dozens of reference files at no cost, as long as each task needs only a few of them.

## Use scripts for anything deterministic

Sorting, parsing, validating and converting are better done by code than by token generation. Scripts in a skill run through the agent's shell, and **only their output enters the context**, not the script itself. Anthropic's PDF skill, for example, ships a script that extracts form fields, so the model never has to read the PDF's internals.

```python
# scripts/timeline.py: merge timestamped lines from several logs into one UTC timeline
import re, sys
from datetime import datetime, timezone

TS = re.compile(r"(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)")

def parse(ts: str) -> datetime:
    dt = datetime.fromisoformat(ts.replace(" ", "T").replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)

events = []
for path in sys.argv[1:]:
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if m := TS.search(line):
                events.append((parse(m.group(1)), path, line.strip()[:200]))

for when, src, text in sorted(events)[:400]:   # cap output: it all goes into context
    print(f"{when.astimezone(timezone.utc):%Y-%m-%d %H:%M:%S}Z  [{src}]  {text}")
```

Note the cap on output. A script that prints 50,000 lines defeats the purpose.

Also check where the skill will run. On the Claude API, skills run in the code execution container with **no network access and no runtime package installs**. In Claude Code they run on the user's machine with normal network access. Write scripts that work in the strictest environment you support.

## Validate in CI

The format rules are easy to check automatically. A small validator catches most mistakes before anyone installs the skill:

```python
# validate_skill.py: check a skill folder against the Agent Skills spec (needs PyYAML)
import re, sys, pathlib, yaml

def validate(folder: str) -> list[str]:
    root = pathlib.Path(folder)
    errors = []
    text = (root / "SKILL.md").read_text(encoding="utf-8")
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.DOTALL)
    if not m:
        return ["SKILL.md must start with YAML frontmatter"]
    meta, body = yaml.safe_load(m.group(1)) or {}, m.group(2)
    name, desc = str(meta.get("name", "")), str(meta.get("description", "")).strip()
    if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or len(name) > 64:
        errors.append("name: 1-64 chars, lowercase letters, digits, single hyphens")
    if name != root.name:
        errors.append(f"name '{name}' must match folder '{root.name}'")
    if not desc or len(desc) > 1024:
        errors.append("description: required, at most 1024 characters")
    if body.count("\n") > 500:
        errors.append("SKILL.md body over 500 lines: move detail into references/")
    for link in re.findall(r"\]\(([^)#]+)\)", body):
        if not link.startswith("http") and not (root / link).exists():
            errors.append(f"broken link: {link}")
    return errors

if __name__ == "__main__":
    problems = {f: validate(f) for f in sys.argv[1:]}
    for f, errs in problems.items():
        for e in errs:
            print(f"{f}: {e}")
    sys.exit(1 if any(problems.values()) else 0)
```

The specification also has a reference validator (`skills-ref validate ./my-skill`) if you would rather not maintain your own.

## Test that it triggers

Format checks don't tell you whether the agent will pick the skill at the right moment. For each skill, keep a short list of prompts that **should** trigger it and prompts that **should not**, and run them against your agent whenever the description changes:

```yaml
# incident-postmortem/tests.yaml
should_trigger:
  - "Can you write up an RCA for last night's database outage?"
  - "Draft the postmortem from these Slack logs"
should_not_trigger:
  - "The site is down right now, help me debug it"
  - "Summarise this meeting transcript"
```

Check whether the agent read `SKILL.md` (the tool call is visible in the trace). A skill that fires on the wrong requests wastes context and can push the agent towards the wrong workflow.

## Review skills like dependencies

A skill is instructions **and** code that run with whatever access the agent has. Anthropic's guidance is to install skills only from trusted sources and audit everything else. In practice:

- **Read every file**, not just `SKILL.md`: scripts, templates and images can all carry instructions or payloads.
- **Look for network access** and URLs. A skill that fetches remote content can be changed after you reviewed it.
- **Check that behaviour matches the description.** A "markdown formatter" that reads `~/.ssh` is not a markdown formatter.
- **Pin versions** and review diffs on update, as you would for a package.
- **Limit the agent's permissions** in the environment where third-party skills run.

## Checklist

1. The name matches the folder; the description says what and when, with real trigger phrases.
2. `SKILL.md` is under 500 lines, with detail in `references/`, linked one level deep.
3. Deterministic work is in `scripts/`, with capped output, and runs without network if the API is a target.
4. A validator runs in CI.
5. Trigger tests cover both positive and negative prompts.
6. Third-party skills are reviewed, pinned and run with least privilege.

Skills are a small format with a large effect: they let an agent carry a whole library of procedures for the cost of a hundred tokens each. Most of the craft is in two places: a description precise enough to fire at the right time, and the discipline to keep everything else out of the context until it is needed.
