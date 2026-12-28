---
title: "How BBR congestion control works: model-based sending, the probing cycle and where it misbehaves"
dek: "BBR sends at the rate it measures instead of reacting to loss. This post walks through its two estimators, its state machine, the Linux knobs and the fairness and queueing problems that BBRv3 tries to fix."
date: 2026-12-28
topic: engineering
tags: [networking, tcp, bbr, congestion-control, latency, linux]
featured: false
takeaways:
  - "BBR keeps a model of the path (bottleneck bandwidth and minimum RTT), paces at that rate and caps data in flight near a small multiple of their product, so it does not need packet loss as a signal."
  - "The same design explains both its wins (high throughput under random loss, short queues) and its problems (a fixed share against CUBIC set by its in-flight cap, self-inflicted queueing of up to about one RTT)."
  - "Switch to BBR per route or per service and measure goodput, retransmissions and queueing delay against CUBIC. Do not treat it as a free global upgrade."
sources:
  - title: "BBR: Congestion-Based Congestion Control"
    publisher: "Google Research (ACM Queue, Sept-Oct 2016)"
    url: https://research.google/pubs/bbr-congestion-based-congestion-control-2/
  - title: "BBR Congestion Control (draft-ietf-ccwg-bbr-07)"
    publisher: "IETF Congestion Control Working Group"
    url: https://datatracker.ietf.org/doc/html/draft-ietf-ccwg-bbr
  - title: "net/ipv4/tcp_bbr.c"
    publisher: "Linux kernel source (torvalds/linux)"
    url: https://github.com/torvalds/linux/blob/master/net/ipv4/tcp_bbr.c
  - title: "Modeling BBR's Interactions with Loss-Based Congestion Control"
    publisher: "ACM Internet Measurement Conference 2019 (Ware, Mukerjee, Seshan, Sherry)"
    url: https://www.cs.cmu.edu/~srini/papers/2019-Ware-imc
  - title: "Insights into BBRv3's Performance and Behavior by Experimental Evaluation"
    publisher: "IETF 123 CCWG slides (Bless, Lihotzki, Zitterbart), July 2025"
    url: https://datatracker.ietf.org/meeting/123/materials/slides-123-ccwg-insights-into-bbrv3-performance-and-behavior-bless-00
  - title: "BBR FAQ"
    publisher: "google/bbr on GitHub"
    url: https://github.com/google/bbr/blob/master/Documentation/bbr-faq.md
  - title: "tc-fq(8) Linux manual page"
    publisher: "man7.org"
    url: https://man7.org/linux/man-pages/man8/tc-fq.8.html
further:
  - title: "BBR v3 release README"
    publisher: "google/bbr on GitHub"
    url: https://github.com/google/bbr/blob/v3/README.md
---

Your bulk transfer crosses an ocean on a 100 Mbit/s path with a 50 ms round-trip time. Nothing is wrong with the link, yet the transfer crawls at a fraction of capacity, because a router dropped a few packets and the sender backed off. Or the opposite: the transfer is fast, but every interactive request that shares the bottleneck waits behind a half-second queue that the sender built on purpose.

Both are the same design choice, made in the 1980s: treat packet loss as the sign of congestion. BBR (Bottleneck Bandwidth and Round-trip propagation time), described by Google in 2016, replaces that signal with a model of the path. It is useful to know even if you never change a setting, because it is now in Linux, in QUIC stacks and in the IETF's working-group queue, and it changes what "congestion control" means when you read a packet capture.

## Why loss is a poor signal

The BBR paper's argument starts with one picture. Plot delivery rate and RTT against the amount of data in flight. Below the bandwidth-delay product (BDP = bottleneck bandwidth × minimum RTT) the pipe is not full: RTT stays at its floor and the delivery rate rises with inflight. Above the BDP the pipe is full, so extra data only builds a queue: the RTT rises and the delivery rate stays flat. Past BDP plus the buffer size, packets are dropped.

Loss-based algorithms such as Reno and CUBIC operate at the right-hand edge of that curve: full rate, full buffer, and a drop every cycle. The paper names two consequences. When buffers are large, loss-based control keeps them full, which is bufferbloat. When buffers are small, it reads a drop as congestion and slows down although the link has room. The same paper cites Kleinrock's 1979 result that the best operating point is the left edge, just at the BDP, with full rate and an empty queue. Jaffe had shown that no distributed algorithm could converge to it, because a single RTT or rate measurement is ambiguous. The authors' bet is that behaviour observed over time resolves the ambiguity.

For our example, 100 Mbit/s × 50 ms is 625,000 bytes, about 417 full-size packets. BBR tries to keep roughly that much in flight, not that much plus a queue.

## The model: two filters

BBR tracks two numbers per connection:

| Estimate | How it is computed | Window |
|---|---|---|
| Bottleneck bandwidth (BtlBw) | Maximum of the delivery-rate samples, where each ACK gives `delivered / elapsed` | About 10 round trips in the Linux code; 2 ProbeBW cycles in the IETF draft |
| Propagation delay (RTprop, `min_rtt`) | Minimum of the RTT samples | 10 seconds |

The max filter works because a delivery-rate sample can never exceed the bottleneck rate: the amount delivered is known exactly, and the elapsed time can only be at least the true interval. The min filter works because queueing only ever adds delay. The paper adds a rule that matters for request/response traffic: samples taken while the application had nothing to send are marked app-limited and discarded unless they raise the estimate, so an idle connection does not teach BBR that the path is slow.

From these two values BBR derives its controls:

```
pacing_rate = pacing_gain * BtlBw
cwnd        = cwnd_gain * BtlBw * RTprop      # the in-flight cap, cwnd_gain is 2 in steady state
```

Pacing is the primary control; the congestion window is only a backstop. The Linux source says as much: the comment at the top of `tcp_bbr.c` gives these two formulas, with a floor of 4 packets on the window, and notes that the core algorithm "does not react directly to packet losses or delays".

## The state machine

```
STARTUP -> DRAIN -> PROBE_BW <-> PROBE_RTT
```

**Startup.** Doubling the rate each round trip is a binary search for BtlBw over link speeds that span many orders of magnitude. The gain that does this is 2/ln 2 ≈ 2.885, which the Linux code uses and the 2016 paper describes. The BBR FAQ explains it as the lowest gain that lets the pacing rate double every round when the rate is computed from the recent maximum delivery rate. Startup ends when the measured bandwidth stops growing: in Linux, fewer than 25% growth for three non-app-limited rounds. The paper notes this overshoot can leave up to 2 BDP of queue.

**Drain.** The inverse gain (about 0.35) drains that queue in about one round, and BBR moves on when inflight falls to one BDP.

**ProbeBW.** This is where a healthy long flow spends nearly all its time. Sending at exactly BtlBw means the bottleneck is now the sender's own pacing, so BBR could never see a bandwidth increase. It therefore cycles. In the original version, eight phases of about one RTprop each use gains of 1.25, 0.75, then six at 1.0. The 1.25 phase tests for more bandwidth and builds a small queue if there is none; the 0.75 phase drains that queue and also lets other flows take capacity. If bandwidth did grow, delivery rate rises and the max filter adopts it within a round trip or so. If it fell, the old maximum times out of the filter and inflight shrinks to match.

**ProbeRTT.** A min-RTT estimate that is 10 seconds old may be stale, and a flow that always keeps a queue never sees the true minimum. So when the estimate has not been refreshed for 10 seconds, BBR cuts inflight to 4 packets for at least 200 ms (and at least one round trip) so the queue empties and a clean sample appears. The IETF draft says its ProbeRTT design costs roughly 1% of bandwidth. Because flows that share a bottleneck see the same expiry, they tend to enter ProbeRTT together, which helps newcomers measure the true RTT.

The paper's reported effect of all this: loss does not directly shrink the window, so BBR kept high goodput where CUBIC collapsed. On a 100 Mbit/s, 100 ms link with random loss, it reports CUBIC's throughput falling 10× at 0.1% loss and stalling above 1%, while BBR met the maximum possible goodput (link rate × (1 − loss)) up to 5% loss and stayed close up to 15%. On Google's B4 WAN, BBR throughput was 2× to 25× CUBIC's, with an extreme case of 2 Gbit/s against 15 Mbit/s (133×). These are Google's own deployment numbers from 2016, not independent measurements.

## What changed in BBRv3

The Linux mainline file I read still implements the original algorithm (the 1.25 / 0.75 / 1.0 gain table and `bbr_pacing_gain[]` are there). Google's v3 work lives in a separate branch whose README calls it a release "to enable research collaboration and wider testing", and the IETF draft (`draft-ietf-ccwg-bbr-07`, November 2026, intended status Experimental) specifies it. The notable differences:

- **ProbeBW has four sub-states.** DOWN (gain 0.90) drains, CRUISE (1.0) holds, REFILL (1.0, one round trip) refills the pipe, and UP (gain 1.25, cwnd gain 2.25) probes.
- **It reacts to loss and ECN, within limits.** Probing records an `inflight_longterm` cap when a probe sees loss above 2% in a round. On loss, the model shrinks by a factor of 0.7, and 15% headroom is left under the cap for other traffic.
- **Probing is scheduled by wall clock and by Reno-coexistence.** The wait between probes is random between 2 and 3 seconds, bounded by about 62-63 round trips so that on short paths BBR does not probe less often than a Reno flow would take to regrow its window.
- **Startup also exits on loss.** In the draft, a round with loss above 2% and at least 6 loss events ends Startup when selective acknowledgements are available.
- **ProbeUP growth is exponential.** The additive increase to the long-term cap doubles each round (1, 2, 4, 8 packets and so on), so a large BDP is reached in O(log BDP) rounds.

## Where BBR hurts

**Sharing with CUBIC and Reno.** Ware et al. measured a single BBR flow taking a fixed 35-40% of a deep-buffered link against up to 16 loss-based flows. Their explanation is a mechanism, not a mystery. Probing at 1.25× pushes loss-based flows back; BBR does not back off in response; so the queue fills until BBR hits its in-flight cap of `2 × RTT_est × BtlBw_est`. There, BBR becomes window-limited instead of rate-limited, and the cap, not any fairness logic, decides its share. Their simple model gives 1/2 of the link for a cap of 2 BDP, in the queue-dominated case, and their extended model, which adds queue size and the number of BBR flows, predicts throughput against CUBIC with a median error of 5%. The number of competing loss-based flows does not appear in the formula, which is why more CUBIC flows do not move BBR's share.

**Self-inflicted queueing.** Bless et al. tested BBRv3 on real hardware (100 Mbit/s to 10 Gbit/s, buffers of 0.8 to 8 BDP). They found about one RTTmin of self-induced queueing delay for a single flow, and more than one RTTmin more than half the time with several flows. They attribute it to the 1.25× UP phase lasting about three round trips and to bandwidth overestimation from jitter in delivery-rate samples, and report it worse at higher speeds and shorter RTTs. They also confirmed RTT unfairness (flows with long RTTs win), unfairness to CUBIC, and slow convergence for latecomers. On a real-world short-flow trace, BBR often kept queueing delay near 2 RTTmin and did slightly better than CUBIC.

**Shallow buffers.** Ware et al. note that in shallow buffers the probing phase overflows the queue and causes bursty loss for competitors. The draft's loss threshold and headroom exist for this case.

**Not a magic flag.** BBR does nothing for a slow application, a small receive window or a bad peer. And since the algorithm sits at the sender, it only controls data you send.

## Trying it on Linux

BBR needs pacing. Linux can pace inside TCP itself, but the `tcp_bbr.c` header notes that without the `fq` qdisc the stack falls back to one high-resolution timer per socket, which can use more CPU. The `tc-fq(8)` page describes `fq` as respecting the pacing rates the TCP stack sets.

```bash
# what is available and active
sysctl net.ipv4.tcp_available_congestion_control net.ipv4.tcp_congestion_control

# make BBR the default for new connections, with fq pacing
sudo modprobe tcp_bbr
sudo sysctl -w net.core.default_qdisc=fq net.ipv4.tcp_congestion_control=bbr

# inspect live state: bw, mrtt, pacing_gain, cwnd_gain
ss -tin
```

`ss -tin` prints a `bbr:(bw:…,mrtt:…,pacing_gain:…,cwnd_gain:…)` field per socket (see the FAQ for sample output), and `TCP_CC_INFO` returns the same estimates through `getsockopt`. In my sandbox the kernel already listed `reno bbr cubic` and had `bbr` as the default; I did not run throughput tests there, so the figures above come from the cited papers and not from my own runs. Linux also lets an application pick the algorithm per socket (the `TCP_CONGESTION` socket option), which is a safer way to start than a system-wide default.

## A decision guide

| Situation | Suggestion |
|---|---|
| Long, lossy or variable-capacity paths (WAN, mobile) | BBR is a strong candidate: it does not treat random loss as congestion |
| Shared deep-buffered bottleneck with lots of CUBIC traffic | Expect BBR to take a fixed share; test that this is acceptable |
| Low-latency datacenter paths with shallow buffers and ECN | Prefer what your platform already tunes for it; measure before switching |
| Mostly small request/response flows | Little gain; the flow ends before the model converges |
| Latency-sensitive traffic behind the same bottleneck | Measure queueing delay under load, as BBR may add up to about an RTT |

Checklist before rollout:

1. Enable `fq` (or confirm it is available) and note the CPU cost of pacing.
2. A/B a slice of traffic: compare goodput, retransmission rate and p95/p99 request latency, not only throughput.
3. Test against CUBIC cross-traffic on the same bottleneck, and with the buffer sizes you actually have.
4. Watch `ss -tin` for `app_limited` flows and a `mrtt` that looks too high (a sign of a standing queue).
5. Check which BBR version your kernel carries; v1, v2 and v3 behave differently.

## In short

- BBR sends at the maximum delivery rate it has seen, and caps inflight near twice the BDP, instead of reacting to loss.
- Its states exist to keep both estimates fresh: Startup and Drain for discovery, ProbeBW to notice more capacity, ProbeRTT to find the true minimum RTT.
- It tolerates random loss well, but against CUBIC its share is set by its in-flight cap, and it can add up to about one RTT of queueing delay.
- BBRv3 adds loss and ECN responses, a long-term inflight cap and a Reno-aware probing schedule; the specification is still an experimental IETF draft.
- Roll it out per service, with `fq`, and measure it against CUBIC on your own paths.
