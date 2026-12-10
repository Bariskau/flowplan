import { makeJoinSecret, normalizeCollabServerUrl, parseIceServers } from "./collab";

export type CheckResult = { ok: boolean; detail: string };

/**
 * Opens a throwaway room on the signaling server as its host, waits for the
 * server's first word, then leaves. Proves the URL, TLS and the Worker work.
 */
export function checkSignalServer(serverUrl: string, timeoutMs = 6000): Promise<CheckResult> {
  return new Promise((resolve) => {
    let url: URL;
    try {
      url = new URL(normalizeCollabServerUrl(serverUrl));
    } catch {
      resolve({ ok: false, detail: "Not a valid URL." });
      return;
    }
    if (!url.pathname || url.pathname === "/") url.pathname = "/signal";
    const id = crypto.randomUUID().slice(0, 8);
    for (const [key, value] of Object.entries({
      roomId: `check-${id}`,
      sessionId: `check-${id}`,
      role: "host",
      secret: makeJoinSecret(),
      userId: `check-${id}`,
      username: "Connection check",
      avatarSeed: `check-${id}`,
    })) {
      url.searchParams.set(key, value);
    }
    const started = performance.now();
    let settled = false;
    let socket: WebSocket;
    const finish = (result: CheckResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        /* already closed */
      }
      resolve(result);
    };
    const timer = window.setTimeout(() => finish({ ok: false, detail: `No answer in ${timeoutMs / 1000} s.` }), timeoutMs);
    try {
      socket = new WebSocket(url.toString());
    } catch (error) {
      finish({ ok: false, detail: error instanceof Error ? error.message : "Could not open a connection." });
      return;
    }
    socket.onmessage = (event) => {
      let message: { kind?: string; message?: string } = {};
      try {
        message = JSON.parse(String(event.data));
      } catch {
        /* not ours */
      }
      if (message.kind === "error") finish({ ok: false, detail: `The server answered: ${message.message ?? "error"}.` });
      else finish({ ok: true, detail: `Reached in ${Math.round(performance.now() - started)} ms.` });
    };
    socket.onerror = () => finish({ ok: false, detail: "Could not connect. Check the address, and that the server is running." });
    socket.onclose = (event) => finish({ ok: false, detail: `Closed before answering (code ${event.code}).` });
  });
}

/**
 * Gathers ICE candidates with the given servers: srflx means STUN answered
 * (peers on different networks can usually meet), relay means TURN works
 * (peers behind strict NATs can still connect).
 */
export async function checkIceServers(input: string, timeoutMs = 5000): Promise<{ stun: CheckResult; turn: CheckResult | null }> {
  const servers = parseIceServers(input);
  const hasTurn = servers.some((server) => [server.urls].flat().some((value) => /^turns?:/i.test(value)));
  const peer = new RTCPeerConnection({ iceServers: servers });
  const kinds = new Set<string>();
  try {
    peer.createDataChannel("check");
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, timeoutMs);
      peer.onicecandidate = (event) => {
        if (event.candidate?.type) kinds.add(event.candidate.type);
        if (!event.candidate) {
          clearTimeout(timer);
          resolve();
        }
      };
      void peer.createOffer().then((offer) => peer.setLocalDescription(offer));
    });
  } finally {
    peer.close();
  }
  return {
    stun: kinds.has("srflx")
      ? { ok: true, detail: "STUN answered: your public address is known." }
      : { ok: false, detail: servers.length ? "No STUN answer. Peers on other networks may not connect." : "No ICE servers set." },
    turn: hasTurn
      ? kinds.has("relay")
        ? { ok: true, detail: "TURN relays traffic." }
        : { ok: false, detail: "TURN gave no relay. Check its username and credential." }
      : null,
  };
}
