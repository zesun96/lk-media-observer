import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Room } from "livekit-client";
import { createQAClient } from "./qa";

const endpoint = "https://qa.example.test:9443";
const store = { read: async () => [], update: async () => {} };
test("QA observer obtains a scoped session and requires relay-only ICE", async (t) => {
  const seat = { id: "u1", room: "qa-one", mode: "relay", role: "subscriber" };
  const requests: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, opts: RequestInit) => {
      const path = input.slice(endpoint.length + 4);
      requests.push(path);
      if (path !== "login")
        assert.equal(
          (opts.headers as Record<string, string>).Authorization,
          "Bearer session",
        );
      switch (path) {
        case "login":
          return Response.json({ seat, session: "session" });
        case "join":
          return Response.json({
            seat,
            url: "wss://qa.example.test:9443/s/j1",
            joinId: "j1",
            token: "token",
            ice: { urls: "turn:127.0.0.1:5000" },
          });
        case "me":
          return Response.json({
            seat,
            calls: [{ joinId: "j1", verified: true }],
          });
        default:
          return Response.json(true);
      }
    },
  );
  const client = createQAClient({ endpoint, store });
  await client.signIn("test", "QA");
  await client.replay();
  await assert.rejects(client.deviceProfile(), /VPN seat/);
  const room = new Room();
  t.mock.method(
    room,
    "connect",
    async (
      _: string,
      token: string,
      c: { autoSubscribe: boolean; rtcConfig: RTCConfiguration },
    ) => {
      assert.equal(token, "token");
      assert.equal(c.rtcConfig.iceTransportPolicy, "relay");
      assert.equal(c.rtcConfig.iceServers?.length, 1);
      assert.equal(c.autoSubscribe, true);
    },
  );
  const call = await client.connect(room);
  try {
    assert.equal((await call.status())?.verified, true);
    await assert.rejects(client.signOut());
    await assert.rejects(call.apply("loss", 90));
    await call.apply("loss", 5);
  } finally {
    await Promise.all([call.leave(), call.leave()]);
  }
  await client.signOut();
  assert.deepEqual(requests, [
    "login",
    "join",
    "me",
    "profile",
    "leave",
    "logout",
  ]);
});
test("a device invitation can request only a single-host media profile", async (t) => {
  const client = createQAClient({ endpoint, store });
  await assert.rejects(client.deviceProfile(), /VPN seat/);
  let routes = "AllowedIPs = 10.78.0.1/32";
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, opts: RequestInit) => {
      if (input.endsWith("/me"))
        return Response.json({ seat: { id: "user", mode: "vpn" } });
      assert.equal(
        (opts.headers as Record<string, string>).Authorization,
        "Bearer session",
      );
      assert.ok(input.endsWith("/device"));
      return new Response("[Peer]\n" + routes + "\n");
    },
  );
  await client.resume("session");
  assert.ok((await client.deviceProfile()).includes(routes));
  routes += "\nAllowedIPs = 0.0.0.0/0";
  await assert.rejects(client.deviceProfile(), /routes/);
});
test("QA reports the join stage before an SFU can assign a SID", async (t) => {
  const client = createQAClient({ endpoint, store });
  const seat = {
    id: "u",
    room: "qa-early",
    role: "publisher",
    mode: "direct",
    runId: "qa1",
    build: "web-test",
  };
  const outcomes: unknown[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, opts: RequestInit) => {
      if (input.endsWith("/leave"))
        outcomes.push(JSON.parse(opts.body as string));
      if (input.endsWith("/join"))
        return Response.json({
          seat,
          joinId: "j1",
          token: "test",
          url: "wss://qa.example.test:9443/s/j1",
        });
      return Response.json({ seat });
    },
  );
  const granted = await client.resume("session");
  assert.equal(granted.build, "web-test");
  const room = new Room();
  t.mock.method(room, "connect", async () => {
    throw Error("private application details");
  });
  await assert.rejects(client.connect(room), /private application/);
  assert.deepEqual(outcomes, [{ joinId: "j1", failure: "connect" }]);
  await client.signOut();
});
test("QA rejects non-TLS origins and a mismatched WSS target", async (t) => {
  assert.throws(() =>
    createQAClient({ endpoint: "http://example.invalid", store }),
  );
  const client = createQAClient({ endpoint, store });
  const seat = { id: "u1", room: "qa-a", role: "publisher", mode: "direct" };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      seat,
      joinId: "j",
      url: "wss://other.invalid/s/j",
      token: "token",
    }),
  );
  await client.resume("test");
  await assert.rejects(client.connect(new Room()), /destination/);
  await client.signOut();
});
