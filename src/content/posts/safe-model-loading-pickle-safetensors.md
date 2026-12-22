---
title: "Loading AI models safely: why pickle files execute code and what safetensors fixes"
dek: "Downloading a model checkpoint can be the same as running a stranger's script. Pickle-based formats, still common for PyTorch weights, can execute arbitrary code when loaded. This post explains how the exploit works, what weights_only and Hub scanning do and don't catch, and how to make model loading a safe step in your pipeline."
date: 2026-02-11
topic: security
tags: [supply-chain, machine-learning, python, pytorch, security]
takeaways:
  - "Unpickling can import any module and call any function (GLOBAL and REDUCE opcodes), so a .bin, .pt or .pkl file from an untrusted source is code, not data."
  - "safetensors stores tensors as a JSON header plus raw bytes, so there is nothing to execute; prefer it everywhere and convert legacy checkpoints in an isolated environment."
  - "torch.load's weights_only mode and Hub pickle scanning reduce risk but aren't guarantees; pin model revisions, verify origin and treat model loading as part of your supply chain."
sources:
  - title: "Pickle Scanning"
    publisher: Hugging Face Hub documentation
    url: https://huggingface.co/docs/hub/security-pickle
  - title: "safetensors"
    publisher: Hugging Face on GitHub
    url: https://github.com/huggingface/safetensors
  - title: "torch.load"
    publisher: PyTorch documentation
    url: https://docs.pytorch.org/docs/stable/generated/torch.load.html
further:
  - title: "pickle — Python object serialization (security warning)"
    publisher: Python documentation
    url: https://docs.python.org/3/library/pickle.html
---

Teams that review every new npm package often pull model weights from a hub with one line of Python and no review at all. That's a mistake when the weights are a **pickle** file: the Python docs say plainly that pickle "is not secure" and that malicious pickle data can "execute arbitrary code during unpickling". PyTorch's `torch.load` uses an unpickler, and its docs warn: "Never load data from an untrusted source."

Models are now one of the most-downloaded kinds of artifact in software, so this belongs in your supply-chain thinking next to package installs.

## How a pickle runs code

A pickle isn't a data format in the JSON sense. It's a small **program**: a sequence of opcodes that a stack machine executes to rebuild Python objects. Hugging Face's security docs explain which opcodes matter:

- `GLOBAL` / `STACK_GLOBAL` tell the unpickler to **import** something by module and name.
- `REDUCE` tells it to **call** that thing with arguments from the stack.

That's how legitimate pickles rebuild objects, and it's also an exploit primitive. Import `builtins.exec` (or `os.system`), push a string, `REDUCE`, and loading the file runs the attacker's code. The Hub docs show a file built with Trail of Bits' `fickling` tool that prints "you've been pwned !" and *then* returns the expected data, so nothing looks wrong to the victim.

Disassembled, the malicious prefix is plain to see:

```text
c__builtin__
exec
(Vprint("you've been pwned !")
tR
```

Swap the `print` for a reverse shell or a credential stealer, put it in `pytorch_model.bin`, and anyone who loads the model runs it, often on a GPU box with cloud credentials and access to training data.

## safetensors: a format with nothing to execute

**safetensors** was designed to remove the problem rather than detect it. Its README describes the layout:

```text
[8 bytes: N, little-endian u64]  [N bytes: JSON header]  [raw tensor bytes ...]
header: { "layer.0.weight": {"dtype": "F16", "shape": [4096, 4096], "data_offsets": [0, 33554432]},
          ..., "__metadata__": {"format": "pt"} }
```

There's no opcode stream, no imports and no callable objects. Just names, dtypes, shapes, byte offsets and the bytes. The README also covers denial-of-service: the header size is capped at 100 MB, and offsets can't overlap, so a crafted file can't make the loader allocate more than its size.

You also get speed and **lazy loading**: read only the tensors you need, which is useful when sharding a model across GPUs. The README cites loading BLOOM on 8 GPUs dropping from 10 minutes with regular PyTorch weights to 45 seconds.

```python
from safetensors.torch import load_file, save_file
save_file(state_dict, "model.safetensors")
state_dict = load_file("model.safetensors", device="cuda:0")
```

## Mitigations when you must handle pickles

**`torch.load(..., weights_only=True)`.** Current PyTorch defaults to it. The unpickler is restricted to "only tensors, primitive types, dictionaries and any types added via `torch.serialization.add_safe_globals()`". That blocks the simple `exec` payload. Two cautions: anything you add to the allowlist widens the attack surface, and a restricted unpickler is still a parser of attacker-controlled input. Never pass `weights_only=False` to get an untrusted file to load.

**Hub scanning.** Hugging Face scans uploads with ClamAV and a pickle-import scan, which lists the imports in each pickle without running it and flags suspicious ones. The docs call it "not 100% foolproof": the allowlists are best-effort, and it's your responsibility to check. Treat a clean scan as a signal, not a verdict.

**Converting legacy checkpoints.** If you need a model that only ships as a pickle, convert it to safetensors **once, in an isolated environment**: a throwaway container with no credentials, no network and nothing mounted that matters. Then publish and use the converted file. Don't convert on your laptop or a training node.

## Model loading as part of your supply chain

- **Prefer safetensors (or GGUF and ONNX for their runtimes) everywhere.** In `transformers`, loading favours `.safetensors` files when present. Make it a hard rule in your own code: refuse `.bin`, `.pt` and `.pkl` from external sources.
- **Pin revisions.** `from_pretrained(repo, revision="<commit-sha>")`, not a moving branch. A repo can change after you reviewed it.
- **Check origin.** Use organizations you trust. The Hub docs point out that signed commits prove *who* pushed a file, not that it's safe.
- **Mirror what you depend on.** Keep approved models in your own registry or bucket, scanned and pinned, and let training and inference load only from there.
- **Isolate model execution anyway.** Weights are one risk. Some repos ship custom modelling code (`trust_remote_code=True`), which is code by definition. Review it or don't enable it.
- **Remember other pickles.** Tokenizer files, preprocessing pipelines (`joblib`), datasets and experiment artifacts are often pickled too. The same rules apply.

## In short

A pickle file is a program, and loading it runs that program, so a model checkpoint from an untrusted source is untrusted code. Use safetensors, which stores only metadata and bytes. Where pickles are unavoidable, load with `weights_only=True`, treat hub scans as hints, convert once in isolation, pin revisions and mirror approved models.
