# toostrangers

Anonymous, one-tap, peer-to-peer text and image chat. Black, quiet, no signup.

- Site: https://toostrangers.pages.dev
- Signaling health: https://toostrangers-signal.undivisible.workers.dev/health

## Stack

Vite builds static Cloudflare Pages assets. UnoCSS generates layout utilities and component shortcuts at build time; custom CSS owns typography, animation and visual states. No runtime CSS engine or CDN is used. Bundled Alpine.js (`@alpinejs/csp`) binds chat actions, topic/country inputs, image selection and the privacy dialog without requiring `unsafe-eval`. Chat and images use native WebRTC data channels. A native-fetch Cloudflare Worker, without Hono, routes queueing, presence, and signaling to a Durable Object whose state exists only in RAM. Transformers.js loads a self-hosted model only after someone supplies a topic. All runtime HTTP assets come from the site's own origin.

## Matching

Gender, preferred gender, country, country filters, and topics are independently optional. Blank topics are wildcards. Blank gender and country are undisclosed, never inferred from IP, browser locale, or identity. A requested gender or country only matches someone who voluntarily shared that value, and both people's filters must agree. Country filters can include several countries. Leave everything blank for random matching.

The conversation shows the peer's self-reported gender and country, or “not shared,” plus the constraints that produced the match: topic, gender, country, or random. A topic match shows your own topic from the highest-scoring pair, using an index returned by the server; neither person's raw topic wording is shared. Both supplied topics and at least one pair cleared the similarity threshold. A blank topic remains a wildcard and does not count as a shared-topic match. Details remain available through reconnection and clear on skip or leave. Shared values are not verified location or identity. Older clients that have not shown the profile-sharing notice can still match, but their profile is not disclosed.

Add up to five topics with Enter or comma; each can contain 160 characters. Remove a tag to remove that interest. Topics use normalized 384-dimensional embeddings from `all-MiniLM-L6-v2`, running in a dedicated browser worker with Transformers.js and ONNX Runtime. Each topic gets its own vector. The server uses the best pairwise cosine similarity, with a 0.42 minimum when both people supply topics, so one shared interest can match without averaging unrelated interests together. Blank topics remain wildcards. It never silently broadens dissimilar topics. Matching is approximate, English-oriented, not an intent or identity classifier. Vectors are sensitive data and are discarded on matching, cancellation or expiry. Model, tokenizer, WASM, and application assets are self-hosted. Blank-topic clients load none of the model, inference worker or WASM. No inference API receives topic text.

## Images

JPG, PNG and WebP files up to 10 MiB are decoded and re-encoded locally as JPEG, at most 1,600 pixels on either side and 512 KiB. Rasterization drops original metadata and filenames before transmission. Images travel in binary frames no larger than 16 KiB over the existing encrypted peer-to-peer channel, with backpressure. They never enter signaling frames or a server upload endpoint. Received images start blurred and reveal only on click or keyboard activation; click again to hide them. This is a viewing precaution, not access control: the recipient already has the bytes and can save them.

Images use temporary object URLs in browser RAM, revoked on chat clearing or eviction. The transcript holds at most 200 messages and 8 MiB of encoded images; incomplete incoming transfers are capped at 512 KiB and expire after 15 seconds. Connection replacement discards partial transfers. A preparation/transfer interrupted by skip or leave cannot append an image to the next conversation. There is no image moderation or content classifier.

## Encryption

Native WebRTC data channels carry text and image bytes over SCTP/DTLS between browsers. The browsers create and negotiate encryption keys. The signaling Worker relays SDP, including certificate fingerprints, and ICE connection candidates; it receives no chat content, image payloads, or decryption keys. Signaling itself uses HTTPS/WSS.

Peer identities and certificate fingerprints are not independently verified. There are no accounts, safety codes, or out-of-band identity checks. A compromised signaling service could substitute a peer, and compromised delivered JavaScript or either endpoint could read content. The application therefore provides encrypted browser-to-browser transport without authenticated human identity. Image blur does not add encryption or prevent the recipient from saving the bytes.

## Privacy contract

The application retains no chat or matching history. This is **application-level zero data retention, not a provider-wide ZDR guarantee**.

| Data                                          | Handling                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat text                                     | Browser memory and encrypted WebRTC data channel only; never relayed by the matching server. At most 200 visible messages per client. Preserved through brief reconnection; cleared on leave, skip, peer departure, session expiry, or page destruction. A peer may record it.                                                                                         |
| Raw topic                                     | Browser memory only; never included in matching requests. Cleared on leave or page destruction. Skip preserves current voluntary preferences for another match.                                                                                                                                                                                                        |
| Topic vectors and matching filters            | WebSocket frame, then server memory while waiting; dropped on pairing, explicit leave, or session expiry. An unpaired disconnected session has a two-minute reconnect grace period. |
| Shared gender, country and match reason       | Voluntary values disclosed to the matched peer. Kept in browser/server RAM through reconnection, then dropped on leave, skip or session expiry. No IP geolocation lookup. |
| SDP/ICE connection details                    | Relayed through the signaling WebSocket; not saved. Peers and the server see negotiation metadata including candidate IP addresses.                                                                                                                                                                                                                                    |
| Session identity                              | A random per-session reconnect ticket in client/server RAM only, never in URLs, cookies, or browser storage. No durable user ID, account, or fingerprint. Paired tickets expire when either peer leaves or the 30-minute session ends. Unmatched tickets expire two minutes after disconnect.                                                                          |
| Storage                                       | No Durable Object storage calls, KV, D1, R2, browser local/session storage, IndexedDB, Cache API, or service worker. Model caching by Transformers.js is disabled. Static assets use `Cache-Control: no-cache`, allowing browser history restoration; HTTP caches may retain public application/model files, never chat or preference payloads.                        |
| Logs and analytics                            | No app logging or analytics SDK. Worker observability, invocation logs, traces, and Logpush are explicitly disabled in deployment configuration.                                                                                                                                                                                                                       |
| Expiry                                        | Maximum 30-minute session lifetime. An established pair remains reserved through a connection drop until either peer leaves or the session expires. Unmatched sockets have a two-minute reconnect grace period. Silent half-open sockets are detected within 105 seconds of their last frame. Explicit leave closes both members of a pair immediately when connected. |

The Durable Object uses ordinary (non-hibernating) sockets and an in-memory Map. It never serializes socket attachments or preferences to durable storage. The SQLite namespace is required by Cloudflare's free-plan object provisioning; application code never opens or writes the database. Eviction/restarts lose the lobby instead of recovering history. Clients reconnect, treat a lost ticket as expired, clear the transcript and allow a fresh match with Skip. They do not silently restore or rematch an old peer after coordinator state has been lost.

The online number counts connected tabs, not unique people. Each page opens an anonymous presence socket with no ticket, ID, fingerprint, or preferences. Only the current aggregate is broadcast; no count history is saved. Closing or navigating away removes a tab, while silent half-open connections expire within 105 seconds. An unavailable count shows “— online” rather than a fabricated number. Presence is independent of matching and never changes a peer. Material Symbols are self-hosted; the browser does not contact Google Fonts.

### What cannot be guaranteed

Cloudflare terminates HTTPS/WSS and processes IP addresses, request metadata, and STUN traffic. Disabling Worker logs does not disable Cloudflare's underlying security, network, billing, or abuse systems. The account-level Logpush inspection returned an authorization error with this deployment token; account-level exports are unverified. Live responses also contained Cloudflare `NEL` and `Report-To` headers, with a seven-day browser error-reporting policy and success sampling set to zero. That policy duration does not establish provider log retention. No provider-wide retention agreement or independent infrastructure audit is included.

Switching tabs does not end a pair. A brief signaling drop resumes the same peer and renegotiates WebRTC using the memory-only ticket. Navigating away and back can resume when the browser restores the existing page heap from BFCache. A full reload, browser eviction, or closed tab cannot recover the ticket. This deliberately avoids saving a reconnect identifier. If a peer leaves or the grace period expires, the old pair cannot be resumed. Leaving while completely offline cannot deliver the leave frame; server expiry still applies.

Cloudflare documents that Workers Logs is enabled by default for new Workers; this project explicitly opts out: https://developers.cloudflare.com/workers/observability/logs/workers-logs/. In-memory object state is transient: https://developers.cloudflare.com/durable-objects/reference/in-memory-state/.

IP anonymity is not provided. The Privacy dialog explains that connections are direct, both peers may see each other's IP address, and using a VPN is recommended. A VPN is not an anonymity guarantee; browser configuration and VPN routing affect which addresses WebRTC exposes. There is no TURN relay or verified TURN logging policy, so restrictive NATs, firewalls, or blocked UDP can prevent connections. No claim of cross-network reliability follows from same-network browser tests. Browsers, extensions, OS memory, screenshots, network providers, and the peer are outside this application's retention controls. Memory deletion means dropping application references, not cryptographic RAM erasure.

This is for adults only. There is no age/identity verification, server-side message moderation, stored reporting, ban history, or durable abuse prevention. Do not share personal information. Leave immediately when uncomfortable. The lobby caps matching sessions at 500 and presence sockets at 1,000, and rate-limits frames per connection, but anonymous clients can still abuse capacity. This is a small deployment, not a proven large-scale service.

## Run

Requires Bun and a Chromium executable for browser tests.

```sh
bun install --frozen-lockfile
bun run models
WRANGLER_SEND_METRICS=false bunx wrangler dev --port 8787
# Separate shell:
VITE_SIGNAL_URL=ws://localhost:8787/connect bun run dev --port 5173
```

The pinned model download is public, build-time only. No model weights are committed. Runtime inference does not contact Hugging Face or an AI gateway. Third-party license notices are in `public/THIRD_PARTY_NOTICES.txt`.

## Verify

```sh
bun test
bun run test:e2e
# Or the deployed application:
TEST_URL=https://toostrangers.pages.dev bun run test:e2e
```

The browser script launches three independent Chromium processes with BFCache enabled. It checks blank matching, connected DTLS transports and remote certificates, bidirectional messages, safe text rendering, same-peer socket recovery and away/back navigation, leave/skip/rematch, mutual gender and multi-country filters, shared peer details and match reasons, semantic paraphrases versus unrelated topics with all filters active, absence of raw topic/chat text from signaling, lazy model loading, empty persistent browser stores, preference clearing, and a 390px layout. Image checks cover bidirectional chunked delivery, blur/reveal/hide, keyboard activation, size/type rejection, resizing, metadata removal, reconnect survival and object URL revocation on skip. A connected DTLS transport confirms encryption, not authenticated human identity. `CHROME` can specify the executable. `REVIEW_DIR` optionally saves screenshots. Synthetic test messages exist only in the test process and optional screenshots. Use a production static preview to test local BFCache; Vite's development WebSocket can interfere with page caching.

## Deploy

Pages serves static assets; the separate Worker owns the Durable Object because Pages cannot define one. The production Pages URL is the allowed WebSocket origin. Localhost is also allowed for local development; Origin is an anti-cross-site guard, not authentication.

```sh
bun run models
bun run build
WRANGLER_SEND_METRICS=false bun run deploy:signal
CLOUDFLARE_ACCOUNT_ID=fc62a6e6528bec6d3d81c3bf8967ceeb WRANGLER_SEND_METRICS=false bun run deploy:pages
```

Deployments are direct uploads, not an automatic GitHub integration. Inspect settings after deployment and run the browser test against the production URL. Roll back Pages to the previous production deployment in its dashboard; use `wrangler rollback` for a previous Worker version. A rollback/restart may interrupt active sessions, by design.

Cloudflare can keep an active Durable Object on its old code for up to five minutes after the Worker deployment completes. For matching-protocol changes, deploy the signaling Worker first and verify that its live WebSocket accepts the new request before publishing Pages. An uploaded Worker version alone does not verify that the running lobby has adopted it. See [Durable Objects code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/).

The Pages command includes `--force` to keep this an actual Pages deployment; newer Wrangler versions otherwise redirect the command to Workers.

## Support

https://github.com/sponsors/undivisible

No cryptocurrency. No memecoins.
