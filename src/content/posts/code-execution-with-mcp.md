---
title: "Let the agent write code: calling MCP tools from a sandbox instead of the context window"
dek: "Loading every tool definition up front and piping every result through the model wastes most of an agent's context. The alternative, presenting MCP servers as a code API the agent imports, cut one workflow from 150,000 tokens to 2,000. How it works, how to build the sandbox, and when it is not worth it."
date: 2025-11-10
topic: agents
tags: [mcp, agents, code-execution, sandboxing, typescript]
takeaways:
  - "Direct tool calling has two costs: every definition loaded up front, and every intermediate result passing through the model."
  - "Generating a typed API per MCP server lets the agent discover tools on demand and process data in code, so only the final answer reaches the model."
  - "The price is a real sandbox: no network except a tool broker, resource limits, output caps and audit logs."
sources:
  - title: "Code execution with MCP: Building more efficient agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/code-execution-with-mcp
  - title: "Code Mode: the better way to use MCP"
    publisher: The Cloudflare Blog
    url: https://blog.cloudflare.com/code-mode/
  - title: "Executable Code Actions Elicit Better LLM Agents"
    publisher: arXiv (ICML 2024)
    url: https://arxiv.org/abs/2402.01030
  - title: "Authorization (Model Context Protocol specification, 2025-06-18)"
    publisher: Model Context Protocol
    url: https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization
  - title: "Effective context engineering for AI agents"
    publisher: Anthropic Engineering
    url: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
further:
  - title: "Designing agent prompts for the cache"
    publisher: Promptuary Blog
    url: https://blogs.promptuary.in/blog/designing-agent-prompts-for-the-cache
---

The Model Context Protocol made it easy to connect an agent to dozens of servers. That ease created a new problem. Most MCP clients load **every tool definition** into the context window before the agent reads the user's request, and every tool result flows **back through the model** even when the model only needs to pass it on to the next tool.

In September 2025 Cloudflare published "Code Mode", and in November Anthropic published "Code execution with MCP". Both describe the same fix: instead of exposing tools as function calls, expose them as a **code API** and let the model write a short program that uses it. Anthropic's example workflow went from about **150,000 tokens to 2,000**, a 98.7% reduction.

## Where the tokens go

Take a typical task: *"Copy the transcript of yesterday's sales call from Google Drive into the matching Salesforce record."*

With direct tool calls:

1. Definitions for every tool on every connected server are in the prompt, often tens of thousands of tokens before any work starts.
2. The model calls `gdrive.get_document`. The **full transcript** comes back into the context.
3. The model calls `salesforce.update_record` and has to **write the full transcript out again** as the argument.

The transcript crosses the context twice. For a two-hour meeting, Anthropic estimates about 50,000 extra tokens, and a large document can overflow the window entirely.

With code execution, the model writes:

```ts
import * as gdrive from './servers/google-drive';
import * as salesforce from './servers/salesforce';

const doc = await gdrive.getDocument({ documentId: 'abc123' });
await salesforce.updateRecord({
  objectType: 'SalesMeeting',
  recordId: '00Q5f000001abcXYZ',
  data: { Notes: doc.content },
});
console.log(`Copied ${doc.content.length} characters`);
```

The transcript moves from one tool to the other inside the sandbox. The model only sees the final log line.

## Why models are good at this

Cloudflare's argument is simple: models have seen enormous amounts of real TypeScript and Python, and comparatively few synthetic tool-call transcripts. Code also gives the model loops, conditionals, variables and error handling for free. Research points the same way: the CodeAct paper (ICML 2024) found code actions gave up to 20% higher success rates than JSON or text tool calls across 17 models.

## Building it: generate a file per tool

The pattern needs three parts: a **generated API**, a **tool broker**, and a **sandbox**.

### 1. Generate the API from `tools/list`

Each MCP server already describes its tools with a name, a description and a JSON Schema for the input. Turn that into one file per tool:

```ts
// scripts/generate-tool-api.ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { writeFile, mkdir } from 'node:fs/promises';

const camel = (s: string) => s.replace(/[_-](\w)/g, (_, c) => c.toUpperCase());

export async function generate(serverName: string, client: Client) {
  const { tools } = await client.listTools();
  const dir = `./servers/${serverName}`;
  await mkdir(dir, { recursive: true });
  for (const tool of tools) {
    const fn = camel(tool.name);
    await writeFile(`${dir}/${fn}.ts`, `/**
 * ${tool.description ?? tool.name}
 * Input schema: ${JSON.stringify(tool.inputSchema)}
 */
import { callTool } from '../../broker.js';
export const ${fn} = (input: Record<string, unknown>) =>
  callTool('${serverName}', '${tool.name}', input);
`);
  }
  await writeFile(`${dir}/index.ts`,
    tools.map((t) => `export * from './${camel(t.name)}.js';`).join('\n') + '\n');
}
```

In production you would turn the JSON Schema into real TypeScript types (a schema-to-types library does this), because types make the generated code both easier for the model to use and checkable before it runs.

### 2. Progressive disclosure

The model no longer gets every definition up front. It gets a short instruction ("tools live under `./servers/<name>/`; list a directory to see them, read a file to see its schema") and loads only what it needs. Anthropic also suggests a `search_tools` tool with a detail-level parameter (name only, name plus description, or the full schema), which is useful once you have hundreds of tools.

### 3. The broker owns the credentials

The sandbox never talks to MCP servers or the internet directly. Its only way out is `callTool`, which sends a message to a broker in the host process. The broker holds the MCP connections and their OAuth tokens, checks each call against an allow-list, and logs it.

```ts
// broker.ts (host side): the only bridge out of the sandbox
export async function handleToolCall(server: string, tool: string, input: unknown, ctx: RunContext) {
  if (!ctx.policy.allows(server, tool)) throw new Error(`${server}.${tool} is not allowed in this run`);
  ctx.audit.log({ server, tool, at: Date.now() });
  const client = ctx.mcp.get(server);              // authenticated per MCP authorization rules
  const result = await client.callTool({ name: tool, arguments: input as Record<string, unknown> });
  return ctx.redact(result);                       // optional: tokenize PII before code sees it
}
```

This is the same design Cloudflare uses with bindings: because API keys stay with the supervisor, generated code cannot leak them. It also keeps you aligned with the MCP authorization rules, where tokens are bound to a single server and never passed through.

## Results that never reach the model

Once the data is in code, the model only needs to see what is relevant:

```ts
const rows = await sheets.getRows({ sheetId: 'orders-2025' }); // 10,000 rows
const late = rows.filter((r) => r.status === 'pending' && daysSince(r.created) > 14);
console.log(`${late.length} late orders. First five:`);
console.log(late.slice(0, 5));
```

Ten thousand rows stay in the sandbox and five reach the context. Two more benefits follow from this:

- **Privacy.** The broker can replace emails and phone numbers with placeholders (`[EMAIL_1]`) before code or model sees them, and restore them when data flows into the next tool. Sensitive values can move between systems without ever entering the model's context.
- **State and skills.** Code can write intermediate results to `./workspace/` and resume later. Functions that work can be saved to `./skills/` with a short `SKILL.md`, and the next run imports them instead of rewriting them.

## The cost: you now run untrusted code

The model's code is untrusted, and prompt injection in a tool result can try to steer it. The sandbox must be real:

- **Isolation**: a V8 isolate (what Cloudflare uses), a gVisor container or a microVM, created fresh per run.
- **No network** except the broker channel. No ambient credentials, no metadata endpoint.
- **Limits**: CPU time, memory, wall-clock timeout, maximum number of tool calls, maximum output size returned to the model.
- **Policy per run**: the allow-list of servers and tools comes from the task, not from the code.
- **Audit**: log the code that ran and every tool call it made, linked to the trace of the model call.

That is real operational work. Anthropic's post states the trade-off directly: the benefits have to be weighed against the cost of running a secure execution environment.

## When to use which

| Situation | Better choice |
|---|---|
| A few tools, small results, simple tasks | Direct tool calls |
| Many servers or hundreds of tools | Code API with progressive disclosure |
| Large intermediate data (documents, tables, logs) | Code API: filter in the sandbox |
| Multi-step loops ("for each of 200 tickets…") | Code API: one program instead of 200 round trips |
| Sensitive data moving between systems | Code API with broker-side tokenization |
| No capacity to run and secure a sandbox | Direct tool calls, with fewer, coarser tools |

Many teams will end up with both: direct calls for the handful of tools used in every turn, and a code environment for everything else. Either way, the lesson from the context-engineering work holds: the context window is the scarcest resource an agent has, and anything that doesn't need to be there should stay out.
