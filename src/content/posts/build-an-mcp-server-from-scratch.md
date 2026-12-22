---
title: "Build an MCP server from scratch: the protocol under the SDK, in 80 lines of Python"
dek: "The Model Context Protocol connects AI apps to tools and data. Before reaching for an SDK, it pays to see the wire format: newline-delimited JSON-RPC over stdio, an initialize handshake, tools/list and tools/call. Here is a working server with no dependencies, tested against the official SDK client."
date: 2024-12-09
topic: agents
tags: [mcp, agents, python, tool-use, json-rpc]
takeaways:
  - "An MCP server over stdio is a subprocess that reads one JSON-RPC message per line on stdin and writes replies on stdout; logs must go to stderr."
  - "Tool failures belong in the result with isError: true so the model can see and react to them; protocol errors are for unknown methods and tools."
  - "The spec says servers must validate inputs and clients should keep a human in the loop: treat every tool argument as untrusted, because a model chose it."
sources:
  - title: "Introducing the Model Context Protocol"
    publisher: Anthropic
    url: https://www.anthropic.com/news/model-context-protocol
  - title: "Transports (protocol revision 2024-11-05)"
    publisher: Model Context Protocol specification
    url: https://modelcontextprotocol.io/specification/2024-11-05/basic/transports
  - title: "Tools (protocol revision 2024-11-05)"
    publisher: Model Context Protocol specification
    url: https://modelcontextprotocol.io/specification/2024-11-05/server/tools
  - title: "Transports (protocol revision 2025-03-26): Streamable HTTP"
    publisher: Model Context Protocol specification
    url: https://modelcontextprotocol.io/specification/2025-03-26/basic/transports
further:
  - title: "MCP Python SDK"
    publisher: GitHub (modelcontextprotocol)
    url: https://github.com/modelcontextprotocol/python-sdk
---

Anthropic open-sourced the **Model Context Protocol** (MCP) on 25 November 2024: a specification and SDKs, local server support in the Claude desktop apps, and a repository of reference servers for systems such as GitHub, Git, Postgres and Slack. The idea is to write an integration once, as a *server*, and let any compatible AI application, the *client*, use it.

SDKs hide the protocol, which is usually what you want. But when a server misbehaves, a client hangs, or you need to decide what's safe to expose, it helps to know exactly what goes over the wire. So this post builds a small MCP server with only the Python standard library, then checks it against the official SDK client.

## The shape of the protocol

MCP messages are **JSON-RPC 2.0**: requests have an `id`, a `method` and `params`; responses echo the `id` with a `result` or an `error`; notifications have no `id` and get no reply.

The 2024-11-05 revision defines two transports. The simplest, and the one desktop apps use for local servers, is **stdio**:

- The client launches the server as a subprocess.
- Messages are newline-delimited and **must not** contain embedded newlines.
- The server **must not** write anything to stdout that isn't a valid MCP message. It **may** log to stderr.

That last rule is the most common cause of a "broken" server: a stray `print()` in a library corrupts the stream.

A session goes like this:

1. Client sends `initialize` with its protocol version and capabilities; the server replies with its own, including `tools` if it offers tools.
2. Client sends the `notifications/initialized` notification.
3. Client calls `tools/list` to discover tools, each with a `name`, a `description` and an `inputSchema` (JSON Schema).
4. When the model decides to use a tool, the client sends `tools/call` with the name and arguments, and the server returns a `content` array plus `isError`.

## The server

A notes server with two tools: search a folder of Markdown files and read one note.

```python
#!/usr/bin/env python3
import json, sys
from pathlib import Path

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else "notes").resolve()
TOOLS = [{
    "name": "search_notes",
    "description": "Search the user's Markdown notes. Returns matching file names and lines.",
    "inputSchema": {"type": "object",
                    "properties": {"query": {"type": "string", "minLength": 2, "maxLength": 100}},
                    "required": ["query"]},
}, {
    "name": "read_note",
    "description": "Read one note by file name, as returned by search_notes.",
    "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]},
}]

def log(*args):                                    # stdout is the protocol; logs go to stderr
    print(*args, file=sys.stderr, flush=True)

def text(s, error=False):
    return {"content": [{"type": "text", "text": s}], "isError": error}

def call_tool(name, args):
    if name == "search_notes":
        q = str(args.get("query", "")).lower()
        if not 2 <= len(q) <= 100:
            return text("query must be 2-100 characters", error=True)
        hits = [f"{p.name}: {line.strip()}" for p in sorted(ROOT.glob("*.md"))
                for line in p.read_text(encoding="utf-8").splitlines() if q in line.lower()]
        return text("\n".join(hits[:20]) or "no matches")
    if name == "read_note":
        path = (ROOT / str(args.get("name", ""))).resolve()
        if path.parent != ROOT or path.suffix != ".md" or not path.is_file():   # no ../ escapes
            return text("unknown note", error=True)
        return text(path.read_text(encoding="utf-8")[:20_000])
    raise KeyError(name)

def handle(msg):
    method, params = msg.get("method"), msg.get("params") or {}
    if method == "initialize":
        return {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}},
                "serverInfo": {"name": "notes", "version": "0.1.0"}}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": TOOLS}
    if method == "tools/call":
        return call_tool(params.get("name"), params.get("arguments") or {})
    raise LookupError(method)

for line in sys.stdin:                             # one JSON-RPC message per line
    msg = json.loads(line)
    if "id" not in msg:                            # notifications get no reply
        continue
    try:
        reply = {"jsonrpc": "2.0", "id": msg["id"], "result": handle(msg)}
    except LookupError:
        reply = {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "Method not found"}}
    except KeyError as e:
        reply = {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32602, "message": f"Unknown tool: {e}"}}
    sys.stdout.write(json.dumps(reply) + "\n")
    sys.stdout.flush()
    log("handled", msg.get("method"))
```

It's deliberately minimal. A production server would also handle malformed JSON (reply with a parse error instead of crashing), cancellation, pagination of `tools/list`, and the other capabilities (resources and prompts).

## Talking to it by hand

Because the transport is just lines on a pipe, you can test with `printf`:

```bash
printf '%s\n' \
 '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}' \
 '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
 '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_notes","arguments":{"query":"migrations"}}}' \
 '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"read_note","arguments":{"name":"../notes_server.py"}}}' \
 | python3 notes_server.py notes 2>/dev/null
```

The search returns `deploy.md: Deploy checklist: run migrations first` with `"isError": false`. The path-traversal attempt returns `"unknown note"` with `"isError": true`.

Then the real check: the official Python SDK's client, launching the server as a subprocess:

```python
import asyncio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

async def main():
    params = StdioServerParameters(command="python3", args=["notes_server.py", "notes"])
    async with stdio_client(params) as (r, w), ClientSession(r, w) as s:
        await s.initialize()
        print([t.name for t in (await s.list_tools()).tools])
        print((await s.call_tool("search_notes", {"query": "postgres"})).content[0].text)

asyncio.run(main())
```

It negotiated protocol `2024-11-05`, listed both tools and returned the matching note.

## Two kinds of errors

The spec separates them, and getting it right changes how well an agent recovers:

- **Protocol errors** are JSON-RPC errors: an unknown method, an unknown tool, invalid arguments. The *client* deals with these.
- **Tool execution errors** are normal results with `isError: true`: an API failed, input was invalid for the business logic, a file wasn't found. These go back to the *model*, which can read the message and try something else.

If your tool raises an exception that becomes a protocol error, the model often never learns what went wrong.

## Security is part of the design

The spec is explicit. Servers **must** validate all tool inputs, implement access controls, rate limit and sanitise outputs. Clients **should** keep a human in the loop who can deny tool calls, show inputs before calling, and confirm sensitive operations.

In practice, for a server author:

- **Every argument is untrusted.** A model chose it, and the model may be reading text an attacker wrote. The `read_note` check above (resolve the path, then require it to sit directly in the notes folder) is the minimum for anything that touches files.
- **Expose the narrowest tool that does the job.** `search_notes` and `read_note` are safer than `run_shell` or `read_file(path)`.
- **Bound outputs.** Cap result size so a huge file doesn't flood the model's context.
- **Write descriptions for the model.** The description is how the model decides when to call a tool, so say what it does and what it returns.

## Beyond stdio

The original HTTP transport used Server-Sent Events with two endpoints. The 2025-03-26 revision replaced it with **Streamable HTTP**: one endpoint that accepts POSTs and can optionally stream responses over SSE, with session IDs in an `Mcp-Session-Id` header. Both versions carry the same warning for local HTTP servers: validate the `Origin` header to stop DNS rebinding, and bind to `127.0.0.1`, not `0.0.0.0`.

## In short

An MCP server is a JSON-RPC peer with a handshake, a tool list and a call method. Over stdio, keep stdout for protocol messages only. Report tool failures as results so the model can react. Validate every argument as if an attacker chose it, because sometimes one did.
