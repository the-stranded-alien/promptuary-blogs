---
title: "Progressive delivery with feature flags and canaries: separating deploy from release safely"
dek: "Deploying code and exposing it to users don't have to happen at once. Feature flags decide who sees a change, and canaries test a new build on a slice of traffic against a control. This post covers the four kinds of flags and their lifetimes, how to keep flag debt under control, and how to run canaries that actually catch regressions."
date: 2026-05-06
topic: engineering
tags: [feature-flags, deployment, canary, devops, reliability]
takeaways:
  - "Flags come in four kinds with very different lifetimes: release (days to weeks), experiment (weeks), ops kill switches, and permissioning (years); manage each kind differently."
  - "Hide flags behind named decision functions, test both states, set expiry dates and limit how many exist; standardize on a vendor-neutral API like OpenFeature."
  - "Compare a canary with a simultaneous control population, not with whole-service totals, using a few user-facing metrics attributable to the change; a 5% canary with 20% errors only moves the global rate by about 1%."
sources:
  - title: "Feature Toggles (aka Feature Flags)"
    publisher: martinfowler.com (Pete Hodgson)
    url: https://martinfowler.com/articles/feature-toggles.html
  - title: "Canarying Releases"
    publisher: Google SRE Workbook
    url: https://sre.google/workbook/canarying-releases/
  - title: "OpenFeature introduction"
    publisher: OpenFeature (CNCF)
    url: https://openfeature.dev/docs/reference/intro
---

The riskiest moment in software delivery is when new code meets real users. Teams that ship many times a day don't avoid that moment. They make it **small, gradual and reversible**. Two techniques do most of the work: **feature flags**, which decouple *deploying* code from *releasing* behaviour, and **canary releases**, which test a new build on a slice of production before it reaches everyone.

## Feature flags: four kinds, four lifetimes

Pete Hodgson's long-standing taxonomy on martinfowler.com is still the clearest way to think about flags. They differ in how long they live and how dynamic their decisions are:

| Kind | Purpose | Lifetime | Decision changes |
|---|---|---|---|
| **Release** | Ship incomplete or risky work dark, turn it on when ready | Days to a couple of weeks | Rarely, per release |
| **Experiment** | A/B tests | Long enough for statistical significance | Per request, by cohort |
| **Ops** | Kill switches, degrade features under load | Mostly short. Some kill switches are permanent | Quickly, by operators, without a deploy |
| **Permissioning** | Premium features, beta programs, internal-only tools | Months to years | Per user |

Mixing them up causes most flag problems. A release flag that lives for a year becomes a permanent, untested branch. A permissioning rule implemented as a temporary flag gets deleted by someone cleaning up.

## Using flags well

**Hide flags behind decisions.** Hodgson distinguishes the *toggle point* (where code branches) from the *toggle router* (the logic that decides). Don't scatter `if flags.is_enabled("new-checkout-v2")` around the codebase. Wrap it in a named decision:

```python
class Decisions:
    def __init__(self, flags, ctx): self.flags, self.ctx = flags, ctx
    def use_new_checkout(self) -> bool:
        return self.flags.get_boolean_value("new-checkout", False, self.ctx)

# Call sites read like business logic, and tests can inject a fake Decisions
if decisions.use_new_checkout():
    return new_checkout(cart)
return legacy_checkout(cart)
```

When the flag's scope or reason changes, there's one place to edit.

**Default to off, and make off mean the old behaviour.** If the flag service is unreachable, evaluation falls back to the default. That should be the safe, known path.

**Test both states.** Each release candidate should be tested with new flags on and off, because you can't know which state production will be in. You don't need every combination: test the expected live configuration and the fallback with new flags off.

**Control flag debt.** Flags are inventory with a carrying cost. Hodgson's practical suggestions:

- create the **removal task** at the same time as the flag,
- give flags **expiry dates**, and use "time bombs": a test that fails once a flag outlives its date,
- set a **limit** on how many flags can exist, so adding one means removing another.

**Use a vendor-neutral API.** **OpenFeature**, a CNCF incubating project, defines a vendor-agnostic flag evaluation API. Application code calls the **evaluation API**, and a **provider** connects it to whichever flag system you use (a SaaS vendor, a config file, your own service). An **evaluation context** carries user and environment attributes for targeting, and **hooks** add logging, telemetry and validation. Switching vendors then means swapping a provider, not rewriting every call site.

## Canary releases

Flags control *features*. Canaries control *builds*: a new version goes to a small part of the fleet or traffic, is evaluated, and then rolls forward or back. Google's SRE Workbook defines a canary as a partial, time-limited deployment plus an evaluation that decides whether to continue.

### Compare with a control, not with the whole service

The most important point in the chapter: compare the **canary** population with a **control** population running the old version **at the same time**, not with global metrics. Its example: a 5% canary with a **20% error rate** raises the service's overall error rate to only about **1%**, which is easy to miss in a dashboard. Split every metric by population, so the canary's 20% sits next to the control's baseline.

**Simultaneous** comparison also beats **before/after**. Traffic changes with time of day and day of week, so "errors went up after the deploy" might be Monday morning. A control running at the same time sees the same traffic conditions.

### Choose a few good metrics

- **User-facing:** error rate, latency percentiles and success of key journeys. Your SLIs are a good start.
- **Attributable to the change:** per-request CPU rather than whole-machine CPU, which unrelated processes can affect.
- **Few and quiet:** the workbook suggests no more than about a dozen. Noisy metrics cause false alarms, and false alarms teach people to ignore the canary.

### Size and duration

- Large enough and long enough to see real traffic, including the endpoints and customers that matter. A handful of requests says nothing.
- Short enough to fit your release cadence.
- **One canary at a time**, so signals don't mix.
- Consider timing: some bugs only appear under peak load or during batch jobs.

### Automate the decision

Manual canary review doesn't scale. Define pass/fail thresholds (for example, canary error rate no more than a set margin above control, and p99 latency within 10%), let the pipeline promote or roll back automatically, and alert a human only on failure.

## Putting them together

A typical progressive rollout:

1. **Deploy** the new build behind a release flag (off) to a **canary**: 1–5% of instances, compared with control.
2. **Promote** the build fleet-wide when the canary passes. The feature is still off for users.
3. **Release** the feature by turning the flag on for internal users, then 1%, 10%, 50%, 100%, watching the same SLIs split by flag state.
4. **Keep a kill switch** (an ops flag) for anything that might misbehave under load.
5. **Remove** the release flag and the old code path once the feature is fully live.

Each step is small and reversible, and a rollback is a flag flip or a promotion that doesn't happen, not an emergency redeploy.

## In short

Separate deploy from release. Feature flags decide who sees a change, and canaries test a new build on a slice of traffic. Treat release, experiment, ops and permissioning flags differently, hide flags behind named decisions, test both states, and set expiry dates and limits. Evaluate canaries against a simultaneous control population, using a few user-facing metrics attributable to the change, and automate the promote-or-rollback decision.
