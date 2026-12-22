---
title: "Python 3.14 template strings: how t-strings make SQL and HTML injection harder to write"
dek: "An f-string builds a str immediately, so by the time a database driver or HTML renderer sees it, the attacker's input is already mixed into the code. A t-string hands over the static parts and the values separately. Here is how they work, two 15-line processors for SQL and HTML, and the rules that keep them safe."
date: 2025-10-16
topic: engineering
tags: [python, security, sql-injection, xss, language-features]
takeaways:
  - "t\"...\" evaluates to a Template object holding static strings and Interpolation objects, not a str; nothing is rendered until a processor decides how."
  - "A processor can turn values into SQL parameters or HTML-escape them, so the safe path is also the easy path; mixing a Template with a plain str raises TypeError."
  - "Conversions and format specs aren't applied automatically: your processor must apply them deliberately, and decide which parts it trusts."
sources:
  - title: "PEP 750 – Template Strings"
    publisher: Python Enhancement Proposals
    url: https://peps.python.org/pep-0750/
  - title: "string.templatelib — Support for template string literals"
    publisher: Python documentation
    url: https://docs.python.org/3/library/string.templatelib.html
  - title: "What's new in Python 3.14"
    publisher: Python documentation
    url: https://docs.python.org/3/whatsnew/3.14.html
---

f-strings are one of Python's most loved features, and also a reliable way to write an injection bug:

```python
db.execute(f"select name from users where name = '{name}'")
```

By the time `execute` receives that string, the user's input is already part of the SQL text, and no driver can tell which characters were code and which were data. The safe version (`execute("... = ?", [name])`) has always existed, but it's less convenient, so people skip it.

Python 3.14, released on 7 October 2025, adds **template strings** (PEP 750), written with a `t` prefix. They look like f-strings but don't produce a string. They produce a structure that keeps the static parts and the values apart, so libraries can make the safe path the convenient one.

## What a t-string is

```python
>>> name = "x"
>>> t = t"hi {name!r:>5}"
>>> type(t)
<class 'string.templatelib.Template'>
>>> t.strings
('hi ', '')
>>> t.interpolations
(Interpolation('x', 'name', 'r', '>5'),)
```

- `Template.strings` holds the static text, with one more element than there are interpolations.
- Each `Interpolation` carries the evaluated `value`, the original `expression` source text, the `conversion` (`r`, `s`, `a` or `None`) and the `format_spec`.
- Iterating a `Template` yields its non-empty static strings and interpolations in order, which is what processors use.

Two design choices make it safe by default:

1. **A Template doesn't render itself.** PEP 750 gives it no rendering `__str__`. `str(t)` just shows a repr. Turning it into text is a processor's job.
2. **You can't mix it with plain strings.** `t + "a"` raises `TypeError`, because the PEP says it's ambiguous whether the str is static text or a value. Wrap it explicitly in `Template(...)` or `Interpolation(...)`. Adding two templates is fine.

## A SQL processor in 10 lines

```python
from string.templatelib import Template, Interpolation

def sql(t: Template) -> tuple[str, list]:
    parts, params = [], []
    for item in t:
        if isinstance(item, Interpolation):
            parts.append("?"); params.append(item.value)
        else:
            parts.append(item)
    return "".join(parts), params
```

Testing it against SQLite with a classic payload:

```python
evil = "x' OR '1'='1"

db.execute(f"select name from users where name = '{evil}'").fetchall()
# [('ada',), ('bob',)]          <- every row: the input became SQL

query, params = sql(t"select name from users where name = {evil}")
# 'select name from users where name = ?', ["x' OR '1'='1"]
db.execute(query, params).fetchall()
# []                             <- the input stayed data
```

The developer wrote what looks like an f-string, and the processor turned every value into a bound parameter. And if someone passes a Template straight to `execute`, sqlite3 raises `TypeError` instead of running something unexpected.

## An HTML processor that escapes values

```python
import html as htmllib

def html(t: Template) -> str:
    out = []
    for item in t:
        if isinstance(item, Interpolation):
            v = format(item.value, item.format_spec) if item.format_spec else str(item.value)
            out.append(htmllib.escape(v))
        else:
            out.append(item)
    return "".join(out)

comment = '<img src=x onerror="alert(1)">'
html(t"<p class='comment'>{comment}</p>")
# <p class='comment'>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>

price = 1234.5
html(t"<td>{price:,.2f}</td>")
# <td>1,234.50</td>
```

The static markup is trusted because the developer wrote it in source. Every interpolated value is escaped. That's the same split that template engines make, now available in the language itself.

## The rules that keep processors honest

**Apply conversions and format specs on purpose.** The `string.templatelib` docs say that unlike f-strings, conversions (`!r`) and format specs (`:>5`) are *not* applied automatically. The processor decides whether and how. `convert(value, conversion)` reproduces f-string conversion semantics if you want them. A format spec can be any string, which lets a processor give it its own meaning, such as `{name:identifier}` for a SQL identifier that must be quoted differently from a value.

**Decide what's trusted, and only trust static text.** The safety comes from the static parts being literal source code. A processor must never treat an interpolated value as markup or SQL. If you need to insert a trusted fragment, make it a Template too and have the processor recurse into nested Templates.

**Values aren't always data.** SQL placeholders only cover *values*. Table names, column names and `ORDER BY` directions can't be bound. A processor should reject interpolations in those positions or check them against an allow-list.

**Libraries do the processing, applications write t-strings.** The big win comes when database drivers, HTML libraries and shell helpers accept `Template` directly. Until your library does, a small processor like the ones above, wrapped around the existing parameterised API, gets you most of the benefit.

## When to use them

- **Use t-strings** wherever a string is interpreted as code by something else: SQL, HTML, shell commands, log formats with structured fields, prompts with untrusted inserts.
- **Keep f-strings** for building plain text where every part is just text: messages, file names you control, debugging output.

Templates are evaluated eagerly like f-strings: the expressions run when the t-string is created. Only the *combining* is deferred.

## In short

t-strings give you f-string syntax without f-string rendering. You get a `Template` with the static parts and the values kept separate, and a processor decides how to combine them: as bound SQL parameters, as escaped HTML, or anything else. Mixing in plain strings raises an error, and nothing is formatted unless the processor chooses to, which is what makes the safe path easy.
