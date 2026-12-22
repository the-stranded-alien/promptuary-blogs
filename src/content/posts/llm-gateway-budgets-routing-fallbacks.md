---
title: "Building an LLM gateway: per-team budgets, routing and fallbacks"
dek: "Once several teams and dozens of agents call models, you need one place that enforces spend limits, picks the right model and survives provider outages. Here is a design, with TypeScript and Redis."
date: 2026-12-04
topic: cloud
tags: [llm-gateway, cost, platform-engineering, typescript, redis]
takeaways:
  - "Reserve budget before a call with an atomic check-and-increment, then reconcile with the real usage afterwards."
  - "Route by task difficulty: a cheap model first, a checker, and escalation only on failure (a cascade)."
  - "Retry with backoff on 429 and 5xx, fall back across providers, and log every decision with the caller's identity."
sources:
  - title: "2026 AWS re:Invent News Briefing: AI innovations, AWS news and launches"
    publisher: About Amazon
    url: https://www.aboutamazon.com/news/aws/aws-re-invent-2026-ai-news-updates
  - title: "FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance"
    publisher: arXiv
    url: https://arxiv.org/abs/2305.05176
  - title: "RouteLLM: Learning to Route LLMs with Preference Data"
    publisher: arXiv
    url: https://arxiv.org/abs/2406.18665
  - title: "Scripting with Lua"
    publisher: Redis Docs
    url: https://redis.io/docs/latest/develop/programmability/eval-intro/
  - title: "Prompt caching"
    publisher: Claude Docs
    url: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
further:
  - title: "re:Invent 2026 recap: control AI costs and govern agent fleets with Amazon Bedrock, AgentCore and Strands"
    publisher: AWS Machine Learning Blog
    url: https://aws.amazon.com/blogs/machine-learning/reinvent-2026-recap-control-ai-costs-and-govern-agent-fleets-with-amazon-bedrock-agentcore-and-strands/
  - title: "Exponential Backoff And Jitter"
    publisher: AWS Architecture Blog
    url: https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/
---

At re:Invent this week AWS previewed **Bedrock Gateway**: dollar spending limits per user, group or IAM role that block requests once reached, changes logged to CloudTrail, the remaining budget returned with each response, and "smart routing" that sends hard tasks to large models and easy ones to cheaper models. That is a good summary of what every organisation running agents at scale ends up building, whether it buys it or writes it.

This post walks through the design of such a gateway: what it needs to do, the tricky parts, and code you can adapt.

## What a gateway is for

An LLM gateway is a thin service between your applications and model providers. Every model call goes through it, so it is the one place to:

1. **Authenticate** the caller (a user, a team, an agent) and attach identity to every call.
2. **Enforce budgets** in money, not just requests per second.
3. **Route** each request to a model and provider.
4. **Handle failure**: retries, fallbacks, timeouts.
5. **Observe**: log usage, cost, latency and decisions.

Keep it boring. It is on the hot path of every call, so it should add milliseconds, not seconds.

## Budgets: reserve, then reconcile

The hard part of spend limits is that you do not know the cost of a call until it finishes: output length is unknown up front. If you only count after the fact, a burst of parallel agent calls can blow far past the limit before the first one returns.

The fix is a two-phase pattern:

1. **Reserve** an estimate before the call (input tokens are known; use the request's `max_tokens` for output).
2. **Reconcile** after the call with the real usage, releasing the unused part of the reservation.

Reservation must be atomic across gateway replicas. A small Redis Lua script does the check and the increment in one step:

```lua
-- KEYS[1] = spend key for the budget period, ARGV[1] = estimate (micro-dollars), ARGV[2] = limit
local spent = tonumber(redis.call('GET', KEYS[1]) or '0')
if spent + tonumber(ARGV[1]) > tonumber(ARGV[2]) then
  return -1
end
return redis.call('INCRBY', KEYS[1], ARGV[1])
```

Store money as integers (micro-dollars) to avoid floating-point drift. In TypeScript:

```ts
import { createClient } from 'redis';

const redis = createClient({ url: process.env.REDIS_URL });
await redis.connect();

const RESERVE = `local s=tonumber(redis.call('GET',KEYS[1]) or '0')
if s+tonumber(ARGV[1])>tonumber(ARGV[2]) then return -1 end
return redis.call('INCRBY',KEYS[1],ARGV[1])`;

const micro = (usd: number) => Math.ceil(usd * 1_000_000);

export async function reserve(principal: string, period: string, estimateUsd: number, limitUsd: number) {
  const key = `spend:${principal}:${period}`;               // e.g. spend:team-search:2026-12
  const res = await redis.eval(RESERVE, { keys: [key], arguments: [String(micro(estimateUsd)), String(micro(limitUsd))] });
  if (res === -1) throw new BudgetExceeded(principal);
  return key;
}

export async function reconcile(key: string, estimateUsd: number, actualUsd: number) {
  // Release the over-estimate (or charge the shortfall).
  await redis.incrBy(key, micro(actualUsd) - micro(estimateUsd));
}

export class BudgetExceeded extends Error {
  constructor(public principal: string) { super(`Budget exceeded for ${principal}`); }
}
```

Apply budgets at several levels (key, user, team, organisation) and reserve against all of them. Return the remaining budget in a response header so agents and dashboards can see it coming.

### Price the call correctly

The estimate needs the model's price table, including caching. Cache writes and reads bill at different multipliers of the input price (on Anthropic's current models, 1.25 times for a five-minute write and 0.05 times for a read), so reconcile from the usage fields the provider returns rather than from your estimate. Keep the price table in configuration, versioned, because prices change several times a year.

## Routing: cascades beat guessing

The simplest router maps a task type to a model. Better: a **cascade**.

```ts
type Step = { model: string; maxTokens: number };
const CASCADE: Step[] = [
  { model: 'small-fast', maxTokens: 2_000 },
  { model: 'mid-tier',   maxTokens: 4_000 },
  { model: 'frontier',   maxTokens: 8_000 },
];

export async function cascade(req: Request, accept: (r: ModelResponse) => Promise<boolean>) {
  for (const step of CASCADE) {
    const res = await callWithBudget(req, step);
    if (await accept(res)) return { ...res, routedTo: step.model };
  }
  throw new Error('No model produced an acceptable answer');
}
```

`accept` is the key design decision: a JSON schema check, unit tests, a regex, or a cheap grader. FrugalGPT reported matching the best single model at up to 98 percent lower cost on its benchmarks with this kind of cascade. RouteLLM takes the other approach, predicting up front which model a query needs, using a router trained on preference data; its authors report cost reductions of over two times in some cases without losing quality. Start with the cascade; it needs no training data.

## Failure handling

Providers rate-limit and have outages. The gateway should:

- **Retry** 429 and 5xx responses with exponential backoff and jitter, honouring any `retry-after` header.
- **Fall back** to an equivalent model on another provider or region when retries are exhausted. Most frontier models are now available through several clouds, which makes this practical.
- **Time out** generously for long generations but cap total wall-clock time per request.
- **Never retry** 400-class errors other than 429; they will fail again.
- **Release the budget reservation** on any failure.

## Observability

Log one structured record per call: caller identity, model requested and model used, routing reason, input/output/cached tokens, cost, latency, retries and outcome. That single table answers most questions you will get: who spent what, which agent loops, which models fail, and whether routing is saving money.

## Build or buy?

Managed gateways from cloud providers and open-source proxies cover much of this. Building your own is reasonable when you need custom routing logic, multi-cloud fallbacks or tight integration with internal identity. Either way, the same principles apply: **identity on every call, money-based budgets reserved atomically, cascaded routing with a real acceptance check, and a log of every decision.**
