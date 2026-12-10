import { describe, expect, it } from "vitest";
import { makeJoinSecret, makeRoomId, normalizeCollabServerUrl, validateCollabServerUrl } from "../collab";

describe("validateCollabServerUrl", () => {
  it("accepts a local ws:// endpoint with the /signal path", () => {
    expect(validateCollabServerUrl("ws://127.0.0.1:3320/signal")).toBeNull();
  });

  it("rejects http:// (the README once suggested it)", () => {
    expect(validateCollabServerUrl("http://127.0.0.1:3320")).toMatch(/ws:\/\/ or wss:\/\//);
  });

  it("requires wss:// for remote servers", () => {
    expect(validateCollabServerUrl("ws://signal.example.com/signal")).toMatch(/wss:\/\//);
    expect(validateCollabServerUrl("wss://signal.example.com/signal")).toBeNull();
  });

  it("requires a path", () => {
    expect(validateCollabServerUrl("wss://signal.example.com")).toMatch(/\/signal/);
  });

  it("normalizes localhost to 127.0.0.1", () => {
    expect(normalizeCollabServerUrl("ws://localhost:3320/signal/")).toBe("ws://127.0.0.1:3320/signal");
  });
});

describe("room credentials", () => {
  it("generates join secrets in the XXXX-XXXX-XXXX format from the safe alphabet", () => {
    const secrets = new Set(Array.from({ length: 200 }, () => makeJoinSecret()));
    for (const secret of secrets) expect(secret).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(secrets.size).toBe(200);
  });

  it("derives room ids from the plan title", () => {
    expect(makeRoomId("My Plan!")).toMatch(/^my-plan-[a-z2-9]{5}$/);
  });
});
