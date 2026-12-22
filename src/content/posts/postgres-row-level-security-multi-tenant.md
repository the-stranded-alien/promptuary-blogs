---
title: "Multi-tenant isolation with Postgres row-level security: policies, session context, and the traps"
dek: "In a shared-schema SaaS database, one forgotten WHERE tenant_id = ? leaks a customer's data to another. Row-level security moves that filter into the database, so every query is scoped whether the application remembers or not. This guide covers enabling RLS, setting tenant context per transaction, USING versus WITH CHECK, and the owner, pooling and covert-channel traps."
date: 2026-03-23
topic: security
tags: [postgres, multi-tenancy, security, saas, databases]
takeaways:
  - "Enable RLS and FORCE it on every tenant table; with no matching policy the default is deny, and table owners bypass RLS unless it's forced."
  - "Set tenant context per transaction with SET LOCAL or set_config(..., true), read it in policies with current_setting(name, true), so pooled connections never carry another tenant's context."
  - "USING filters the rows you can see and touch; WITH CHECK validates the rows you write; unique and foreign-key checks bypass RLS, so design keys to avoid leaking existence."
sources:
  - title: "Row Security Policies"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/ddl-rowsecurity.html
  - title: "CREATE POLICY"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/sql-createpolicy.html
  - title: "System Administration Functions (current_setting, set_config)"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/functions-admin.html
further:
  - title: "SET (SET LOCAL)"
    publisher: PostgreSQL 18 documentation
    url: https://www.postgresql.org/docs/18/sql-set.html
---

Most SaaS products keep every customer in the same tables, separated by a `tenant_id` column. It's simple and cheap, and it rests on one fragile assumption: **every query includes the tenant filter**. A single forgotten `WHERE tenant_id = $1` in a report, an admin endpoint or a hurried bug fix shows one customer another customer's data.

Postgres **row-level security (RLS)** makes the database enforce that filter. Once it's on, a query without the right tenant context returns nothing, instead of returning everyone's rows.

## Turning it on

```sql
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
```

Two details from the documentation matter here:

- **Default deny.** Once RLS is enabled, all normal access must be allowed by a policy. With no policy, "no rows are visible or can be modified".
- **Owners bypass it unless forced.** Superusers and roles with `BYPASSRLS` always bypass RLS, and **table owners do too** unless you run `FORCE ROW LEVEL SECURITY`. If your application connects as the role that owns the tables, which is common, RLS without `FORCE` does nothing. Better still, run the application as a separate, non-owner role with no `BYPASSRLS`.

## Tenant context: one setting per transaction

The policy needs to know the current tenant. The common pattern is a custom setting (a dotted name such as `app.tenant_id`) that the application sets and the policy reads:

```sql
CREATE POLICY tenant_isolation ON invoices
  USING      (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
```

`current_setting(name, true)` returns NULL instead of erroring when the setting is missing. `tenant_id = NULL` is never true, so a request that forgot to set the tenant sees **no rows**, which is the failure mode you want.

The application sets it **per transaction**:

```sql
BEGIN;
SELECT set_config('app.tenant_id', '6f1c…', true);  -- true = local to this transaction
SELECT * FROM invoices WHERE status = 'open';     -- implicitly scoped to that tenant
COMMIT;
```

`set_config(..., true)` is the function form of `SET LOCAL`, whose effect lasts "only till the end of the current transaction, whether committed or not." That's essential with **connection pools**. A session-level `SET` survives on the pooled connection and the next request, possibly for a different tenant, inherits it. With poolers that hand out a server connection per transaction, session state isn't something you can rely on anyway.

Bind tenant context in one place, the middleware or repository layer that opens transactions, so no handler has to remember it.

## USING vs WITH CHECK

From the `CREATE POLICY` docs:

- **`USING`** applies to **existing rows**: which rows a `SELECT` sees, and which rows an `UPDATE` or `DELETE` can target. Rows that fail are silently filtered out.
- **`WITH CHECK`** applies to **new rows** from `INSERT` and `UPDATE`. A row that fails raises an error.

An `UPDATE` is checked against both. That stops a tenant from *moving* a row into another tenant (`SET tenant_id = 'other'`), because the new row fails `WITH CHECK`. If you omit `WITH CHECK` on an `ALL` or `UPDATE` policy, the `USING` expression is used for both, but writing it explicitly makes the intent obvious.

## Combining policies

- **Permissive** policies (the default) combine with `OR`: any one can grant access.
- **Restrictive** policies combine with `AND`: every one must pass.

A useful shape for SaaS is one permissive tenant policy plus restrictive policies for extra rules, such as soft-deleted rows hidden from non-admins:

```sql
CREATE POLICY hide_deleted ON invoices AS RESTRICTIVE
  USING (deleted_at IS NULL OR current_setting('app.role', true) = 'admin');
```

## The traps

**1. Unique and foreign-key checks bypass RLS.** The docs say referential integrity checks "always bypass row security", and warn about **covert channels**. If `invoices.number` is globally unique, tenant A can discover that tenant B already used `INV-1042` by trying to insert it and getting a unique violation. Make uniqueness per tenant (`UNIQUE (tenant_id, number)`), and include `tenant_id` in foreign keys between tenant tables.

**2. Functions in queries and leakage.** Postgres evaluates policy conditions before conditions from the user's query, except for functions marked `LEAKPROOF`, so a user-defined function can't see rows the policy hides. Don't mark your own functions `LEAKPROOF` unless they truly can't reveal their inputs, for example through error messages.

**3. Performance.** The policy becomes part of every query's filter, so `tenant_id` must lead the indexes your queries use: `(tenant_id, created_at)` rather than `(created_at)`. Keep policy expressions simple. A subquery in a policy runs for every query and can be expensive. Policies that read *other* tables also have race conditions under `READ COMMITTED`, which the docs discuss.

**4. Background jobs and admin tools.** Migrations, analytics and support tooling often need to see every tenant. Give them a separate role with `BYPASSRLS`, audited and never used by the request path, rather than weakening the policies.

**5. Backups.** `SET row_security = off` doesn't disable RLS. It makes a query fail if a policy would filter rows, which is useful for making sure a dump isn't silently partial. Run dumps as a role that legitimately bypasses RLS.

## A checklist

- [ ] Every tenant table has `ENABLE` and `FORCE ROW LEVEL SECURITY`
- [ ] The application role is not the table owner and has no `BYPASSRLS`
- [ ] Policies have both `USING` and `WITH CHECK` on `tenant_id`
- [ ] Tenant context is set with `set_config(..., true)` in each transaction, in one shared code path
- [ ] Unique constraints and foreign keys include `tenant_id`
- [ ] Indexes lead with `tenant_id`
- [ ] A test that queries without tenant context and asserts zero rows, and one that tries cross-tenant reads and writes

## In short

RLS moves tenant isolation from "every query must remember" to "the database enforces it". Enable and force it, run the application as a non-owner role, set tenant context transaction-locally, and write policies with both `USING` and `WITH CHECK`. Then close the gaps RLS doesn't cover: per-tenant uniqueness, tenant-leading indexes, and a separate audited role for cross-tenant work.
