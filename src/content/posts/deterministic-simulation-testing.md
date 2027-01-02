---
title: "Deterministic simulation testing: how FoundationDB and TigerBeetle find distributed-systems bugs before production"
dek: "Run the real code on a fake network, disk and clock driven by one random seed, and every failure becomes a replayable test case. How the technique works, what it cannot find, and a 60-line simulator you can run."
date: 2027-01-02
topic: engineering
tags: [testing, distributed-systems, fault-injection, reliability, databases]
takeaways:
  - "Deterministic simulation testing replaces every source of nondeterminism (network, disk, clock, scheduler, random numbers) with a seeded simulated version, so a failing run is reproduced exactly by re-running its seed on the same commit."
  - "Finding bugs depends on three things beyond determinism: invariants that fail loudly (oracles), fault injection tuned so the system still makes progress, and diversity across runs (swarm testing and in-code fault points such as FoundationDB's buggification)."
  - "Simulation only tests what it models: Jepsen found TigerBeetle bugs that its simulator missed because the simulated faults were the wrong shape (whole-sector corruption instead of single-bit flips), and FoundationDB's authors note it cannot reliably find performance issues or test code outside the simulated runtime."
sources:
  - title: "FoundationDB: A Distributed Unbundled Transactional Key Value Store"
    publisher: "ACM SIGMOD 2021, Zhou et al. (author PDF at foundationdb.org)"
    url: https://www.foundationdb.org/files/fdb-paper.pdf
  - title: "Simulation and Testing"
    publisher: FoundationDB documentation
    url: https://apple.github.io/foundationdb/testing.html
  - title: "Flow"
    publisher: FoundationDB documentation
    url: https://apple.github.io/foundationdb/flow.html
  - title: "Protocol-Aware Deterministic Simulation Testing"
    publisher: "TigerBeetle blog, Chaitanya Bhandari, 20 August 2026"
    url: https://tigerbeetle.com/blog/2026-08-20-protocol-aware-dst
  - title: "Jepsen: TigerBeetle 0.16.11"
    publisher: Jepsen
    url: https://jepsen.io/analyses/tigerbeetle-0.16.11
  - title: "VOPR (internals documentation)"
    publisher: TigerBeetle, GitHub
    url: https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/internals/vopr.md
  - title: "Testing sync at Dropbox"
    publisher: "Dropbox Tech Blog, Isaac Goldberg, 20 April 2020"
    url: https://dropbox.tech/infrastructure/-testing-our-new-sync-engine
  - title: "Swarm Testing"
    publisher: "ISSTA 2012, Groce, Zhang, Eide, Chen and Regehr (author PDF)"
    url: https://users.cs.utah.edu/~regehr/papers/swarm12.pdf
further:
  - title: "Deterministic simulation testing"
    publisher: Antithesis documentation
    url: https://antithesis.com/docs/resources/deterministic_simulation_testing/
  - title: "turmoil: deterministic simulation testing for Rust"
    publisher: tokio-rs, GitHub
    url: https://github.com/tokio-rs/turmoil
  - title: "turmoil crate documentation"
    publisher: docs.rs
    url: https://docs.rs/turmoil/latest/turmoil/
---

A distributed system fails in the gaps between components: a message arrives twice, a disk write is half-done when the machine reboots, two timeouts fire in the wrong order. These interleavings are rare in any one run, so integration tests seldom hit them, and when production does hit one you get a log line and no way to replay it. Deterministic simulation testing (DST) attacks that directly. You run the real system inside a fake world that you control completely, and you make the fake world a pure function of one random seed.

This post explains the mechanism as FoundationDB and TigerBeetle use it, runs a toy version you can copy, and covers what it does not catch.

## The idea: make the world a function of a seed

A test of a distributed system is nondeterministic because the environment is: thread scheduling, network delivery order and latency, disk behaviour, wall-clock time, and random number generators. DST removes each one:

| Source of nondeterminism | Replaced by |
| --- | --- |
| Network | Simulated network that decides delivery, delay, loss, reordering and partitions |
| Disk | Simulated disk that can be slow, full, or corrupt unsynced writes on reboot |
| Clock | Virtual time that jumps to the next scheduled event |
| Threads | One thread running a deterministic scheduler |
| Randomness | One seeded pseudo-random generator, the only source of choices |

The FoundationDB paper describes exactly this: all sources of nondeterminism and communication are abstracted (network, disk, time and the random number generator), several database servers run inside one simulator process over a simulated network in a "single discrete-event simulation", and the production implementation of each interface is "a simple shim to the relevant system calls". The database code is the same code that ships; only the bottom layer is swapped.

Two consequences follow, and the paper states both:

- **Reproducibility.** A bug found this way can always be reproduced, diagnosed and fixed. TigerBeetle's documentation says the same thing operationally: re-running the same seed on the same Git commit replays the simulation and the bug it produced.
- **Speed.** A discrete-event simulator does not wait. When nothing is scheduled for the next 30 seconds of virtual time, the clock jumps. The FoundationDB paper notes that simulation can run arbitrarily faster than real time when CPU use inside the simulation is low, which suits bugs that take time to play out. TigerBeetle says one minute of VOPR (its simulator) is equivalent to days of real-world testing.

### Designing for it

FoundationDB was built for simulation from the start. All database code is deterministic, so it avoids multithreading (one database node is deployed per core) and is written in Flow, a C++ extension with async/await-style actors. The Flow documentation lists simulation as one of its three goals and says the same runtime supports deterministic simulation "including its physical interfaces and failure modes".

Retrofitting is harder. Dropbox's sync engine runs nearly all logic on a single control thread, with network, filesystem and hashing offloaded. Its test harness, Trinity, serialises calls into platform APIs, swaps in an in-memory filesystem, a mock server and a mockable timer, and acts as a custom Rust futures executor whose every scheduling and failure decision comes from a seeded PRNG. They even use a deterministic hasher instead of Rust's randomised default, a reminder that hidden nondeterminism is everywhere. Trinity also checks itself: it reruns a seed and confirms the same final state.

## Finding bugs is more than determinism

Determinism makes bugs reproducible. Finding them needs three more ingredients.

### 1. Oracles: something that says "that's wrong"

A simulation with no assertions finds only crashes. FoundationDB uses workloads with invariants built in. Its documented "cycle" test keeps key-value pairs in a ring and runs transactions that rotate values while preserving the ring, so any isolation failure breaks the ring. Assertions also run throughout the code for locally checkable properties, and recoverability is tested by restoring the modelled hardware to a state where recovery should be possible and checking that the cluster recovers.

TigerBeetle's write-up calls its approach protocol-aware: the simulator sees each replica's consensus and storage state, so it checks invariants inside the cluster and not only at the client API. Examples it lists: when a request commits on one replica, matching commits on others must have matching checksums; replicas must end up byte-for-byte identical in storage; with no WAL corruption a replica should never fall into `recovering_head`. It also separates safety (nothing bad happens, such as strict serializability) from liveness (something good eventually happens, such as staying responsive while a majority is up).

### 2. Faults, tuned so the system still works

FoundationDB injects machine, rack and data-centre fail-stop failures and reboots, network faults, partitions and latency, and disk behaviour such as corrupting unsynchronised writes when a machine reboots. The paper adds a caution: fault distributions are "carefully tuned" so an excessive fault rate does not drive the system into a small region of the state space. A cluster that is permanently partitioned tests nothing. Its documentation also describes "swizzle-clogging": clog a random subset of nodes one by one, then unclog them in random order, a pattern said to find deep bugs that occur only in rare real-world cases.

### 3. Diversity across runs

Running the same scenario with a million seeds is less useful than running a million different scenarios. FoundationDB uses *swarm testing* (Groce et al., ISSTA 2012): instead of one "best" test configuration with every feature enabled, each run gets a random configuration that deliberately omits some features. In FoundationDB each run uses a random cluster size and configuration, workloads, fault parameters, tuning parameters, and a random subset of buggification points.

**Buggification** is the code cooperating with the simulator. At many places the simulator may inject unusual but contract-respecting behaviour: return an error from an operation that normally succeeds, delay one that is normally fast, or choose an odd value for a tuning parameter. Randomising tuning parameters also prevents a performance tuning value from quietly becoming necessary for correctness.

To check the simulation is reaching the states you care about, FoundationDB uses conditional coverage macros. A developer adds a line such as `TEST( buffer.is_full() );` and the result says how many distinct runs reached it. Zero means you need a workload or fault that gets there.

## A runnable toy

The bug class is a classic: a client retries a request after a timeout, but the ack (or the first request) was merely slow or duplicated, so the server applies it twice. The simulator below (Python 3, standard library) has a virtual clock, one seeded `random.Random`, and a network that can drop, duplicate and delay messages. I ran it as shown.

```python
import heapq, random

class Sim:
    def __init__(self, seed, drop=0.2, dup=0.1, max_delay=20):
        self.rng = random.Random(seed)   # the only source of randomness
        self.now, self.q, self.n = 0, [], 0
        self.drop, self.dup, self.max_delay = drop, dup, max_delay
    def at(self, delay, fn):
        self.n += 1
        heapq.heappush(self.q, (self.now + delay, self.n, fn))
    def send(self, fn):                  # lossy, duplicating network
        if self.rng.random() < self.drop:
            return
        for _ in range(2 if self.rng.random() < self.dup else 1):
            self.at(self.rng.randint(1, self.max_delay), fn)
    def run(self, limit=10_000):
        while self.q and self.now < limit:
            self.now, _, fn = heapq.heappop(self.q)  # jump to next event
            fn()

class Server:
    def __init__(self, idempotent):
        self.balance, self.seen, self.idempotent = 0, set(), idempotent
    def deposit(self, req_id, amount):
        if self.idempotent and req_id in self.seen:
            return
        self.seen.add(req_id)
        self.balance += amount

def run(seed, idempotent):
    sim, srv, acked = Sim(seed), Server(idempotent), set()
    def client_send(req_id, amount):
        def deliver():
            srv.deposit(req_id, amount)
            sim.send(lambda: acked.add(req_id))       # ack can be lost too
        sim.send(deliver)
        sim.at(50, lambda: req_id in acked or client_send(req_id, amount))
    for i in range(5):
        client_send(i, 10)
    sim.run()
    return srv.balance                    # invariant: never above 5 * 10

bad = [s for s in range(2000) if run(s, idempotent=False) > 50]
print(len(bad), "of 2000 seeds violate the invariant; first:", bad[0])
print(run(bad[0], False), run(bad[0], False))        # same seed, same result
print(sum(run(s, True) > 50 for s in range(2000)))   # with request ids: 0
```

Output on my run: 1,636 of 2,000 seeds violated the invariant (the first was seed 1, balance 60), the replay gave the identical balance twice, and with request-id deduplication zero seeds failed. Seed 1 is now a permanent regression test: no sleeps, no flakiness, and you can add a `print` inside `deposit` and the failure still reproduces, because logging does not change event order. The FoundationDB paper makes the same point about extra logging.

The toy is far simpler than the real thing (no crashes, no disk, one invariant, and a fault rate high enough that failures are easy). It shows the structure: virtual time, one RNG, an invariant, many seeds.

## What simulation misses

DST is not a proof, and the sources are candid about its limits.

- **Modelled faults only.** Jepsen's analysis of TigerBeetle 0.16.11 is the clearest case. It reports that a bug in padding handling went undiscovered by VOPR because the simulator "corrupted entire sectors, rather than single bits": whole-sector corruption failed the checksum and triggered repair before the buggy check ran. After Jepsen's single-bit flips crashed replicas, TigerBeetle changed VOPR to introduce single-byte errors, which reproduced the bugs. A query bug that dropped results also slipped past all four fuzzers that scan indexes, because generated objects sat consecutively in each index and one code path never ran. Jepsen also found upgrade bugs, because TigerBeetle lacked fuzz tests for cross-version upgrades. The same report credits simulation, integration and property-based tests with catching a broad range of safety bugs before and during the engagement.
- **Performance.** The FoundationDB paper says simulation cannot reliably detect performance issues such as an imperfect load-balancing algorithm.
- **Code outside the simulated runtime.** Third-party libraries, or first-party code not written in Flow, cannot be tested in simulation. FoundationDB's response was to avoid external dependencies: it replaced ZooKeeper, after real-world fault injection found two independent bugs in it (circa 2010), with a Paxos implementation written in Flow.
- **Wrong assumptions about the environment.** The paper notes several bugs came from the real operating-system contract being weaker than believed. A simulated disk encodes your beliefs about disks.
- **Harness limits.** Dropbox notes Trinity cannot reboot the machine mid-test, so it cannot verify fsync usage for crash durability, and a small input change can reorder requests and invalidate a saved failing seed. Seeds are tied to a commit: Dropbox's CI records the commit hash with each failing seed for this reason.

Black-box alternatives cover some of these gaps. Antithesis's documentation describes running ordinary nondeterministic software inside a deterministic hypervisor, which avoids rewriting the system but is a different trade-off from building in simulation hooks. Jepsen tests the real system from outside, which is how it found the sector-versus-bit gap above. They complement simulation; they do not replace it.

## Adopting it: a checklist

1. **Draw the boundary.** List every call into time, network, disk, randomness and threads. Put them behind interfaces. If you use Rust, [turmoil](https://github.com/tokio-rs/turmoil) provides a simulated network, with deterministic execution by running hosts in one thread, seeded-RNG fault control, and virtual time.
2. **One thread, one RNG.** Serialise execution under test. Audit hidden nondeterminism such as hash-map iteration order, address-dependent behaviour and wall-clock reads. Have the harness rerun a seed and compare final state.
3. **Write the oracles first.** Model the client-visible contract (for a database, a serial history) and add internal assertions. Separate safety checks from liveness checks.
4. **Inject faults in the shapes reality uses**, and review that list against real incidents and external tests. Tune rates so the system makes progress between faults.
5. **Vary everything per seed**: topology, workload, fault rates, enabled features. Add coverage probes for states you must reach.
6. **Operate it like CI.** Run many seeds per commit, store failing seed plus commit hash, and turn each into a regression test. Keep a budget for bursts before releases.
7. **Keep a black-box layer** for performance, upgrades and anything the simulator cannot model.

## In short

DST makes a distributed system's environment a deterministic function of a seed, so rare interleavings become cheap to find and exact to replay. It works when the code is designed for it (or a deterministic harness wraps it), when invariants are strong, and when faults are varied and realistic. It does not replace testing on real hardware: a simulator can only find bugs in the world it models, so check that model against real incidents and against outside tests.
