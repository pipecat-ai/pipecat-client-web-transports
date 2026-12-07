/**
 * Characterization tests for DailyTransport.sendReadyMessage(): client-ready
 * waits for the bot's first track, but no longer than 20 seconds, and
 * a session that ends while it waits settles the wait without sending it.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  createFakeDailyCallObject,
  type FakeDailyCallObject,
} from "../helpers/fakeDaily";
import { buildSpyCallbacks, wireTransport } from "../helpers/observeTransport";

let currentFakeDaily: FakeDailyCallObject | null = null;

vi.mock("@daily-co/daily-js", () => ({
  default: {
    createCallObject: () => currentFakeDaily,
  },
}));

const { DailyTransport } = await import("@pipecat-ai/daily-transport");

type Handler = (ev?: unknown) => void;

/** Make the fake's on/off keep real listeners, so tests can emit events. */
function withEvents(fake: FakeDailyCallObject) {
  const handlers: Record<string, Handler[]> = {};
  fake.on.mockImplementation((event: string, cb: Handler) => {
    (handlers[event] ||= []).push(cb);
    return fake;
  });
  fake.off.mockImplementation((event: string, cb: Handler) => {
    handlers[event] = (handlers[event] || []).filter((h) => h !== cb);
    return fake;
  });
  return {
    emit: (event: string, ev?: unknown) =>
      [...(handlers[event] || [])].forEach((h) => h(ev)),
    count: (event: string) => (handlers[event] || []).length,
  };
}

const botTrackStarted = {
  action: "track-started",
  participant: { local: false, session_id: "bot-1" },
  track: { kind: "audio" },
};

describe("DailyTransport.sendReadyMessage() — bounded wait for the bot's media", () => {
  let fakeDaily: FakeDailyCallObject;
  let events: ReturnType<typeof withEvents>;

  function createTransport() {
    const transport = new DailyTransport();
    const { callbacks, recorder, spies } = buildSpyCallbacks();
    wireTransport(transport, callbacks);
    fakeDaily.setJoined(true);
    recorder.states.length = 0;
    return { transport, recorder, spies };
  }

  const sentClientReady = () =>
    fakeDaily.sendAppMessage.mock.calls.filter(
      ([msg]) => (msg as { type: string }).type === "client-ready"
    ).length;

  beforeEach(() => {
    vi.useFakeTimers();
    fakeDaily = createFakeDailyCallObject();
    currentFakeDaily = fakeDaily;
    events = withEvents(fakeDaily);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("sends client-ready as soon as the bot's track starts", async () => {
    const { transport, recorder } = createTransport();
    const listeners = events.count("track-started");

    const ready = transport.sendReadyMessage();
    events.emit("track-started", botTrackStarted);
    await ready;
    await vi.advanceTimersByTimeAsync(20_000);

    expect(recorder.states).toEqual(["ready"]);
    expect(sentClientReady()).toBe(1);
    expect(events.count("track-started")).toBe(listeners);
  });

  test("a local track starting doesn't count", async () => {
    const { transport, recorder } = createTransport();

    void transport.sendReadyMessage();
    events.emit("track-started", {
      ...botTrackStarted,
      participant: { local: true },
    });
    await vi.advanceTimersByTimeAsync(19_999);

    expect(recorder.states).toEqual([]);
    expect(sentClientReady()).toBe(0);
  });

  test("sends client-ready anyway after 20s when the bot publishes nothing", async () => {
    const { transport, recorder } = createTransport();
    const listeners = events.count("track-started");

    const ready = transport.sendReadyMessage();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(recorder.states).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await ready;

    expect(recorder.states).toEqual(["ready"]);
    expect(sentClientReady()).toBe(1);
    // The waiting listener is gone, so a later track doesn't send it again.
    expect(events.count("track-started")).toBe(listeners);
    events.emit("track-started", botTrackStarted);
    expect(sentClientReady()).toBe(1);
  });

  test("_disconnect() while waiting settles it without sending client-ready", async () => {
    const { transport, recorder } = createTransport();
    const listeners = events.count("track-started");

    const ready = transport.sendReadyMessage();
    await transport._disconnect();
    await ready;
    await vi.advanceTimersByTimeAsync(20_000);

    expect(recorder.states).not.toContain("ready");
    expect(sentClientReady()).toBe(0);
    expect(events.count("track-started")).toBe(listeners);
  });

  test.each([
    ["left-meeting", undefined],
    ["error", { errorMsg: "boom" }],
  ])(
    "a %s event while waiting settles it without sending client-ready",
    async (event, ev) => {
      const { transport, recorder } = createTransport();
      const listeners = events.count("track-started");

      const ready = transport.sendReadyMessage();
      events.emit(event, ev);
      await ready;
      await vi.advanceTimersByTimeAsync(20_000);

      expect(recorder.states).not.toContain("ready");
      expect(sentClientReady()).toBe(0);
      expect(events.count("track-started")).toBe(listeners);
    }
  );

  test("a stale wait can't make a later session 'ready'", async () => {
    const { transport, recorder } = createTransport();

    void transport.sendReadyMessage();
    await transport._disconnect();
    fakeDaily.setJoined(true);
    recorder.states.length = 0;
    events.emit("track-started", botTrackStarted);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(recorder.states).toEqual([]);
    expect(sentClientReady()).toBe(0);
  });

  describe("on iOS", () => {
    beforeEach(() => {
      vi.stubGlobal("navigator", {
        ...navigator,
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    test("sends client-ready 500ms after the bot's track starts", async () => {
      const { transport, recorder } = createTransport();

      const ready = transport.sendReadyMessage();
      events.emit("track-started", botTrackStarted);
      await vi.advanceTimersByTimeAsync(499);
      expect(recorder.states).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await ready;

      expect(recorder.states).toEqual(["ready"]);
      expect(sentClientReady()).toBe(1);
    });

    test("a track just before the 20s timeout still gets the full 500ms, and sends client-ready once", async () => {
      const { transport, recorder } = createTransport();

      const ready = transport.sendReadyMessage();
      await vi.advanceTimersByTimeAsync(19_900);
      events.emit("track-started", botTrackStarted);
      await vi.advanceTimersByTimeAsync(499);
      expect(recorder.states).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await ready;
      await vi.advanceTimersByTimeAsync(20_000);

      expect(recorder.states).toEqual(["ready"]);
      expect(sentClientReady()).toBe(1);
    });

    test("_disconnect() during the 500ms delay cancels it", async () => {
      const { transport, recorder } = createTransport();

      const ready = transport.sendReadyMessage();
      events.emit("track-started", botTrackStarted);
      await transport._disconnect();
      await ready;
      await vi.advanceTimersByTimeAsync(20_000);

      expect(recorder.states).not.toContain("ready");
      expect(sentClientReady()).toBe(0);
    });
  });
});
