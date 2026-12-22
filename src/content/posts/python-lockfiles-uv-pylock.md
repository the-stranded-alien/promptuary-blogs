---
title: "Python lockfiles that actually lock: uv.lock, pylock.toml and reproducible installs in CI"
dek: "A requirements.txt with loose pins quietly gives every machine a different set of packages. A lockfile records exact versions and hashes, and with PEP 751 Python finally has a standard format for it. This post shows what goes into uv.lock, the flags that make CI fail on drift, and how to turn back time with exclude-newer."
date: 2026-11-16
topic: engineering
tags: [python, packaging, ci, supply-chain, reproducibility]
takeaways:
  - "A lockfile pins every transitive dependency to an exact version, artifact URL and sha256 hash, so two installs of the same commit produce the same environment."
  - "In CI, install with uv sync --locked (fail if the lock is stale), never a command that silently re-resolves; check drift with uv lock --check."
  - "PEP 751's pylock.toml is the interoperable format; uv can export it, along with a hashed requirements.txt, for tools that don't read uv.lock."
sources:
  - title: "PEP 751 – A file format to record Python dependencies for installation reproducibility"
    publisher: Python Enhancement Proposals
    url: https://peps.python.org/pep-0751/
  - title: "Locking and syncing"
    publisher: uv documentation
    url: https://docs.astral.sh/uv/concepts/projects/sync/
  - title: "Resolution (universal resolution, exclude-newer)"
    publisher: uv documentation
    url: https://docs.astral.sh/uv/concepts/resolution/
---

Here's a familiar Python failure: CI passes on Monday and fails on Tuesday with no code change. A transitive dependency released a new version overnight, and `pip install -r requirements.txt` picked it up because the file said `httpx>=0.27`, not what `httpx` itself depends on.

The fix is a **lockfile**: a machine-generated record of the exact set of packages to install. In March 2025, Python got a standard format for one (PEP 751, `pylock.toml`), and tools like uv have made lockfiles the default workflow. Here's how it works in practice.

## Constraints vs locks

Two different files do two different jobs:

- **`pyproject.toml`** says what you *need*: `httpx>=0.27`. It's for humans, and it should be loose enough to allow upgrades.
- **The lockfile** says what you *got*: every package in the tree, at an exact version, from an exact file, with a hash. It's for machines.

```toml
# pyproject.toml
[project]
name = "app"
requires-python = ">=3.14"
dependencies = ["httpx>=0.27"]
```

Running `uv add 'httpx>=0.27'` resolved that one requirement into 8 locked packages: `httpx` plus `anyio`, `certifi`, `h11`, `httpcore`, `idna`, `typing-extensions` and the project itself. Each entry in `uv.lock` looks like this:

```toml
[[package]]
name = "anyio"
version = "4.16.0"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "idna" },
    { name = "typing-extensions", marker = "python_full_version < '3.15'" },
]
sdist = { url = "https://files.pythonhosted.org/.../anyio-4.16.0.tar.gz", hash = "sha256:59bb0325...", size = 310971 }
wheels = [
    { url = "https://files.pythonhosted.org/.../anyio-4.16.0-py3-none-any.whl", hash = "sha256:c66ae634...", size = 134521 },
]
```

Three things make this a real lock:

1. **Exact versions for the whole tree**, not just your direct dependencies.
2. **Hashes for each artifact**, so a tampered or substituted file fails to install instead of running.
3. **Environment markers** (`python_full_version < '3.15'`). The uv docs describe the lock as a *universal* resolution, "portable across platforms", that applies regardless of OS, architecture and Python version. Markers decide which entries apply where, so one file serves your Mac laptop and your Linux CI.

## Making CI refuse drift

The lockfile only helps if nothing re-resolves behind your back. uv has three modes, which the docs define precisely:

| Command | Lockfile out of date? |
|---|---|
| `uv sync` | Re-locks, then installs (fine on a laptop) |
| `uv sync --locked` | **Fails** with an error |
| `uv sync --frozen` | Installs the lock as-is without checking it against `pyproject.toml` |

To test it, I added `rich` to `pyproject.toml` without re-locking:

```console
$ uv lock --check
The lockfile at `uv.lock` needs to be updated, but `--locked` was provided.
$ echo $?
1
$ uv sync --locked; echo $?
1
```

That's the behaviour you want in CI: a pull request that changes dependencies without committing the updated lock fails, instead of installing something nobody reviewed.

```yaml
# CI
- run: uv lock --check          # lock matches pyproject.toml
- run: uv sync --locked         # install exactly the lock
- run: uv run pytest
```

Use `--frozen` only where you deliberately want to skip the consistency check, such as a Docker layer that copies `uv.lock` before the project source.

## Upgrades become reviewable diffs

With a lock, upgrades are explicit:

```console
$ uv lock --upgrade-package httpx    # one package, within your constraints
$ uv lock --upgrade                  # everything
```

The result is a diff to `uv.lock` in a pull request: which versions moved, from which files, with which hashes. That's what dependency bots open, and what a reviewer can actually read. Compare that with discovering the change from a failing build.

## Time travel with exclude-newer

Sometimes you need the dependency set *as it would have resolved on a date*: to reproduce an old bug, or to wait a few days before adopting brand-new releases (a cheap defence against a malicious version that gets yanked within hours). uv's `exclude-newer` ignores any file uploaded after a timestamp:

```console
$ uv lock --exclude-newer 2024-06-01T00:00:00Z
$ grep -A1 'name = "certifi"' uv.lock
name = "certifi"
version = "2024.2.2"
```

The current lock had `certifi 2026.11.20`. With the cutoff, it resolved to the version that was current in mid-2024. The setting is stored in `uv.lock` (`exclude-newer = "2024-06-01T00:00:00Z"`), so everyone re-locks the same way. The uv docs note it relies on the index reporting upload times (PEP 700), which PyPI does.

## Interoperability: pylock.toml and exports

`uv.lock` is uv's own format. PEP 751 defines the standard one: `pylock.toml` (or `pylock.<name>.toml`), "designed to not require a resolver at install time", with at least one hash for each artifact. uv exports to it, and to a hashed `requirements.txt` for older tooling:

```console
$ uv export --format pylock.toml > pylock.toml
$ uv export --format requirements.txt --no-dev
anyio==4.16.0 \
    --hash=sha256:59bb0325... \
    --hash=sha256:c66ae634...
    # via httpx
```

The hashed requirements file works with `pip install --require-hashes -r requirements.txt`, so a deploy target without uv still gets a verified, exact install.

## Speed is a side effect

With a warm cache, `uv sync` created the environment for this small project in 0.04 s, against 0.52 s from a cold cache. uv installs from a global cache rather than re-downloading. Fast installs matter mostly because they remove the excuse for skipping a clean install in CI.

## A checklist

- Commit the lockfile, for applications and services. For libraries, test against a lock too, but publish loose constraints.
- In CI: `uv lock --check`, then `uv sync --locked`.
- Upgrade on purpose (`--upgrade-package`), and review the lock diff.
- Consider an `exclude-newer` cutoff a few days back, to avoid adopting releases on day one.
- Export `pylock.toml` or a hashed `requirements.txt` where other tools need it.

## In short

Version constraints describe what's acceptable. A lockfile records what was chosen: every package, exact versions, artifact hashes and platform markers. Make CI fail when the two disagree, treat upgrades as reviewed diffs, and use the PEP 751 format where tools need to share it.
