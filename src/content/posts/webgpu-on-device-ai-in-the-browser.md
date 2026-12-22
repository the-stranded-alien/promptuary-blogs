---
title: "On-device AI in the browser with WebGPU: what runs, how to ship it, and when not to"
dek: "Since late 2025, WebGPU ships in Chrome, Edge, Firefox and Safari, so web pages can run real models on the user's GPU: embeddings, speech recognition, image classification, even small language models. This guide covers the API, the libraries that hide it, and the engineering for model size, fallbacks and privacy."
date: 2026-01-21
topic: engineering
tags: [webgpu, on-device-ai, browser, javascript, privacy]
takeaways:
  - "WebGPU gives web pages general-purpose GPU compute (compute pipelines, not just graphics), in a secure context and in workers; it now ships in all major browser engines, with platform caveats."
  - "Most apps should use a library such as Transformers.js or ONNX Runtime Web: setting device: 'webgpu' moves a pipeline onto the GPU."
  - "Pick small, quantized models, cache them, run them in a worker, feature-detect with a WASM or server fallback, and remember that the gain is privacy and latency, not free compute."
sources:
  - title: "WebGPU is now supported in major browsers"
    publisher: web.dev
    url: https://web.dev/blog/webgpu-supported-major-browsers
  - title: "WebGPU API"
    publisher: MDN Web Docs
    url: https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API
  - title: "Running models on WebGPU"
    publisher: Transformers.js documentation
    url: https://huggingface.co/docs/transformers.js/guides/webgpu
---

For a decade, "AI in a web app" meant a request to a server. That's changing because the browser now has a proper GPU compute API. In November 2025, web.dev announced that **WebGPU** is supported across the major engines: Chrome and Edge since 113 (Windows, macOS and ChromeOS, plus Android from 121 on supported devices), Firefox 141 on Windows (and 145 on Apple-silicon macOS Tahoe), and Safari 26 on macOS, iOS, iPadOS and visionOS.

The result is that a web page can run embeddings, speech recognition, image models and small language models **on the user's own device**: no server round trip, no inference bill, and no user data leaving the machine.

## What WebGPU adds over WebGL

MDN describes WebGPU as WebGL's successor, with better compatibility with modern GPUs and "support for general-purpose GPU computations". The key piece for ML is the **compute pipeline**: a compute shader takes data from buffers, processes it in parallel across workgroups and writes results back. WebGL had to disguise matrix maths as drawing pixels. WebGPU just computes.

```js
if (!navigator.gpu) throw new Error("WebGPU not supported");
const adapter = await navigator.gpu.requestAdapter();
if (!adapter) throw new Error("No suitable GPU adapter");
const device = await adapter.requestDevice();     // request features and limits here
```

Two constraints from the spec: the API is only available in **secure contexts** (HTTPS), and it works in **workers** through `WorkerNavigator.gpu`. Use workers: a model running on the main thread will freeze your UI.

## You probably want a library, not raw shaders

Writing matrix-multiply kernels in WGSL is a specialist job. For most apps, libraries built on ONNX Runtime Web do it for you. In Transformers.js, moving a pipeline to the GPU is one option:

```js
import { pipeline } from "@huggingface/transformers";

const extractor = await pipeline(
  "feature-extraction",
  "mixedbread-ai/mxbai-embed-xsmall-v1",
  { device: "webgpu" },
);
const embeddings = await extractor(["Hello world!"], { pooling: "mean", normalize: true });
```

The Transformers.js docs show the same pattern for Whisper speech recognition and image classification. web.dev names ONNX Runtime and Transformers.js as libraries already using WebGPU for local inference.

## Good fits

- **Embeddings and semantic search over the user's own data:** notes, documents, email drafts, all indexed locally.
- **Speech-to-text** for dictation and captions, where streaming audio to a server is slow or sensitive.
- **Vision:** classification, background removal and OCR on images the user hasn't uploaded anywhere.
- **Small language models** for rewrite, summarize, classify or extract on short inputs, where a few-hundred-million to few-billion-parameter quantized model is good enough.

Poor fits: tasks that need frontier-model quality, very long contexts, or consistent results across every device.

## Engineering it properly

**Model size is the user experience.** A 100 MB download is fine for a tool someone uses daily and terrible for a landing page. Use the smallest model that meets your quality bar, quantized (8-bit or 4-bit variants are common in ONNX model repos). Download it only when the user opts in to the feature, and show progress.

**Cache aggressively.** Store model files in the Cache API or Origin Private File System, so the second visit loads from disk. Version the URLs so updates are deliberate.

**Run inference in a worker.** Keep the main thread for UI. Post inputs to the worker and stream results back.

**Feature-detect and fall back.** Support isn't universal. The Transformers.js docs estimated around 85% global WebGPU support in March 2026, and adapters vary in features and memory limits. Have a ladder:

```text
WebGPU available and adapter OK  ->  run on GPU
else                             ->  WASM (CPU) backend, slower but works
else / model too large           ->  server endpoint (with the user's consent)
```

**Budget memory and heat.** Integrated GPUs share memory with the system, and phones throttle when hot. Batch small inputs, release GPU buffers you no longer need, and don't run models continuously in the background.

**Test on real devices.** A model that flies on a desktop GPU may crawl on a three-year-old laptop or fail on a phone. Measure load time, first-inference latency (shader compilation makes it slower than steady state) and steady-state throughput across a device matrix.

## The privacy promise, kept honestly

On-device inference is a strong privacy story only if the whole feature keeps it:

- Don't send inputs or outputs to analytics "for quality".
- Be clear in the UI about what runs locally and what, if anything, falls back to a server.
- Treat model outputs like any other untrusted input before acting on them.

## In short

WebGPU brings general-purpose GPU compute to every major browser engine, which makes local inference in a web page practical. Use a library like Transformers.js (`device: "webgpu"`) rather than writing kernels, choose small quantized models, cache them, run them in a worker, and fall back to WASM or a server when the device can't cope. Done that way, you get low latency and real privacy for the right kinds of tasks.
