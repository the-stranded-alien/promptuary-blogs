---
title: "SLOs that page the right people: error budgets and multiwindow burn-rate alerts"
dek: "Threshold alerts on CPU or error rate either wake people for nothing or miss slow-burning outages. Alerting on how fast you're spending an error budget fixes both. This post walks through defining SLIs as good-over-total ratios, computing burn rate, and the multiwindow, multi-burn-rate alerts from Google's SRE workbook, with Prometheus examples."
date: 2026-03-04
topic: cloud
tags: [sre, observability, alerting, prometheus, reliability]
takeaways:
  - "Define each SLI as good events over total events, set an SLO users would actually be happy with, and treat 100% minus the SLO as an error budget you're allowed to spend."
  - "Burn rate measures how fast you're spending that budget: 1 uses it exactly over the SLO window; 14.4 for an hour burns 2% of a 30-day budget."
  - "Page on fast burns (14.4x over 1h, 6x over 6h) and ticket slow ones (1x over 3 days), each confirmed by a short window 1/12 as long so alerts stop quickly after recovery."
sources:
  - title: "Alerting on SLOs"
    publisher: Google SRE Workbook
    url: https://sre.google/workbook/alerting-on-slos/
  - title: "Implementing SLOs"
    publisher: Google SRE Workbook
    url: https://sre.google/workbook/implementing-slos/
  - title: "Service Level Objectives"
    publisher: Google SRE Book
    url: https://sre.google/sre-book/service-level-objectives/
---

Most alerting starts with thresholds: page if CPU is over 90%, or the error rate is over 1% for five minutes. It produces two failures at once. You get paged for things users never notice (a CPU spike during a batch job), and you miss things they do (a 0.5% error rate that lasts all week). The SRE approach is to alert on what users experience, measured against an explicit target, and to page only when that target is genuinely at risk.

## SLIs, SLOs and error budgets

The SRE book's definitions:

- **SLI**, a service level *indicator*: "a carefully defined quantitative measure of some aspect of the level of service", such as availability or latency.
- **SLO**, an *objective*: a target value for an SLI.
- **SLA**, an *agreement*: a contract with consequences if you miss SLOs.

The workbook recommends expressing every SLI as a ratio, **good events divided by total events**, which keeps it between 0 and 100%:

```text
availability SLI = successful requests / all requests
latency SLI      = requests served under 300 ms / all requests
```

The **error budget** is 100% minus the SLO. With a 99.9% availability SLO over 30 days and 3 million requests, the workbook's example allows 3,000 failed requests. That budget is a resource. Spend it on deploys and experiments when you have it, and protect it when you don't.

Choosing the target, from the SRE book:

- **Don't just copy current performance.** That can lock you into heroics.
- **Avoid absolutes** like "always available". Set the level users would actually be happy with.
- **Prefer percentiles to averages** for latency. Averages hide the long tail.

And from the workbook: the budget only changes decisions if there's a written **error budget policy**. For example, when the budget is exhausted, feature launches pause and reliability work takes priority until the service is back within its SLO.

## Burn rate

Burn rate is how fast you're spending the budget relative to the SLO:

```text
burn rate = observed error ratio / (1 - SLO)
```

With a 99.9% SLO, the allowed error ratio is 0.1%. An error ratio of 1.44% is a **burn rate of 14.4**. Sustained for one hour of a 30-day window, that spends:

```text
14.4 × (1 h / 720 h) = 2% of the monthly budget
```

A burn rate of 1 spends the whole budget exactly by the end of the window. That's the "fine, but no slack" line.

## Judging an alert

The workbook scores alerting strategies on four properties:

- **Precision:** the fraction of alerts that were real, significant events.
- **Recall:** the fraction of significant events that alerted.
- **Detection time:** how long until it fires.
- **Reset time:** how long it keeps firing after the problem is fixed.

Simple strategies trade these against each other. A short window gives fast detection but poor precision, since one bad minute pages someone. A long window gives good precision but slow detection and a very slow reset.

## Multiwindow, multi-burn-rate alerts

The workbook's recommended setup, for a 99.9% SLO:

| Severity | Long window | Short window | Burn rate | Budget spent |
|---|---|---|---|---|
| Page | 1 hour | 5 minutes | 14.4 | 2% |
| Page | 6 hours | 30 minutes | 6 | 5% |
| Ticket | 3 days | 6 hours | 1 | 10% |

Two ideas are combined:

- **Multiple burn rates:** fast burns that would exhaust the budget within days page someone now. Slow burns become a ticket for the next working day. As the workbook puts it, pages and tickets are the only valid ways to get a human to act.
- **Multiple windows:** each alert needs *both* its long window and a **short window** (the workbook's guideline is 1/12 of the long one) above the burn rate. The long window shows enough budget has been spent to matter. The short window confirms it's *still* burning, so the alert resets within minutes of recovery instead of hours.

The authors conclude this is "the most appropriate approach" for defending most SLOs.

## In Prometheus

Record the error ratio over each window once:

```yaml
groups:
- name: slo-checkout
  rules:
  - record: job:slo_errors_per_request:ratio_rate5m
    expr: sum(rate(http_requests_total{job="checkout",code=~"5.."}[5m]))
        / sum(rate(http_requests_total{job="checkout"}[5m]))
  # ...same for 30m, 1h, 6h, 3d
```

Then alert on pairs of windows:

```yaml
  - alert: CheckoutErrorBudgetBurnFast
    expr: |
      job:slo_errors_per_request:ratio_rate1h  > (14.4 * 0.001)
      and
      job:slo_errors_per_request:ratio_rate5m  > (14.4 * 0.001)
    labels: {severity: page}
  - alert: CheckoutErrorBudgetBurnMedium
    expr: |
      job:slo_errors_per_request:ratio_rate6h  > (6 * 0.001)
      and
      job:slo_errors_per_request:ratio_rate30m > (6 * 0.001)
    labels: {severity: page}
  - alert: CheckoutErrorBudgetBurnSlow
    expr: |
      job:slo_errors_per_request:ratio_rate3d  > (1 * 0.001)
      and
      job:slo_errors_per_request:ratio_rate6h  > (1 * 0.001)
    labels: {severity: ticket}
```

For a latency SLO, the "errors" are requests slower than the threshold, which you can compute from histogram buckets.

## Low-traffic services

At a few requests per minute, a single failure is a huge error ratio, and burn-rate alerts become noisy. The workbook's options:

- **Generate synthetic traffic** to provide a steady signal.
- **Group related small services** into one SLO.
- **Make single failures less harmful** with client retries with backoff, or fallbacks.
- **Lower the SLO or lengthen the window,** if that honestly reflects user impact.

## Rolling it out

1. Pick one or two user-facing journeys, such as checkout and sign-in, not every service.
2. Write the SLI *specification* (what users experience) before the *implementation* (load balancer logs, server metrics or synthetic probes).
3. Set an SLO a little below current performance, and agree an error budget policy with product owners.
4. Add burn-rate alerts. Remove the threshold alerts they replace once you trust them.
5. Review monthly: did pages match real incidents (precision)? Did incidents go unpaged (recall)?

## In short

Measure user experience as good-over-total SLIs, set realistic SLOs, and treat the remainder as a budget with a written policy. Alert on burn rate, not raw thresholds: page when the budget is burning 14.4× over an hour or 6× over six hours, ticket when it burns 1× over three days, and require a short confirming window so alerts clear soon after recovery.
