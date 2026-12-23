---
title: "How QUIC and HTTP/3 work: streams over UDP, one combined handshake and connection IDs"
dek: "QUIC moves the transport into user space, encrypts it by default and gives every request its own stream. This post walks through the handshake, loss recovery, connection migration and the HTTP/3 mapping, then shows what to check before you turn it on."
date: 2026-12-23
topic: engineering
tags: [quic, http3, networking, latency, tls, performance]
featured: false
takeaways:
  - "QUIC folds the transport and TLS 1.3 handshakes into one, so a new connection costs one round trip and a resumed one can send data at zero, which is where most of Google's measured latency gains came from."
  - "Loss is handled per stream: a lost packet delays only the streams whose bytes it carried, and because packet numbers are never reused, acknowledgements and RTT samples stay unambiguous."
  - "Connection IDs, not the IP and port, identify a connection, which allows client migration; operationally you need UDP 443 open, an Alt-Svc or DNS HTTPS record to advertise h3, a working TCP fallback, and 0-RTT used only for safe requests."
sources:
  - title: "RFC 9000: QUIC: A UDP-Based Multiplexed and Secure Transport"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9000.html
  - title: "RFC 9001: Using TLS to Secure QUIC"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9001.html
  - title: "RFC 9002: QUIC Loss Detection and Congestion Control"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9002.html
  - title: "RFC 9114: HTTP/3"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9114.html
  - title: "RFC 9204: QPACK: Field Compression for HTTP/3"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc9204.html
  - title: "RFC 8999: Version-Independent Properties of QUIC"
    publisher: IETF
    url: https://www.rfc-editor.org/rfc/rfc8999.html
  - title: "The QUIC Transport Protocol: Design and Internet-Scale Deployment (SIGCOMM 2017)"
    publisher: Google (Langley et al.)
    url: https://research.google/pubs/the-quic-transport-protocol-design-and-internet-scale-deployment/
  - title: "Web Almanac 2024: HTTP"
    publisher: HTTP Archive
    url: https://almanac.httparchive.org/en/2024/http
further:
  - title: "The QUIC Transport Protocol: Design and Internet-Scale Deployment (full paper, PDF)"
    publisher: Google (Langley et al.), copy hosted by Northwestern University
    url: https://networks.cs.northwestern.edu/CS497-s22/papers/sigcomm17-quic.pdf
---

HTTP/2 fixed head-of-line blocking at the HTTP layer and left it in place underneath. All of its streams share one TCP byte stream, so a single lost packet stalls every response on the connection until it is retransmitted. QUIC, standardised as RFC 9000, is the transport redesigned around that problem, and HTTP/3 (RFC 9114) is HTTP mapped onto it. If you run a CDN, a load balancer or a mobile API, you will meet it as an `h3` entry in a browser's network panel, and as a UDP port you now have to open.

This post explains the mechanisms: what the handshake saves, how loss is handled per stream, what a connection ID is for, how HTTP/3 uses streams, and what to check before you enable it. Two small experiments are included. I ran both and say below what they do and do not show.

## What problem QUIC solves

Three costs motivated it, and the Google team's SIGCOMM 2017 paper on its pre-IETF version lists them: handshake round trips (the paper compares QUIC with 2- or 3-RTT TLS/TCP handshakes), head-of-line blocking between multiplexed requests, and the difficulty of changing TCP, which lives in operating system kernels and is inspected by middleboxes. QUIC runs on UDP, carries its packets in UDP datagrams, and encrypts nearly everything so middleboxes cannot depend on, and therefore ossify, its internals.

The results in that paper are worth quoting precisely, because they are the evidence people cite. On average, QUIC reduced Google Search latency by 8.0% for desktop users and 3.6% for mobile users, and reduced YouTube rebuffer rates by 18.0% for desktop and 15.3% for mobile. At the time QUIC was over 30% of Google's egress traffic. The gains grew at the high percentiles, and the paper attributes much of the benefit to the handshake: about 88% of QUIC handshakes were 0-RTT. Note that this is Google's own protocol and own traffic mix, not the IETF version in the RFCs, and averages across all users; your gain depends on your round-trip times and how much of your latency is connection setup.

## One handshake instead of two

TCP needs its own handshake before TLS can start. QUIC does not run TLS on top of a transport; it embeds TLS 1.3 in the transport (RFC 9001). TLS handshake messages travel in QUIC `CRYPTO` frames, and the TLS record layer is not used at all. QUIC's packet protection does the encryption and integrity checks instead.

The handshake moves through four encryption levels: Initial, 0-RTT, Handshake and 1-RTT. The client's first flight is an **Initial** packet. Its keys are derived from the Destination Connection ID the client chose and a fixed, version-specific salt, so anyone who can see the packet can derive them. That means Initial packets are not confidential against an on-path observer. Real protection starts once the TLS handshake produces Handshake and 1-RTT keys.

The transport parameters (flow-control limits, idle timeout and so on) are exchanged inside the TLS handshake (RFC 9000, section 7.4), so they are authenticated by it. Two details of the first flight matter operationally:

- A client must pad any UDP datagram that carries an Initial packet to at least 1200 bytes (RFC 9000, section 14.1).
- Until the server has validated the client's address, it must not send more than three times the bytes it has received (section 8.1). Padding gives the server a 3,600-byte budget to send its certificate chain. A server can also send a **Retry** packet with a token to force a round trip of address validation, and can hand out `NEW_TOKEN` tokens so that later connections skip it.

I confirmed the padding rule on loopback with `aioquic` 1.10.0. I put a small UDP relay between a client and server and logged datagram sizes: the first two client-to-server datagrams were 1200 bytes each.

### 0-RTT and its limits

On a later connection, a client holding a session ticket can send application data in its first flight. The cost is replay: an attacker can capture and resend 0-RTT data, and the server cannot tell. RFC 9001 says clients must not send application data in 0-RTT unless the application protocol profile permits it, so only send requests that are safe to repeat (a `GET`, not a payment). The Google paper records a real incident: in December 2015 they found a bug in their handshake that could let 0-RTT requests go out unencrypted in a rare case, and they disabled QUIC until it was fixed. 0-RTT also depends on both sides reusing the server's earlier transport parameters, which clients store with the ticket (RFC 9000, section 7.4.1).

## Streams and per-stream loss

A QUIC connection carries many streams. A stream ID is a 62-bit integer whose two low bits say who started it and whether it is bidirectional (RFC 9000, section 2.1): `0x0` client bidirectional, `0x1` server bidirectional, `0x2` client unidirectional, `0x3` server unidirectional. In my loopback run, three requests opened by the client got IDs 0, 4 and 8. Those are the client-initiated bidirectional IDs, increasing by four because the low two bits stay `00`. HTTP/3 uses exactly this: request and response travel on a client-initiated bidirectional stream, the first request on stream 0, then 4, 8 and so on (RFC 9114, section 6.1).

Flow control works at two levels. `MAX_STREAM_DATA` caps the bytes on one stream and `MAX_DATA` caps the sum across the connection, while `MAX_STREAMS` limits how many streams are open (RFC 9000, sections 4.1 and 4.6). A slow reader on one stream therefore cannot consume the whole connection's window.

### What per-stream loss buys

QUIC packets carry frames from any streams, but each stream has its own offsets and its own reassembly. If a packet is lost, only streams that had data in it wait for the retransmission; data on other streams can be delivered to the application as soon as it arrives. I modelled this to see the size of the effect. Four responses of ten packets each are sent round-robin, one packet per millisecond, with a 25 ms one-way delay, and one packet of the second response is lost and retransmitted one round trip (50 ms) later. This is a toy model with idealised retransmission, not a measurement of any real stack:

| Transport | Finish time of responses 1 to 4 (ms) |
|---|---|
| No loss | 61, 62, 63, 64 |
| One ordered byte stream (HTTP/2 over TCP) | 80, 80, 80, 80 |
| Independent streams (QUIC) | 61, 80, 63, 64 |

The shared byte stream makes every response wait for the single hole; independent streams delay only the response that actually lost data. In practice the gap depends on how much data is in flight and how many streams are interleaved.

### Loss detection

RFC 9002 specifies loss recovery, and its details explain why QUIC is simpler to reason about than TCP. A sender never reuses a packet number within a number space: retransmitted data goes into a new packet with a new number. An acknowledgement therefore always refers to exactly one transmission, which removes TCP's retransmission ambiguity and keeps RTT samples accurate.

A packet is declared lost by either of two rules:

- **Packet threshold:** a packet sent at least three packets before an acknowledged one (the recommended `kPacketThreshold` of 3).
- **Time threshold:** it was sent long enough ago, by default 9/8 of the larger of the smoothed and latest RTT.

If nothing is acknowledged, a **probe timeout** fires after `smoothed_rtt + max(4*rttvar, 1ms) + max_ack_delay`, and sends probe packets; a PTO alone does not mark packets lost. With no RTT sample yet, the initial RTT is 333 ms. The default congestion controller is modelled on NewReno, with an initial window of ten datagrams capped at the larger of 14,720 bytes or twice the datagram size. The RFC allows other algorithms such as CUBIC, so the choice is an implementation setting.

## Connection IDs and migration

A TCP connection is its four-tuple, so a phone moving from Wi-Fi to cellular breaks every connection. QUIC connections are identified by **connection IDs**, which each endpoint picks for its peer to use. Their purpose, per RFC 9000, section 5.1, is to stop packets being misdelivered when addressing changes at the UDP or IP layer.

When a client's address changes, either through NAT rebinding or a deliberate move to a new network, it keeps sending on the same connection from the new address. The peer does not trust the new path blindly: it validates it with a `PATH_CHALLENGE` frame. An endpoint must not reuse one connection ID across more than one local address, which stops an observer linking the old and new paths (section 9.5). Only clients migrate in this version of QUIC.

Two consequences matter in production, and the second is my inference from the design rather than a statement in the RFC:

- A server that loses state cannot decrypt packets for the connection. It can send a **stateless reset**, a datagram ending in a 16-byte token, as a last resort (section 10.3).
- A load balancer that routes UDP by source IP and port will break migrating connections and scatter a client across backends. Routing must use the connection ID, so you need a balancer that understands QUIC, or servers that encode routing information into the IDs they issue.

The idle timeout is the minimum of the two endpoints' `max_idle_timeout` values, and is stretched to at least three times the PTO (section 10.1). Keepalives belong to the application.

QUIC is also designed to evolve. RFC 8999 fixes only a small set of invariants: the header form bit, the 32-bit version field, connection ID length fields in long headers, and little else. Everything else, including the packet payload format, can change between versions.

## HTTP/3 on top

HTTP/3 maps one request and response to one bidirectional stream. Each side also opens a control stream (type `0x00`) whose first frame must be `SETTINGS`, and servers should allow at least 100 concurrent request streams (RFC 9114, sections 6.1 and 6.2). Connection shutdown uses `GOAWAY` with an identifier that never increases across frames; requests at or above it are rejected and can be retried on a new connection.

**Header compression had to change.** HPACK assumes headers are processed in one total order, which would reintroduce head-of-line blocking if used over independent streams. QPACK (RFC 9204) keeps a shared dynamic table, but sends table updates on a dedicated encoder stream and acknowledgements on a decoder stream. A header block states a Required Insert Count; if the decoder has not yet received that many inserts, the stream is blocked. The decoder setting `SETTINGS_QPACK_BLOCKED_STREAMS` (default 0) caps how many streams the encoder may let block. An encoder can avoid all blocking by referencing only acknowledged entries, at the cost of larger header blocks. So HTTP/3 does not remove head-of-line blocking entirely: the remaining coupling is the QPACK table, which is a tunable trade-off rather than a stall in the transport.

**Discovery.** Browsers do not know in advance that a server speaks HTTP/3. An origin advertises it with an `Alt-Svc: h3=":443"` header, or via the DNS HTTPS record, and the client selects the `h3` ALPN token in the TLS handshake (RFC 9114, section 3). The Web Almanac's 2024 data shows why this matters for adoption numbers: about 27% of websites announced HTTP/3 via `alt-svc`, but the measurement setup loads each page with an empty profile, so a header-based advertisement is never used on the first visit, and the chapter notes that 99% of the HTTP/3 page loads it observed were found through DNS HTTPS records. It also found about 85% of HTTP/3 responses came from a CDN, so most sites get h3 by being behind one.

## Adopting it safely

| Check | Why |
|---|---|
| Allow inbound UDP 443 through firewalls and security groups | QUIC rides UDP. In Google's data QUIC succeeded for 95.3% of video clients that attempted it; failures were mostly blocked UDP or a too-small path MTU. |
| Keep TCP and HTTP/2 on the same name | Clients fall back when UDP is blocked; the fallback has to exist and be fast. |
| Advertise with `Alt-Svc` and, if your DNS supports it, an HTTPS record | The record lets the first connection use h3, per the Almanac. |
| Route by connection ID at the load balancer | Otherwise migration and server-side state break. |
| Allow 0-RTT only for idempotent requests | Replay protection is the application's job. |
| Watch CPU, not only latency | I did not measure CPU cost, so benchmark it on your own stack; QUIC does its packet handling and encryption in user space. |
| Log by connection ID | The four-tuple is no longer a stable key. |

## In short

- QUIC is a UDP-based, encrypted transport with TLS 1.3 built in: one round trip for a new connection and zero for a resumed one.
- Streams are independent for delivery and for loss, and unique packet numbers make loss detection and RTT estimation unambiguous.
- Connection IDs decouple a connection from the IP and port, enabling client migration and demanding connection-aware load balancing.
- HTTP/3 maps each request to a stream and swaps HPACK for QPACK, which leaves a small, tunable amount of header blocking.
- Measured gains were real but modest on average and larger in the tail; check UDP reachability, the TCP fallback, 0-RTT safety and CPU cost before turning it on.
