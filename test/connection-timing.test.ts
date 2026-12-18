import { expect, it } from "vitest";
import { ConnectionClock, parseClientTiming, startupBreakdown } from "../connection-timing";

it("computes a readable breakdown within each clock, omitting unavailable stages", () => {
  expect(startupBreakdown({ socket_open: 0, prepare_start: 10, upstream_1_start: 50,
    upstream_1_open: 1500, upstream_1_configured_sent: 1505, configured: 2000 },
    { marks: { teardown_done: 20, socket_start: 20, socket_open: 200, ready: 2400,
      player_start: 2400, player_ready: 2500, mic_start: 2500, permission_granted: 3000,
      mic_ready: 3300, live: 3300 }, outcome: "connected" })).toEqual({
    server: { init_wait: 10, preparation: 40, upstream_1_handshake: 1450, configuration: 495 },
    client: { previous_teardown: 20, browser_ws: 180, ready_wait: 2200,
      player: 100, mic_permission: 500, mic_setup: 300, total: 3300 },
  });
  expect(startupBreakdown({}, null)).toEqual({ server: {}, client: {} });
});

it("records bounded monotonic first-occurrence milestones without wall-clock subtraction", () => {
  let now = 100;
  const clock = new ConnectionClock(() => now);
  now = 112.6;
  clock.mark("socket_open");
  now = 999;
  clock.mark("socket_open");
  expect(clock.snapshot()).toEqual({ socket_open: 13 });
  now = Infinity;
  clock.mark("live");
  expect(clock.snapshot()).toEqual({ socket_open: 13 });
});

it("accepts only fixed numeric client milestones and fixed outcomes", () => {
  expect(parseClientTiming({ marks: { ready: 100, live: 150 }, outcome: "connected" })).toEqual({ marks: { ready: 100, live: 150 }, outcome: "connected" });
  for (const input of [
    { marks: { token: 1 } }, { marks: { ready: "secret" } },
    { marks: { ready: -1 } }, { marks: { ready: Infinity } },
    { marks: { ready: 3600001 } }, { marks: { ready: 1.5 } },
    { marks: {}, outcome: "secret" }, { marks: {}, outcome: { toString: null } },
    { marks: {}, text: "conversation" },
    null, { marks: [] },
  ]) expect(parseClientTiming(input)).toBeNull();
});
