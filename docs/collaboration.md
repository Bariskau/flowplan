# Working on a plan together

One person hosts a plan in a room and others join it with the room ID and secret. Everyone edits the same canvas, sees each other's cursors and sees card runs as they happen. Agents still run only on the machine of the person who starts them; the others watch the card's status change.

## How it fits together

```mermaid
flowchart LR
  subgraph Host["Host's FlowPlan"]
    H[Plan + Yjs document]
  end
  subgraph Peer["A guest's FlowPlan"]
    P[Copy of the plan]
  end
  S[(Signaling server<br/>/signal)]
  T[(TURN relay<br/>optional)]
  H -- "1. open room (WebSocket)" --> S
  P -- "2. join with ID + secret" --> S
  S -. "3. offer / answer / ICE relayed" .-> H
  S -. "3." .-> P
  H <== "4. plan edits and cursors (WebRTC data channel)" ==> P
  H <-. "only when a direct path fails" .-> T
  T <-.-> P
```

- **The signaling server never sees the plan.** It checks the room secret, tells peers about each other and passes their connection offers along. Its whole code is in [`server/src/index.js`](../server/src/index.js); [`server/README.md`](../server/README.md) covers running and deploying it.
- **The plan travels peer to peer** over an encrypted WebRTC data channel. Guests connect to the host, and the host relays each guest's edits to the others.
- **STUN** lets two machines learn their public addresses so they can connect directly. Free public STUN servers are set by default.
- **TURN** relays the traffic when no direct path exists (strict company NATs, some mobile networks). You only need it when peers fail to connect; it does see encrypted traffic pass through.
- Project folders, terminals and agent sessions stay on each machine. A guest sees the plan, not your files.

## Pick a setup

| Setup | Server endpoint | When |
|---|---|---|
| One machine | `ws://127.0.0.1:3320/signal` | Trying it out with two FlowPlan windows. |
| Same network | `ws://<host's LAN IP>:3320/signal` | An office or home network, nothing on the internet. |
| Cloudflare | `wss://<worker>.<you>.workers.dev/signal` | People on different networks. Free tier is plenty. |
| Your team's server | `wss://flowplan-signal.example.com/signal` | The same Worker on your company's Cloudflare account, behind your domain. |

Everyone in a room must use the same endpoint. Set it in **Settings → Collaboration**.

### One machine

```bash
npm run collab:server
```

This starts the Worker locally on port 3320 with Wrangler. Set the endpoint to `ws://127.0.0.1:3320/signal`.

### Same network

Run the server so other machines can reach it:

```bash
cd server
npx wrangler dev --ip 0.0.0.0 --port 3320
```

Use `ws://<that machine's LAN IP>:3320/signal` on every machine, and allow port 3320 through its firewall. `ws://` is not encrypted, so keep this to networks you trust.

### Cloudflare

```bash
cd server
npx wrangler login
npm run deploy
```

Wrangler prints the Worker's address. Use it with `wss://` and `/signal`. A team server is the same deploy on your company account, with a custom domain set in Cloudflare.

## TURN

Add a TURN server only when people can't connect directly. Run your own [coturn](https://github.com/coturn/coturn) or use a hosted one, then add a line in **ICE servers**:

```text
stun:stun.l.google.com:19302
turn:turn.example.com:3478|username|credential
turns:turn.example.com:5349|username|credential
```

Each line is `url` or `url|username|credential`.

## Test the connection

**Settings → Collaboration → Test** checks what you typed before you save it:

- **Signaling server**: opens a throwaway room and waits for the server's answer. It reports the round trip, or what went wrong.
- **STUN**: asks the STUN servers for your public address. Without it, peers on other networks will rarely connect.
- **TURN** (only if you added one): checks that it hands out a relay address, which proves the username and credential work.

## Limits

- Up to **12 people** in a room.
- The room lives as long as its host. If the host goes offline, guests are told it is reconnecting; after **10 seconds** without the host the room closes.
- Join secrets are at least 8 characters. After 5 wrong secrets in a minute, joining from that address is blocked for a minute.
- A signaling message is at most **128 KB**. Plan updates over the data channel are split into pieces above **256 KB** and put back together on arrival, so large plans still sync.
- A dropped connection is renegotiated by the host (an ICE restart) before the guest is dropped.

## Troubleshooting

| What you see | Likely cause | Try |
|---|---|---|
| "Could not connect" in the test | Wrong address, server not running, or a firewall | Open the endpoint's `/health` (with `http`/`https`) in a browser; it should say `{"ok":true}`. |
| "Room not found" when joining | The host isn't in the room, or you use a different endpoint | Check the host is hosting, and that you both use the same endpoint. |
| "Invalid join secret" | A typo in the secret | Copy the invite again. Five misses lock you out for a minute. |
| Joined, but the plan never appears | No direct path between you | Run the test; if STUN is fine but it still fails, add a TURN server. |
| Works on the LAN, not from home | `ws://` server only reachable inside the network | Deploy to Cloudflare and use `wss://`. |
| "Host is reconnecting" | The host's network dropped | Wait; the room closes after 10 seconds if they don't return. |
