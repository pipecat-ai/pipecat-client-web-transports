/**
 * Characterization tests for DailyTransport's initDevices() contract.
 *
 * Locks in today's behavior ahead of Plan A step 2. Unlike the DI-friendly
 * transports, DailyTransport instantiates the daily-js call object eagerly in
 * its constructor, so we mock the whole module via vi.mock().
 */

import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  createFakeDailyCallObject,
  type FakeDailyCallObject,
} from "../helpers/fakeDaily";
import { buildSpyCallbacks, wireTransport } from "../helpers/observeTransport";

// Module-scoped handle the mock can refer to. Each test assigns a fresh fake
// before constructing the transport.
let currentFakeDaily: FakeDailyCallObject | null = null;

vi.mock("@daily-co/daily-js", () => ({
  default: {
    createCallObject: () => currentFakeDaily,
  },
}));

// Import AFTER the mock is registered so the module picks up the stub.
const { DailyTransport } = await import("@pipecat-ai/daily-transport");

describe("DailyTransport.initDevices() — characterization", () => {
  let fakeDaily: FakeDailyCallObject;
  let transport: InstanceType<typeof DailyTransport>;

  beforeEach(() => {
    fakeDaily = createFakeDailyCallObject();
    currentFakeDaily = fakeDaily;
    transport = new DailyTransport();
  });

  test("initial state after construction is 'disconnected'", () => {
    expect(transport.state).toBe("disconnected");
  });

  test("happy-path initDevices(): disconnected → initializing → initialized", async () => {
    const { callbacks, recorder } = buildSpyCallbacks();
    wireTransport(transport, callbacks);

    await transport.initDevices();

    expect(fakeDaily.startCameraCallCount).toBe(1);
    expect(transport.state).toBe("initialized");
    expect(recorder.states).toEqual(["initializing", "initialized"]);
  });

  test("initDevices() fans out available-device + selected-device callbacks exactly once", async () => {
    const { callbacks, spies } = buildSpyCallbacks();
    wireTransport(transport, callbacks);

    await transport.initDevices();

    // Available-device lists (even if empty — the callback itself fires).
    expect(spies.onAvailableCamsUpdated).toHaveBeenCalledTimes(1);
    expect(spies.onAvailableMicsUpdated).toHaveBeenCalledTimes(1);
    expect(spies.onAvailableSpeakersUpdated).toHaveBeenCalledTimes(1);
    // Selected-device info derived from startCamera's return value.
    expect(spies.onCamUpdated).toHaveBeenCalledTimes(1);
    expect(spies.onMicUpdated).toHaveBeenCalledTimes(1);
    expect(spies.onSpeakerUpdated).toHaveBeenCalledTimes(1);
  });

  test("a repeated initDevices() leaves the running local media and state alone", async () => {
    // PipecatClient doesn't make repeat calls; this is the transport's own
    // guard.
    const { callbacks, recorder, spies } = buildSpyCallbacks();
    wireTransport(transport, callbacks);

    await transport.initDevices();
    await transport.initDevices();

    expect(fakeDaily.startCameraCallCount).toBe(1);
    expect(transport.state).toBe("initialized");
    expect(recorder.states).toEqual(["initializing", "initialized"]);
    expect(spies.onMicUpdated).toHaveBeenCalledTimes(1);
    expect(spies.onCamUpdated).toHaveBeenCalledTimes(1);
  });

  test("initDevices() after a mute doesn't turn the mic back on or report it on", async () => {
    const { callbacks } = buildSpyCallbacks();
    wireTransport(transport, callbacks);
    await transport.initDevices();
    transport.enableMic(false);

    await transport.initDevices();

    expect(fakeDaily.setLocalAudio).toHaveBeenLastCalledWith(false);
    expect(transport.isMicEnabled).toBe(false);
  });

  test("initDevices() once joined doesn't call startCamera or change the state", async () => {
    const { callbacks, recorder } = buildSpyCallbacks();
    wireTransport(transport, callbacks);
    fakeDaily.setJoined(true);

    await transport.initDevices();

    expect(fakeDaily.startCamera).not.toHaveBeenCalled();
    expect(recorder.states).toEqual([]);
  });

  test("second initDevices() does NOT restart audio observers (partial internal idempotency)", async () => {
    // The audio-level observers are guarded too: they're only started when
    // not already running.
    const { callbacks } = buildSpyCallbacks();
    wireTransport(transport, callbacks);

    await transport.initDevices();

    // First call sees both observers as not running and starts them. Flip
    // the fakes so the second call sees "already running".
    fakeDaily.isLocalAudioLevelObserverRunning.mockReturnValue(true);
    fakeDaily.isRemoteParticipantsAudioLevelObserverRunning.mockReturnValue(
      true
    );

    await transport.initDevices();

    expect(fakeDaily.startLocalAudioLevelObserver).toHaveBeenCalledTimes(1);
    expect(
      fakeDaily.startRemoteParticipantsAudioLevelObserver
    ).toHaveBeenCalledTimes(1);
  });

  test.each([
    [
      { enableMic: true, enableCam: false },
      { startAudioOff: false, startVideoOff: true },
    ],
    [
      { enableMic: false, enableCam: false },
      { startAudioOff: true, startVideoOff: true },
    ],
    [
      { enableMic: true, enableCam: true },
      { startAudioOff: false, startVideoOff: false },
    ],
    [
      { enableMic: false, enableCam: true },
      { startAudioOff: true, startVideoOff: false },
    ],
  ])(
    "initialize(%j) propagates enableMic/enableCam to startCamera as %j",
    async (opts, expectedCallArg) => {
      const { callbacks } = buildSpyCallbacks();
      wireTransport(transport, callbacks, opts);

      await transport.initDevices();

      expect(fakeDaily.startCamera).toHaveBeenCalledTimes(1);
      expect(fakeDaily.startCamera).toHaveBeenCalledWith(
        expect.objectContaining(expectedCallArg)
      );
    }
  );

  test("initDevices() rejection propagates and leaves state at 'initializing'", async () => {
    fakeDaily.startCameraShouldThrow = new Error("permission denied");
    const { callbacks, recorder } = buildSpyCallbacks();
    wireTransport(transport, callbacks);

    await expect(transport.initDevices()).rejects.toThrow("permission denied");
    expect(transport.state).toBe("initializing");
    expect(recorder.states).toEqual(["initializing"]);
  });
});

/** Give the browser a getDisplayMedia, or take it away, for one test. */
function withScreenShareSupport(supported: boolean, run: () => void) {
  vi.stubGlobal("navigator", {
    ...navigator,
    mediaDevices: {
      ...(navigator.mediaDevices ?? {}),
      getDisplayMedia: supported ? vi.fn() : undefined,
    },
  });
  try {
    run();
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("DailyTransport.mediaSupport", () => {
  beforeEach(() => {
    currentFakeDaily = createFakeDailyCallObject();
  });

  test("carries every kind of media where the browser can share a screen", () => {
    withScreenShareSupport(true, () => {
      expect(new DailyTransport().mediaSupport).toEqual({
        mic: true,
        cam: true,
        screenShare: true,
        botAudio: true,
        botVideo: true,
      });
    });
  });

  test("rules out screen share where the browser can't share a screen", () => {
    withScreenShareSupport(false, () => {
      expect(new DailyTransport().mediaSupport.screenShare).toBe(false);
    });
  });
});

describe("DailyTransport aboutClient", () => {
  const entries = (n: number) =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [`key_${i}`, `value_${i}`])
    );

  beforeEach(() => {
    currentFakeDaily = createFakeDailyCallObject();
  });

  test("joins with the app's entries plus the Pipecat library and version", async () => {
    const fakeDaily = currentFakeDaily!;
    const transport = new DailyTransport({ aboutClient: entries(8) });
    transport.aboutClient = {
      library: "@pipecat-ai/client-react",
      library_version: "1.2.3",
      platform: "macOS",
    };

    await transport.connect({ url: "https://example.daily.co/room" });

    expect(fakeDaily.join.mock.calls[0][0].aboutClient).toEqual({
      ...entries(8),
      pipecat_library: "@pipecat-ai/client-react",
      pipecat_library_version: "1.2.3",
    });
  });

  test("throws at construction when the app passes more than 8 entries", () => {
    expect(() => new DailyTransport({ aboutClient: entries(9) })).toThrow(
      /up to 8 entries/
    );
  });

  test("rejects connect() when its params carry more than 8 entries", async () => {
    const fakeDaily = currentFakeDaily!;
    const transport = new DailyTransport();

    // Transport.connect() throws synchronously on invalid params;
    // PipecatClient awaits it, so the app sees a rejection either way.
    await expect(
      (async () =>
        transport.connect({
          url: "https://example.daily.co/room",
          aboutClient: entries(9),
        }))()
    ).rejects.toThrow(/up to 8 entries/);
    expect(fakeDaily.join).not.toHaveBeenCalled();
  });

  test("throws on a key Daily wouldn't accept", () => {
    expect(
      () => new DailyTransport({ aboutClient: { "Bad Key": "value" } })
    ).toThrow(/up to 8 entries/);
  });
});
