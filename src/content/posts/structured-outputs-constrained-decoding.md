---
title: "How structured outputs guarantee valid JSON: constrained decoding, token masks and their limits"
dek: "When an API promises output that always matches your JSON Schema, it isn't asking nicely. It compiles the schema into a grammar and masks every token that would break it. Here is how that works, a 60-line demo, why the first request is slow, and what the guarantee doesn't cover."
date: 2026-02-09
topic: ai-models
tags: [llm, structured-outputs, json-schema, inference, api-design]
takeaways:
  - "Constrained decoding turns a schema into a grammar and, at every step, masks out tokens that can't lead to a valid document, so the output parses by construction."
  - "The guarantee is about shape, not truth: a valid object can still hold wrong values, and refusals or max_tokens can cut output short."
  - "Keep schemas simple and closed (required fields, additionalProperties false), check the stop reason before parsing, and validate values in your own code."
sources:
  - title: "Efficient Guided Generation for Large Language Models"
    publisher: arXiv (Willard and Louf)
    url: https://arxiv.org/abs/2307.09702
  - title: "XGrammar: Flexible and Efficient Structured Generation Engine for Large Language Models"
    publisher: arXiv
    url: https://arxiv.org/abs/2411.15100
  - title: "Introducing Structured Outputs in the API"
    publisher: OpenAI
    url: https://openai.com/index/introducing-structured-outputs-in-the-api/
  - title: "Structured outputs"
    publisher: Claude API docs
    url: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
---

For years, getting JSON out of a language model meant a prompt that said "respond only with JSON", a `try: json.loads(...)` and a retry loop. Then the major APIs started offering **structured outputs**: pass a JSON Schema, get a response that matches it. OpenAI's launch post reported its schema evals going from under 40% with an older model and prompting alone to 100% with the feature on.

That jump didn't come from the model trying harder. It comes from changing *which tokens the model is allowed to pick*. This post shows how.

## The idea: mask what can't be valid

A language model generates one token at a time. At each step it produces a score (logit) for every token in its vocabulary, and the sampler picks one. **Constrained decoding** adds one step in between: before sampling, set the score of every token that would make the output invalid to minus infinity. The model can then only choose among tokens that keep the output on a valid path.

What counts as "valid" comes from a formal language. Willard and Louf's paper behind the Outlines library frames generation as moving through the states of a **finite-state machine** built from a regular expression. Each state knows which vocabulary tokens are allowed next, and that index is precomputed so masking adds little overhead. A JSON Schema is compiled into such a grammar. OpenAI describes converting the schema into a **context-free grammar** (needed for nesting and recursion), and the Claude docs describe the first request with a new schema as slower because of grammar compilation.

## A demo you can run

A real implementation works over a 100,000+ token vocabulary with a compiled automaton. The mechanism fits in a few lines if we use a regex with partial matching (Python's `regex` package) as the grammar and a toy vocabulary:

```python
import json, random, regex

# What {"status": enum ok|error, "count": integer >= 0}, both required, compiles to
PATTERN = r'\{"status": "(ok|error)", "count": (0|[1-9][0-9]{0,5})\}'

VOCAB = ['{', '}', '{"', '"', '":', ': ', ', ', 'status', 'count', 'ok', 'error', 'err', 'or',
         '0', '1', '2', '42', '7', 'null', 'true', ' ', '"status', '": "', '",', '"count": ',
         'Sure', ' here', ' is', ' JSON', '```', '\n', '<eos>']

def allowed(prefix, token):
    if token == '<eos>':
        return regex.fullmatch(PATTERN, prefix) is not None                  # stop only when complete
    return regex.fullmatch(PATTERN, prefix + token, partial=True) is not None  # still a viable prefix

def sample(rng, constrained, max_tokens=40):
    out = ''
    for _ in range(max_tokens):
        candidates = [t for t in VOCAB if allowed(out, t)] if constrained else VOCAB
        tok = rng.choice(candidates)          # uniform "model": the worst case
        if tok == '<eos>':
            break
        out += tok
    return out
```

The "model" here picks uniformly at random, about as unhelpful as a model can be. Over 1,000 samples each:

```text
constrained=False: 0.0% valid    e.g. ' okSure"":, ","0{":  is here":2: ...'
constrained=True:  100.0% valid  e.g. '{"status": "ok", "count": 207722}'
```

Tracing one constrained generation, the number of tokens that survive the mask at each step was `[2, 2, 1, 3, 3, 2, 1, 2, 5, 6, 6, 6, 5, 1, 1]`. At structural positions only one or two tokens fit. Inside the number, several do.

Two details from the demo matter in real systems:

- **Tokens don't line up with the grammar.** `error` can be produced as `error` or as `err` + `or`, and `{"` is a single token that spans two grammar symbols. The mask has to check what a whole multi-character token does to the automaton, which is why engines precompute per-state token tables. XGrammar, for example, separates tokens that can be checked ahead of time from those that depend on the parser stack, and reports up to 100× speedups over earlier engines.
- **Valid isn't the same as right.** Every constrained sample is valid, and every count is a random six-digit number. Constrained decoding removes the shape errors. The values are still the model's job.

## Why the first request is slow

Compiling a schema into a grammar and building its token tables takes real work, especially with a large vocabulary. Providers cache the compiled artefact: OpenAI's launch post describes extra latency on the first request with a new schema and none afterwards, and the Claude docs say the schema is cached for up to 24 hours after its last use. Practical consequences:

- **Keep schemas stable.** Generating a slightly different schema per request (embedding IDs or dates in `description`, or reordering fields) means paying compilation again.
- **Keep them small and closed.** Both providers support a *subset* of JSON Schema, and every option widens the grammar. The common pattern is to list every property in `required` and set `additionalProperties: false`. The Claude docs also note that a map with arbitrary keys gives the model nothing to fill.

## What the guarantee doesn't cover

Read the fine print in each provider's docs. It's consistent across them:

1. **Early stops.** If the model refuses, or hits `max_tokens`, the output can be cut off before the grammar completes. OpenAI returns refusals in a separate `refusal` field. The Claude docs say to parse only when the stop reason is `end_turn`. Check the stop reason before you call `json.loads`.
2. **Values.** An enum keeps a field to known strings, but nothing makes a date correct or a total add up. Validate business rules in code.
3. **Reasoning quality.** Forcing a model straight into a rigid format can make the content worse for tasks that need thinking. The Claude docs note that the schema applies only to the final output, not to thinking. Where a model can't reason privately first, a common workaround is to put a `reasoning` string field *before* the answer fields, since generation follows schema order.
4. **Feature interactions.** OpenAI's launch post recommended turning off parallel function calls with structured outputs. Claude's JSON outputs can't be combined with citations or response prefilling, and changing the schema invalidates the prompt cache.

## Tools are the same mechanism

Function calling is structured output with a different wrapper: the tool's `input_schema` is the grammar. Both OpenAI and Anthropic offer a `strict: true` option on tools that uses the same constrained decoding, so tool arguments always parse and match the schema. For agents, that removes a whole class of "the model sent `count: 'five'`" failures. It doesn't remove the need to check that the arguments are *safe*, which is a separate problem.

## In short

Structured outputs work by compiling your schema into a grammar and masking every token that would leave it, so the result parses by construction. Keep schemas stable, small and closed. Check the stop reason before parsing. Validate the values yourself, because the grammar guarantees the shape, not the truth.
