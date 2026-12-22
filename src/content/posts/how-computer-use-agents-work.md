---
title: "How computer-use agents work: screenshots, coordinates and the loop that drives a desktop"
dek: "Some tasks have no API, only a screen. Computer-use agents operate software the way people do: look at a screenshot, decide where to click or what to type, then look again. This post explains the agent loop, how coordinates and scaling work, why GUI grounding is the hard part, what benchmarks like OSWorld measure, and how to run these agents safely."
date: 2026-09-02
topic: agents
tags: [agents, computer-use, multimodal, automation, security]
takeaways:
  - "A computer-use agent is a loop: the model sees a screenshot, emits actions like click at (x, y), type or key, your code executes them in a VM or container, and returns a new screenshot."
  - "Grounding (mapping 'the Save button' to exact pixels) is the hard part; OSWorld found the best model of early 2024 completed 12% of real desktop tasks against 72% for humans, failing mostly on GUI grounding and operational knowledge."
  - "Run agents in an isolated VM with minimal privileges, no access to sensitive accounts and an allowlist of domains; on-screen text can carry prompt injections, so require human confirmation for consequential actions and have the agent verify each step."
sources:
  - title: "OSWorld: Benchmarking Multimodal Agents for Open-Ended Tasks in Real Computer Environments"
    publisher: arXiv (Xie et al., 2024)
    url: https://arxiv.org/abs/2404.07972
  - title: "Developing a computer use model"
    publisher: Anthropic
    url: https://www.anthropic.com/news/developing-computer-use
  - title: "Computer use tool"
    publisher: Claude Developer Platform documentation
    url: https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
---

APIs are the best way for an agent to act: structured, fast and checkable. But a lot of real work happens in software that has no API, or whose API doesn't cover what's needed: legacy desktop apps, internal admin consoles, government forms, design tools. **Computer-use agents** handle that work the way a person does, by looking at the screen and using a mouse and keyboard.

## The loop

Underneath, a computer-use agent is the same tool-use loop as any other agent, with a different set of tools:

1. Your application gives the model a task and a **screenshot** of a desktop running in a VM or container.
2. The model replies with one or more **actions**: take a screenshot, move the mouse, click at `(x, y)`, type text, press a key combination, scroll, or **zoom** into a region to read small text.
3. Your code **executes** each action on the virtual display and returns results: an image for screenshot and zoom, and a short acknowledgment otherwise.
4. Repeat until the model says it's done or you hit a limit.

The typical environment, as Anthropic's docs describe it, is a virtual X11 display (for example Xvfb) inside a container, with tool implementations translating "click at (512, 300)" into real input events, and an agent loop shuttling actions and screenshots back and forth.

Models can also return **batches** of actions (click, type, then screenshot) in one response. Your code runs them **in order**, not in parallel, since each depends on the screen state the last one left behind.

## Coordinates and scaling

Every coordinate the model emits is in the **pixel space of the screenshots you send**, with the origin at the top left. That has practical consequences:

- If you **downscale** screenshots to fit image size limits, you must **scale the model's coordinates back up** before clicking on the real display, or every click lands in the wrong place.
- Higher resolutions make text more legible but cost more tokens per screenshot. **Zoom** lets the model inspect a region at full resolution without sending every frame large.
- Anthropic's launch write-up notes that teaching the model to **count pixels accurately** was critical to making computer use work at all.

## Why it's hard: grounding

The core difficulty is **grounding**: turning "click the Export button in the File menu" into the exact pixels of a small, possibly ambiguous UI element, across themes, resolutions and app versions.

The **OSWorld** benchmark (Xie et al., 2024) made this measurable: **369 real tasks** across Ubuntu, Windows and macOS, covering web and desktop apps, file I/O and multi-app workflows, scored by checking the **actual end state** rather than the agent's description of it. At publication:

- Humans completed **72%** of tasks.
- The best model completed **12%**.
- The main failure modes were **GUI grounding** and **operational knowledge** (knowing how the software works).

When Anthropic released computer use in October 2024, it reported **14.9%** on OSWorld's screenshot-only setting, against 7.7% for the next-best model, and was candid that the capability was **slow and often error-prone**. Its screenshot "flipbook" view could miss brief notifications, and actions like dragging and zooming weren't yet supported. Models have improved substantially since, but the shape of the problem is the same: perception, grounding and recovering from mistakes.

## Making agents more reliable

Lessons from the docs and from building these systems:

- **Verify every step.** The docs note the model sometimes assumes an action worked without checking. Prompt it to take a screenshot after each step, state what it sees, and retry if the step failed.
- **End batches with a screenshot**, or attach one automatically to the last result, so the model always sees the current state.
- **Put instructions before the image** in a message. Anthropic reports this improves click accuracy.
- **Prefer keyboard shortcuts** when UI elements are fiddly, such as dropdowns or scrollbars.
- **Give examples** of successful screenshots and actions for repeated workflows.
- **Use APIs where they exist.** Computer use is the fallback for the steps that have no better interface, not a replacement for structured tools.
- **Budget the loop.** Cap steps, time and cost, and detect repeated identical actions.

## Running them safely

A computer-use agent can do anything its environment allows, and it **reads untrusted content all day**: web pages, emails, documents, images. Anthropic's docs recommend:

1. A **dedicated virtual machine or container with minimal privileges**.
2. **No access to sensitive data** such as account credentials.
3. **Internet access limited to an allowlist** of domains.
4. **Human confirmation** for actions with real-world consequences (purchases, sending messages, accepting terms, deleting data) and for anything requiring explicit consent.

The biggest specific risk is **prompt injection**. Text on a web page or inside an image can carry instructions, and the docs acknowledge the model may sometimes follow instructions found in content even when they conflict with yours. Anthropic adds classifiers that scan returned screenshots for likely injections and steer the model to check with the user before acting. That's a layer of defense, not a guarantee. Isolation and least privilege remain the main controls.

## Where computer use fits

| Good fit | Poor fit |
|---|---|
| Legacy or internal apps with no API | Anything with a decent API |
| QA and end-to-end testing of UIs | High-volume, latency-sensitive automation |
| One-off data entry across systems | Tasks needing real credentials or payments without a human present |
| Research and form-filling in sandboxed browsers | Environments where a mis-click is costly and irreversible |

## In short

Computer-use agents run a loop of screenshot, action and screenshot, with your code executing clicks and keystrokes in an isolated environment and mapping coordinates between screenshot and display pixels. The hard part is grounding instructions in exact UI elements: OSWorld measured best models at 12% against humans at 72% when it launched, and progress since has come from better perception and step verification. Make agents verify each step, use APIs where possible, and run them in minimal-privilege VMs with allowlisted network access and human confirmation for consequential actions, because everything on screen is potential prompt injection.
