---
title: "Relationship-based authorization: how Zanzibar answers 'can this user do this?'"
dek: "Roles stop scaling once access depends on folders, groups and sharing. Zanzibar's model (tuples, userset rewrites, zookies) is the design behind SpiceDB and OpenFGA. Here is how it works, how to model with it, and where it bites."
date: 2026-12-29
topic: security
tags: [authorization, rebac, zanzibar, spicedb, distributed-systems]
featured: false
takeaways:
  - "Zanzibar stores permissions as relation tuples (object#relation@user) and derives effective access with rewrite rules such as 'viewers of the parent folder are viewers of the document', so a hierarchy costs one tuple per link instead of one per object and user."
  - "The 'new enemy' problem (a revoked user seeing new content because of a stale or reordered ACL read) is solved with a consistency token: store it with each content version and send it with later checks, so the check is at least as fresh as the content."
  - "Choose the consistency mode per call: cached reads for lists and search, a stored token when protecting changing content, full consistency only where zero staleness is required. Not every Zanzibar-style system offers tokens."
sources:
  - title: "Zanzibar: Google's Consistent, Global Authorization System"
    publisher: USENIX Annual Technical Conference 2019
    url: https://www.usenix.org/conference/atc19/presentation/pang
  - title: "Consistency (SpiceDB concepts)"
    publisher: Authzed documentation
    url: https://authzed.com/docs/spicedb/concepts/consistency
  - title: "Schema language (SpiceDB concepts)"
    publisher: Authzed documentation
    url: https://authzed.com/docs/spicedb/concepts/schema
  - title: "Read-after-write consistency"
    publisher: Authzed documentation
    url: https://authzed.com/docs/spicedb/concepts/read-after-write
  - title: "Caveats (SpiceDB concepts)"
    publisher: Authzed documentation
    url: https://authzed.com/docs/spicedb/concepts/caveats
  - title: "Consistency in queries"
    publisher: OpenFGA documentation
    url: https://openfga.dev/docs/interacting/consistency
  - title: "Relationship queries (Check, Read, Expand, ListObjects, ListUsers)"
    publisher: OpenFGA documentation
    url: https://openfga.dev/docs/interacting/relationship-queries
  - title: "Consistency is the key to performance and safety"
    publisher: Authzed blog
    url: https://authzed.com/blog/consistency-is-the-key-to-performance-and-safety
further:
  - title: "Relationships (SpiceDB concepts)"
    publisher: Authzed documentation
    url: https://authzed.com/docs/spicedb/concepts/relationships
---

Role-based access control works until a product gets sharing. "Alice can edit this document because she is in the Engineering group, which was given the folder, which contains the document" is not a role. It is a path through a graph. Once an application has folders, teams, organisations and per-object sharing, `if user.role == "editor"` turns into a set of ad-hoc joins scattered through the codebase, and nobody can answer "who can see this?".

Google's answer, published as the **Zanzibar** paper at USENIX ATC 2019, was to store permissions as data in one system, with a small language for deriving effective access. Its model is the base of open-source systems such as [SpiceDB](https://authzed.com/docs/spicedb/concepts/schema) and OpenFGA. This post covers the data model, how a check is evaluated, the consistency trap that gives the paper its best idea, and how to adopt it without regret. I ran the examples against a local SpiceDB (v1.58.0, in-memory datastore, `zed` CLI v1.2.1).

## The data model: tuples, not per-object ACLs

Everything is a **relation tuple**. The paper writes it as `object#relation@user`, where the "user" can also be a *userset*, another `object#relation` pair:

| Tuple | Meaning |
|---|---|
| `doc:readme#owner@10` | User 10 owns `doc:readme` |
| `group:eng#member@11` | User 11 is in `group:eng` |
| `doc:readme#viewer@group:eng#member` | Members of `group:eng` are viewers of the doc |
| `doc:readme#parent@folder:A#...` | The doc lives in `folder:A` |

(Table 1 of the paper.) Groups are just tuples whose relation is `member`, and groups can contain groups. A grant to a group is one tuple, not one per member, and adding someone to the group changes one row.

Tuples alone are not enough: "editors can also view" should not require writing a viewer tuple for every editor. Zanzibar puts that logic in a **namespace configuration**, as *userset rewrite rules*. Per the paper, each leaf of a rewrite expression is one of:

- `this`: the users stored directly for this `object#relation`;
- `computed_userset`: another relation on the same object (viewer includes editor);
- `tuple_to_userset`: read tuples of one relation (say `parent`), then evaluate a relation on each object found ("look up the parent folder of the document and inherit its viewers").

Leaves combine with union, intersection and exclusion. The payoff, which the paper's lessons section highlights, is size and flexibility: one `parent` tuple per hop expresses inheritance, and changing the inheritance rule means editing config, not rewriting large numbers of tuples.

## The same model in SpiceDB's schema language

SpiceDB uses the same ideas with a friendlier syntax. A `relation` is stored data; a `permission` is computed from relations and other permissions, and you cannot write tuples against a permission. `->` is the tuple-to-userset arrow; `+` is union, `&` intersection, `-` exclusion.

```zed
definition user {}

definition group {
  relation member: user | group#member
}

definition folder {
  relation parent: folder
  relation viewer: user | group#member
  permission view = viewer + parent->view
}

definition document {
  relation parent: folder
  relation owner: user
  relation editor: user | group#member
  relation viewer: user | group#member
  permission edit = owner + editor
  permission view = viewer + edit + parent->view
}
```

Write three tuples and ask a question (commands trimmed to the essentials):

```bash
zed relationship create group:eng member user:alice
zed relationship create folder:handbook viewer group:eng#member
zed relationship create document:policy parent folder:handbook

zed permission check document:policy view user:alice   # true
zed permission check document:policy edit user:alice   # false
zed permission lookup-resources document view user:alice  # policy
```

No tuple connects Alice to the document. `--explain` shows the walk the evaluator took:

```text
✓ document:policy view
├── ⨉ document:policy viewer
└── ✓ folder:handbook view
    └── ✓ folder:handbook viewer
        └── ✓ group:eng member
            └── user:alice
```

Removing one tuple (`zed relationship delete group:eng member user:alice`) and re-checking with `--consistency-full` returned `false`, and `lookup-resources` returned nothing. One write revoked access to everything reachable through that group, which is the point of modelling relationships rather than copying permissions.

## How a check is evaluated

The paper turns each check into a boolean expression over tuple reads. Direct membership is one lookup; indirect membership means chasing usersets recursively. All leaves of the expression are evaluated concurrently, and when one branch decides a subtree the others are cancelled. Reads for one check are pooled to cut round trips to the database.

Pointer chasing is fine for most data and bad for deeply nested or very wide groups. For those namespaces Zanzibar built **Leopard**, an index that flattens group-to-group paths into sets (`GROUP2GROUP`, `MEMBER2GROUP`) so that "is U in G?" becomes the intersection of two sorted integer lists. Leopard is built offline from snapshots and kept current by an incremental layer fed by the Watch API; the paper notes that one tuple change can fan out to tens of thousands of index events. You will rarely build this yourself, but it explains a practical rule: deep, wide group nesting is where authorization latency lives.

The paper also says hot spots (a popular group or folder checked by many requests at once) were the most critical frontier for latency and availability. Its mitigations are a distributed cache with consistent hashing, a lock table that makes concurrent identical requests wait for one evaluation, and prefetching all tuples of a hot object. Treat these as signals about your own workload: search results that check hundreds of documents sharing one group will hammer that group.

## The new enemy problem and zookies

This is the part most adoption write-ups skip. Zanzibar's authors name two failure modes, both about ordering:

- **A, ignoring ACL update order.** Alice removes Bob from a folder, then asks Charlie to put new documents in it. If a check applies the second change but not the first, Bob sees them.
- **B, applying an old ACL to new content.** Alice removes Bob from a document, then Charlie adds new content. A check against a cached pre-removal ACL shows Bob the new content.

Fixing A needs ACL writes to be ordered consistently with causality; Zanzibar gets this from Spanner's external consistency. Fixing B is the **zookie** protocol:

1. When a user is about to save content, the app sends a *content-change check*. It runs at the latest snapshot, and a successful response includes a zookie, an opaque token encoding a timestamp later than all ACL writes that protect the content.
2. The app stores the zookie in the same atomic write as the content.
3. Every later check of that content sends the zookie, and Zanzibar evaluates at a snapshot *at least as fresh as* it.

Because the rule is "at least as fresh", Zanzibar may pick any newer snapshot, so most checks can still be served from already replicated data. The paper reports Safe requests (zookies older than 10 seconds) outnumbering Recent ones by about two orders of magnitude, with Check at 95th-percentile 9.46 ms and 99th 15.0 ms for Safe requests, versus 60 ms and 76.3 ms for Recent (Table 2). The cost of freshness is real, and it is paid only where the content just changed.

SpiceDB calls the token a **ZedToken** and exposes four per-request modes:

| Mode | Behaviour |
|---|---|
| `minimize_latency` | Prefers cached data; default for most read APIs. Authzed's blog says the cache's maximum staleness is about 5 seconds by default |
| `at_least_as_fresh` | Result no older than a ZedToken; newer data is allowed |
| `at_exact_snapshot` | Exact point in time; can fail with "snapshot expired" after garbage collection. Meant mainly for paginating within a short window |
| `fully_consistent` | Latest data, bypasses the cache; the default for writes and schema calls |

The docs recommend ZedTokens with `at_least_as_fresh` for most production use, stored with the resource and refreshed when the resource or its permissions change. They also warn that `fully_consistent` does not guarantee read-after-write on CockroachDB, because of clock skew between nodes.

OpenFGA is a different story. Its consistency options are `MINIMIZE_LATENCY` (default, may use the cache) and `HIGHER_CONSISTENCY` (skips the cache), and its documentation says that it does not currently offer zookies. Caching is off by default, in which case every query is strongly consistent. If you enable caching, you own the staleness window; the docs suggest choosing the mode at runtime, for example by comparing a resource's last-modified time with the cache TTL. This is a documented-feature comparison as of the pages I read, not a ranking: check the current docs for the version you deploy.

## Conditions, and the queries beyond Check

Pure relationships cannot say "only from the office network". SpiceDB's **caveats** are named CEL expressions attached to a relationship (`relation viewer: user | user with has_valid_ip`). Context can be stored on the tuple or supplied at check time, with stored values taking precedence. If required context is missing, the check returns `PERMISSIONSHIP_CONDITIONAL_PERMISSION` instead of true or false, and your code must handle that third state explicitly; treating it as allow is a bug.

Check is only one question. OpenFGA's docs separate five: **Check** (does U have R on O), **Read** (stored tuples only, ignoring the model, so implied relations are missing), **Expand** (who has access, as a tree, for debugging), **ListObjects** and **ListUsers**. The last two walk the graph in reverse and are bounded: ListObjects defaults to a 3 s deadline and 1,000 results, returning what it found. For "show this user their documents" at scale, treat the result as potentially partial, paginate your own UI, and re-check individual objects before showing contents.

## Choosing, and pitfalls

Use relationship-based authorization when access follows hierarchy, sharing or group membership, several services need the same answer, or you need to answer "who can access X?". Stay with plain roles or a policy engine when permissions are a handful of global roles, or are mainly attribute rules (time, IP, amount) with little graph structure; attributes can be bolted on with caveats but are not the model's strength.

- **Checking on every list item.** The paper's clients make tens to hundreds of checks per search. Use bulk checks, cached reads for titles, and a stored token (or full check) before returning contents.
- **Skipping the content-token step.** If you call `minimize_latency` for everything, you have rebuilt the new enemy window. Revocation is the case to test.
- **Writing permissions as tuples.** Store *relations* (`owner`, `parent`, `member`); compute *permissions*. Changing a computed permission is a schema edit; changing a stored relation means migrating data.
- **Unstable object IDs.** SpiceDB docs require object IDs to be unique and stable within a type. Use IDs that never change or get reused, and delete an object's tuples when you delete the object, so a recycled ID cannot inherit old grants (my inference from that requirement).
- **Missing exclusion care.** Operator precedence in SpiceDB differs from intuition (`+` binds tighter than `&` and `-`): use parentheses or intermediate permissions.
- **Failing open.** If the authorization service is unreachable, deny. The paper's goals list high availability for exactly this reason: without an answer, clients would be forced to deny.

Checklist before adoption: list your object types and parent links; model relations as nouns and permissions as verbs; decide which endpoints need a stored token; set a deny-on-error default; add a test that revokes access and immediately re-checks; and measure the depth and width of your largest group.

## In short

Zanzibar turns authorization into a graph query over relation tuples, with rewrite rules that derive inheritance. The model scales in tuples, not in users times objects. The distinctive idea is causal: a token stored with each content version keeps a stale permission snapshot from exposing new content to someone who was just removed. SpiceDB implements that with ZedTokens; OpenFGA, per its docs, trades it for a simpler cache control. Model relations, compute permissions, and match each call's consistency to what a stale answer would cost.
