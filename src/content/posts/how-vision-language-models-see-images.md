---
title: "How vision-language models see: patches, visual tokens, and what image size costs you"
dek: "When you send a screenshot to a multimodal model, it becomes a grid of patches, each turned into a vector the language model reads like a word. That explains why images cost what they do, why small text gets lost after resizing, and why counting and precise coordinates are hard. This post walks through the architecture and the practical consequences."
date: 2026-12-16
topic: ai-models
tags: [multimodal, vision, llm, transformers, cost]
takeaways:
  - "Vision Transformers split an image into fixed-size patches, flatten each one and project it with a trainable linear layer into an embedding; LLaVA-style models then project those features into the language model's word-embedding space as 'visual tokens'."
  - "Token cost scales with pixel area: Claude counts one visual token per 28×28 patch, so a 1000×1000 image is 1,296 tokens, and oversized images are downscaled to a per-model cap."
  - "Resize and crop deliberately: downscaling caps cost but can make small text illegible; crop to the region that matters, and verify counts and coordinates rather than trusting them."
sources:
  - title: "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale"
    publisher: arXiv (Dosovitskiy et al., 2020)
    url: https://arxiv.org/abs/2010.11929
  - title: "Visual Instruction Tuning (LLaVA)"
    publisher: arXiv (Liu et al., NeurIPS 2023)
    url: https://arxiv.org/abs/2304.08485
  - title: "Vision"
    publisher: Claude API documentation
    url: https://platform.claude.com/docs/en/build-with-claude/vision
---

You paste a screenshot of an error dialog into a chat, and the model reads the error text, notices the greyed-out button and suggests a fix. It feels like the model is looking at the picture. What actually happens is more mechanical, and knowing it explains most of the practical quirks: what images cost, why resolution matters, and where vision models are still unreliable.

## Step 1: cut the image into patches

The idea comes from the **Vision Transformer (ViT)** paper, *An Image is Worth 16x16 Words* (Dosovitskiy et al., 2020). Instead of a convolutional network, it applies a standard Transformer to **a sequence of image patches**:

1. Split the image into a grid of fixed-size patches, for example 16×16 pixels.
2. **Flatten** each patch's pixels into a vector and map it to the model's width "with a trainable linear projection". The result is a **patch embedding**, the image equivalent of a word embedding.
3. Add position embeddings so the model knows where each patch sits, and run the sequence through Transformer layers, where every patch can attend to every other.

The number of patches is the sequence length, so it grows with image area. A 224×224 image in 16×16 patches is 196 tokens. Double the width and height and you get four times as many.

## Step 2: connect a vision encoder to a language model

A multimodal LLM needs those visual features in a form the language model understands. **LLaVA** (Liu et al., 2023) showed a strikingly simple recipe:

- Use a pre-trained vision encoder (in the paper, **CLIP ViT-L/14**) to turn the image into a grid of features.
- Apply a **trainable projection matrix** that maps each feature into the language model's **word-embedding space**. The paper calls the result "a sequence of visual tokens".
- Feed those visual tokens to the language model alongside the text tokens, and fine-tune on image-plus-instruction data, which the LLaVA authors generated with a text-only GPT-4.

From the language model's point of view, an image is just more tokens in the context: unusual ones, but processed by the same attention layers as your prompt. That's why models can relate the two ("the red button in the screenshot"), and why images consume context window like text does.

Production models differ in details: encoder, patch size, projection design and training. The broad shape (patches → encoder → projection → tokens in context) is common.

## What this means for cost

Because each patch becomes a token, **cost scales with pixel area.** Claude's documentation spells out its accounting: images are processed in **28×28-pixel patches**, each a visual token, so an image costs:

```text
visual tokens = ⌈width / 28⌉ × ⌈height / 28⌉
```

| Image | Visual tokens |
|---|---|
| 200 × 200 | 64 |
| 1000 × 1000 | 1,296 |
| 1092 × 1092 | 1,521 |

Each model also has a **maximum native resolution**, a long-edge limit and a visual-token cap. Larger images are **downscaled** to fit, preserving aspect ratio. On Claude's standard tier the cap is 1,568 px on the long edge and 1,568 visual tokens, so a 1920×1080 screenshot is downscaled to 1456×819 (1,560 tokens). Models on the high-resolution tier accept up to 2,576 px and 4,784 tokens, which can mean roughly three times the tokens for the same large image.

Two practical rules follow:

- **Bigger isn't free.** A 4K screenshot on a high-resolution model costs several times more than the same screenshot downscaled, and often isn't needed.
- **Too small loses detail.** Downscaling a dense page to fit the cap can make small text unreadable. The patches simply don't contain the strokes any more.

## Getting better results

- **Crop to what matters.** If the question is about one panel of a dashboard, send that panel at full resolution instead of the whole screen shrunk down. You get more pixels per character and fewer tokens.
- **Resize deliberately, yourself.** Pre-resizing means you know exactly what the model sees, which matters if you need coordinates back. Claude's docs recommend resizing before upload for coordinate-based workflows.
- **Split long documents.** A tall screenshot of a long page gets shrunk to fit the long-edge limit. Several screenshots of sections keep text legible.
- **Use text when you have it.** If you can extract the text (HTML, PDF text layer, logs), send it as text. It's cheaper and exact.

## Where vision is still weak

The patch view explains the known limitations:

- **Counting.** Claude's docs note counts are approximate, "especially with large numbers of small objects". Small objects may fall across patch boundaries or be smaller than a patch after downscaling.
- **Precise spatial output.** Coordinates and bounding boxes are approximate. Verify them before acting, for example by checking that a click target is where the model says.
- **Tiny text and fine detail**, especially after downscaling.
- **Visual prompt injection.** Text inside an image is read like any other text. A screenshot or photo can carry instructions, so treat image content from untrusted sources the same way you treat untrusted text.

## In short

Vision-language models cut images into patches, embed each one, and project the result into the language model's token space, so an image is a set of visual tokens in the context window. Cost grows with pixel area up to a per-model cap, beyond which images are downscaled. Crop and resize deliberately to keep important detail legible without wasting tokens, prefer real text where you have it, and verify counts, coordinates and anything an untrusted image tells the model to do.
