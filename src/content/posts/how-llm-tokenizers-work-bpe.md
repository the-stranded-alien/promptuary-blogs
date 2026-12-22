---
title: "How LLM tokenizers work: byte-level BPE from scratch, and why token counts surprise you"
dek: "Models don't read characters or words. They read tokens, produced by byte pair encoding. This post builds BPE in 30 lines of Python, then measures real tokenizers: the same sentence costs 17 tokens in English and 84 in Hindi, and a newer vocabulary cuts the Hindi count to 29."
date: 2025-07-14
topic: ai-models
tags: [tokenization, llm, bpe, multilingual, cost]
takeaways:
  - "Byte-level BPE starts from the 256 byte values and repeatedly merges the most frequent adjacent pair, so it can encode any string and common sequences become single tokens."
  - "Real tokenizers pre-split text with a regex so merges don't cross word or character-category boundaries; that's why ' world' (with its space) is one token."
  - "Token counts vary by language, case, digits and formatting: measure with the model's real tokenizer before estimating cost or context use, and prefer compact formats for structured data."
sources:
  - title: "Neural Machine Translation of Rare Words with Subword Units"
    publisher: ACL 2016 (Sennrich, Haddow, Birch)
    url: https://arxiv.org/abs/1508.07909
  - title: "Language Models are Unsupervised Multitask Learners (GPT-2), section 2.2"
    publisher: OpenAI
    url: https://cdn.openai.com/better-language-models/language_models_are_unsupervised_multitask_learners.pdf
  - title: "tiktoken"
    publisher: OpenAI on GitHub
    url: https://github.com/openai/tiktoken
further:
  - title: "Token counting"
    publisher: Claude API docs
    url: https://platform.claude.com/docs/en/build-with-claude/token-counting
---

Every limit you deal with in an LLM API, from context windows to rate limits to price, is counted in **tokens**. Most explanations stop at "a token is about four characters". The real mechanics explain the odd cases: why `HELLO` costs more than `hello`, why dates split strangely, and why the same sentence in Hindi once cost five times as much as in English.

## The problem tokenizers solve

A model needs a fixed vocabulary. Words don't work: there are endless rare words, names and typos. Characters work, but sequences get very long, and attention cost grows with length. **Subword** tokenization is the middle ground. Sennrich, Haddow and Birch (ACL 2016) adapted a compression algorithm, byte pair encoding, so that frequent words become single units and rare ones break into pieces.

GPT-2 then made it **byte-level**. Its paper notes that BPE over Unicode code points would need a base vocabulary of over 130,000 symbols before any merges. BPE over UTF-8 *bytes* needs only 256 and can still represent any string. That's what the tiktoken README means by "reversible and lossless" and "works on arbitrary text".

## BPE in 30 lines

Training is a loop: count adjacent pairs, merge the most frequent into a new token, repeat.

```python
from collections import Counter

def train(text, merges):
    seq = list(text.encode("utf-8"))              # bytes: any string is representable
    vocab = {i: bytes([i]) for i in range(256)}
    rules = []
    for step in range(merges):
        (a, b), n = Counter(zip(seq, seq[1:])).most_common(1)[0]
        new = 256 + step
        vocab[new] = vocab[a] + vocab[b]
        rules.append((a, b, new))
        out, i = [], 0
        while i < len(seq):                       # replace every (a, b) with new
            if i + 1 < len(seq) and (seq[i], seq[i + 1]) == (a, b):
                out.append(new); i += 2
            else:
                out.append(seq[i]); i += 1
        seq = out
    return rules, vocab
```

Encoding applies the learned merges in the same order. On a small corpus about cats and dogs (1,620 bytes):

```text
merge  1: b'e'  + b' '     -> b'e '     (seen 140x)  length now 1480
merge  2: b't'  + b'h'     -> b'th'     (seen 120x)  length now 1360
merge  3: b'th' + b'e '    -> b'the '   (seen 120x)  length now 1240
merge  5: b'a'  + b't'     -> b'at'     (seen 100x)  length now 1021
merge  7: b'o'  + b'g'     -> b'og'     (seen  60x)  length now  881
```

After training, `"the cat"` encodes as `['the ', 'c', 'at']`, and an unseen word like `"thermometer"` falls back to small pieces: `['th', 'e', 'r', 'm', 'o', ...]`. Nothing is ever "unknown"; rare text just costs more tokens.

## Why real tokenizers pre-split

Left alone, my toy trainer soon started merging across words. Its 30th merge was a 60-byte fragment spanning two sentences, because the corpus repeated. The GPT-2 paper describes the real-world version: BPE was spending vocabulary on variants like `dog.`, `dog!` and `dog?`. Their fix was to prevent merges across character categories (letters, digits, punctuation), with an exception for spaces.

Modern tokenizers do this with a **pre-tokenization regex** that splits text into chunks before BPE runs inside each one. That's why the space usually belongs to the *following* word:

```text
cl100k_base  'Hello world'                    ['Hello', ' world']
cl100k_base  'def fibonacci(n):\n    return n' ['def', ' fibonacci', '(n', '):\n', '   ', ' return', ' n']
```

## Measuring real tokenizers

Using tiktoken with two OpenAI vocabularies, `cl100k_base` (100,277 tokens) and the newer `o200k_base` (200,019):

| Input | cl100k | o200k | Pieces (o200k) |
|---|---|---|---|
| `hello world` | 2 | 2 | `hello`, ` world` |
| `HELLO WORLD` | 3 | 3 | `HEL`, `LO`, ` WORLD` |
| `unbelievably` | 3 | 3 | `un`, `bel`, `ievably` |
| `2026-12-22` | 6 | 6 | `202`, `6`, `-`, `12`, `-`, `22` |
| `1234567890` | 4 | 4 | `123`, `456`, `789`, `0` |

Three patterns stand out. **Case matters**: lowercase words are common in training text, so all-caps splits into more pieces. **Numbers are chunked** into groups of up to three digits, which is one reason models can stumble on digit-level arithmetic. **Whitespace is cheap**: runs of spaces or tabs are often a single token.

### Languages

The same sentence (a fox jumping over a dog to see the river) in three languages:

| Language | Characters | UTF-8 bytes | cl100k tokens | o200k tokens |
|---|---|---|---|---|
| English | 79 | 79 | 17 | 17 |
| Hindi | 81 | 211 | **84** | **29** |
| Japanese | 31 | 93 | 41 | 28 |

With the older vocabulary, the Hindi sentence cost about 5× the English one. Devanagari takes 3 bytes per character in UTF-8, and few Hindi byte sequences had earned merges, so it often fell back to single bytes. Some cl100k tokens decode to `�` on their own because they're *partial* characters. The larger o200k vocabulary has merges for whole Hindi words (` दुनिया`, "world", is one token), bringing the gap down to 1.7×. The vocabulary, not the model's intelligence, decides much of the cost for non-English users.

### Formats

The same JSON object costs 16 tokens compact (`separators=(",", ":")`) and 30 pretty-printed with `indent=2`. For structured data in prompts, spaces, newlines and repeated keys all count.

## Practical rules

- **Count with the real tokenizer.** Different model families use different vocabularies, and the four-characters rule is only an English average. For Claude models, use the provider's token-counting endpoint, not tiktoken.
- **Budget for non-English text separately.** Measure your real languages, since the gap can be several times.
- **Keep structured inputs compact.** Minified JSON, short keys, or a table format if the model handles it well.
- **Watch fragile boundaries.** Odd spacing, unusual case and long digit strings split unpredictably. That matters for stop sequences, regex-checked outputs and anything doing character-level work.
- **Don't compare token counts across vocabularies.** "Context window 200K" means different amounts of text for different tokenizers.

## In short

Byte-level BPE starts from 256 bytes and learns merges for frequent sequences. A pre-tokenization regex keeps merges within words and character classes. The result is lossless and handles any input, but costs vary with language, case, digits and format. Measure your own text with the right tokenizer before you trust any estimate.
