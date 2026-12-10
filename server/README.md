# FlowPlan Signal Worker

Cloudflare Worker + Durable Object signaling server for FlowPlan P2P collaboration.

## Architecture

```
 FlowPlan (host) ──ws──┐                ┌──ws── FlowPlan (guest)
                       ▼                ▼
               Worker /signal ──► SignalRoom Durable Object (one per roomId)
                         (presence + offer/answer/ICE relay only)

 FlowPlan (host) ◄════════ WebRTC data channel (Yjs updates, cursors) ════════► FlowPlan (guest)
```

- The signaling server relays **only the handshake**: presence, SDP offers/answers and ICE candidates.
- Plan data (Yjs document updates, cursors) **never passes through this server**. It flows peer-to-peer over a WebRTC data channel between the host and each guest.
- Each room is one Durable Object instance keyed by `roomId`. Room state is ephemeral and lives only as long as the host's session.

What the server does:

- room/session signaling and presence broadcast
- host/join validation with the room join secret
- offer/answer/ICE relay between participants
- host-disconnect grace period, then room teardown
- session resume protected by a per-session resume token
- per-connection message rate limiting
- failed-join throttling per client IP
- participant cap and oversized-message rejection

## Setup

The FlowPlan app accepts only `ws://` or `wss://` URLs that include the `/signal` path (`validateCollabServerUrl` in `src/lib/collab.ts`). Plain `ws://` is accepted only for `localhost` / `127.0.0.1`; any other host must use `wss://`.

### Local (same machine)

```bash
cd server
npm install
npm run dev        # or from the repo root: npm run collab:server
```

The Worker listens on:

- `http://127.0.0.1:3320/health` (health check)
- `ws://127.0.0.1:3320/signal` (enter this in `Settings -> Collaboration network`)

### LAN (several machines on one network)

1. Run the server on a machine that the others can reach, bound to all interfaces:

   ```bash
   cd server
   npx wrangler dev --ip 0.0.0.0 --port 3320
   ```

2. Because the app requires `wss://` for non-localhost hosts, put a TLS endpoint in front of it, for example a reverse proxy (Caddy, nginx) with a certificate the clients trust, or a tunnel such as `cloudflared tunnel --url http://localhost:3320`.
3. On every machine, set the server URL to `wss://<that-host>/signal`. The machine running the server can keep `ws://127.0.0.1:3320/signal`.

If the machines can't reach each other directly over WebRTC (separate subnets, strict firewalls), add a TURN server too (see below).

### Cloudflare (recommended for remote collaboration)

1. Log in:

   ```bash
   npx wrangler login
   ```

2. Check the bundle, then deploy:

   ```bash
   npm run check     # wrangler deploy --dry-run
   npm run deploy
   ```

3. Use the deployed endpoint in FlowPlan:

   ```text
   wss://<your-worker>.<your-subdomain>.workers.dev/signal
   ```

## ICE servers and TURN

By default FlowPlan uses only Google's public STUN servers:

```text
stun:stun.l.google.com:19302
stun:stun1.l.google.com:19302
```

STUN is enough when peers can reach each other directly (same LAN, most home NATs). It is **not** enough behind symmetric NATs, corporate firewalls or some mobile networks. In those cases the data channel never opens, so collaborators show up in presence but the plan never syncs. Then you need a TURN server, which relays the encrypted WebRTC traffic.

Add ICE servers in `Settings -> Collaboration network`, one per line, in this format:

```text
urls|username|credential
```

For example:

```text
stun:stun.l.google.com:19302
turn:turn.example.com:3478|flowplan|s3cret
turns:turn.example.com:5349|flowplan|s3cret
```

- Entries must start with `stun:`, `turn:` or `turns:`.
- `turn:` / `turns:` entries require both a username and a credential.
- Self-host with [coturn](https://github.com/coturn/coturn), or use a managed TURN service (for example Cloudflare Realtime TURN). Prefer short-lived credentials when the provider supports them.
- Every participant in a room should use the same ICE configuration.

## Limits and behavior

| Limit | Value |
| --- | --- |
| Participants per room | 12 (host included) |
| Signaling message size (server) | 128 KB; larger messages close the socket |
| Data-channel message size (client, P2P) | 256 KB |
| Signaling message rate | 50 msgs/s per connection, burst of 100; exceeding it closes the socket (code 1008) |
| Join secret length | at least 8 characters |
| Failed joins | 5 wrong secrets within 60 s blocks that IP for 60 s |
| Host disconnect grace | 10 s |

- **The room closes when the host leaves.** If the host's connection drops, guests are told the host is reconnecting. If the host doesn't come back within the 10 s grace period, the room closes and every guest is disconnected.
- **Session resume:** on join the server sends each client a private `resumeToken` in its `ready` message. It is never included in presence. To reconnect with the same `sessionId` (for example after a network blip, or the host coming back within the grace period), the client must send that token as the `resumeToken` query parameter. A join that reuses an existing `sessionId` without the right token is rejected and counts as a failed join, so a participant can't take over the host's (public) `sessionId`.
- Failed-join records are cleared when the room closes and expire after their window or block ends.
