/*
 * Copyright (c) 2024-2026, Daily
 *
 * SPDX-License-Identifier: BSD-2-Clause
 */

import * as Json from "@moq/json";
import * as Moq from "@moq/net";
import * as Publish from "@moq/publish";
import { Effect, Signal } from "@moq/signals";
import * as Watch from "@moq/watch";
import {
  DeviceError,
  type DeviceErrorType,
  type MediaSupport,
  type PipecatClientOptions,
  type RTVIEventCallbacks,
  RTVIMessage,
  RTVIError,
  Transport,
  type Tracks,
  type TransportState,
  UnsupportedFeatureError,
} from "@pipecat-ai/client-js";

const DEFAULT_NAMESPACE = "pipecat";
const DEFAULT_CLIENT_ID = "client0";
const DEFAULT_BOT_ID = "bot0";
const DEFAULT_TRANSCRIPT_TRACK = "transcript.json.z";
// Track name for the client's mic audio rendition inside its broadcast's
// catalog. The bot discovers the client's audio track by reading the
// catalog, so the exact name is internal — it just has to be a valid
// hang audio rendition path.
const CLIENT_AUDIO_TRACK = "audio/data";
// Bounded jitter buffer on the audio decoder. Lower = more interactive
// but more drops on bad networks. Matches the bot's audio_in_max_latency_ms
// in spirit (each side enforces its own deadline).
const DEFAULT_AUDIO_LATENCY_MS = 80;
// Latency ceiling for buffered TTS playback (ms). A finite cap (vs
// uncapped) because the player's group/jitter buffer needs a concrete
// maximum span to retain before dropping. The bot paces its writes a
// little under this (~25s, see the Python transport's
// `audio_out_max_buffer_ms`) so the producer self-limits below this drop
// ceiling and the player never actually has to drop.
const DEFAULT_AUDIO_BUFFER_MAX_MS = 30 * 1000;
// Sample rate we pin on the publish-side Opus encoder. Opus only supports
// {8, 12, 16, 24, 48} kHz; 48 kHz is the upstream default and what most
// browsers report as the mic's native rate. The bot reads this from our
// catalog and resamples to its `audio_in_sample_rate` after decode, so we
// don't need to match it exactly — but pinning it keeps the catalog
// unambiguous.
const DEFAULT_AUDIO_SAMPLE_RATE = 48000;
// Give-up window for reaching the relay (ms); see `relayRetryTimeoutMs`.
const DEFAULT_RELAY_RETRY_TIMEOUT_MS = 60_000;
// How long one attempt to reach the relay may take before it is abandoned
// and dialed again (ms), doubling for each one that runs out until the
// relay is reached, up to the max. See `_boundRelayAttempts`.
const RELAY_ATTEMPT_TIMEOUT_MS = 5_000;
const RELAY_ATTEMPT_TIMEOUT_MAX_MS = 20_000;
// How long a session must hold before the relay counts as reached (ms), so
// a relay that accepts and drops every session stays one outage. `@moq/net`
// judges a healthy session by its initial backoff, 1 s, the same way.
const RELAY_HELD_MS = 1_000;
// The longest delay `setTimeout` takes (ms); a longer one fires at once.
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * A transcript record as it travels on the wire: the RTVI message plus
 * the fields a subscriber uses to drop replays.
 *
 * The transcript stream is a single group that a subscriber always reads
 * from its first record, so a reconnect on either side replays the whole
 * log. ``seq`` counts records for the life of the publisher's log and
 * ``epoch`` identifies that log, so a fresh peer starts its own count
 * rather than colliding with the watermark a subscriber kept from the
 * previous one. A record without ``seq`` comes from a peer that predates
 * the fields and is delivered as is.
 */
export type TranscriptRecord = RTVIMessage & { seq?: number; epoch?: string };

/** The last record accepted from a peer, for the epoch it was published in. */
export interface TranscriptWatermark {
  epoch: string | undefined;
  lastSeq: number;
}

/**
 * Return the RTVI message carried by a peer transcript record, or ``null``
 * for a record the watermark shows was already delivered. Advances the
 * watermark; a record from a different epoch starts it over.
 */
export function acceptTranscriptRecord(
  watermark: TranscriptWatermark,
  record: TranscriptRecord,
): RTVIMessage | null {
  const { seq, epoch, ...message } = record;
  if (typeof seq !== "number" || !Number.isInteger(seq)) return record;
  if (epoch !== watermark.epoch) {
    watermark.epoch = epoch;
    watermark.lastSeq = -1;
  }
  if (seq <= watermark.lastSeq) return null;
  watermark.lastSeq = seq;
  return message as RTVIMessage;
}

function newTranscriptEpoch(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Constructor options for the MoQ transport.
 *
 * The browser dials a MOQ peer (relay or bot in serve mode) at
 * ``relayUrl`` and publishes its mic under ``<namespace>/<clientId>``
 * while consuming the bot under ``<namespace>/<botId>``. Audio tracks
 * inside each broadcast are catalog-driven (codec, sample rate, channel
 * count are discovered at connect time), so they aren't pinned here.
 */
export interface MoqTransportOptions {
  /**
   * Full URL of the MOQ peer (e.g. ``https://relay.example.com:4080/moq``).
   * WebTransport (HTTPS/HTTP3); @moq/net races WebSocket as a fallback
   * if WebTransport isn't reachable.
   */
  relayUrl: string;

  /**
   * Pinned cert hashes for self-signed dev setups. Same shape as the
   * native WebTransport ``serverCertificateHashes`` option.
   */
  serverCertificateHashes?: WebTransportHash[];

  /**
   * This client's participant id. Combined with ``namespace`` it forms
   * the broadcast path the client publishes under: ``<namespace>/<clientId>``.
   */
  clientId?: string;

  /**
   * The peer (bot) participant id to consume. Subscriptions target
   * ``<namespace>/<botId>``; track names come from the bot's catalog.
   */
  botId?: string;

  /**
   * Top-level namespace (analogous to a room name). Defaults to ``"pipecat"``.
   */
  namespace?: string;

  /**
   * Track name for RTVI server→client messages (transcripts, bot-ready,
   * speech events, etc.). The client subscribes at
   * ``<namespace>/<botId>/<transcriptTrack>``. Defaults to
   * ``"transcript.json.z"``.
   *
   * Stays pinned because the transcript is a ``@moq/json`` stream track
   * (an ordered, lossless append-log, wire-compatible with the bot's Rust
   * ``moq_json::stream``), not a catalog rendition — the catalog only
   * describes media tracks (audio/video). The ``.z`` suffix marks that the
   * stream is compressed.
   */
  transcriptTrack?: string;

  /**
   * Latency floor (ms) — the jitter buffer the player keeps before
   * playback. Lower = more interactive, more drops; higher = smoother,
   * more glass-to-glass delay. Maps to the ``@moq/watch`` ``Sync.delay``.
   */
  audioLatencyMs?: number;

  /**
   * Latency ceiling for buffered playback (the ``@moq/watch`` ``Sync.buffer``
   * lookahead window).
   *
   * The bot writes TTS audio faster than real-time with future-dated
   * timestamps; the player buffers it and plays at the encoded pace
   * instead of skipping ahead. This sets how much it's allowed to
   * build up before re-anchoring:
   *
   * - a number (default: 30 s) — cap the buffer at that many ms. The
   *   player retains up to this much faster-than-real-time audio before
   *   dropping; an interruption (``user-started-speaking``) flushes early
   *   via ``reset()``. The bot paces a little under this so it never
   *   actually overruns the cap.
   * - ``"real-time"`` — collapse the buffer (minimize latency, the old
   *   skip-ahead behavior; only useful with a live, real-time publisher).
   */
  audioBufferMaxMs?: number | "real-time";

  /**
   * Sample rate (Hz) the client publishes its mic audio at. Must be one
   * of Opus's supported rates: 8000, 12000, 16000, 24000, or 48000.
   * Defaults to ``48000`` to match the typical browser mic rate.
   *
   * The bot reads this from the client's catalog and resamples to its
   * own ``audio_in_sample_rate`` after Opus decode, so exact agreement
   * isn't required — pinning a known value just keeps the catalog
   * unambiguous.
   *
   * Bot-side playback sample rate isn't an option here: ``MoqTransport``
   * reads whatever the bot advertises in its catalog and configures its
   * playback ``AudioContext`` accordingly.
   */
  audioSampleRate?: number;

  /**
   * How long (ms) the transport keeps trying to reach the relay before
   * giving up, which reports a fatal error and ends the session. It bounds
   * the first connection as well as each reconnect after the relay is lost.
   * Finite and positive; defaults to ``60000``. The loop retries with backoff,
   * and the window starts again once a session to the relay has held.
   *
   * A layer-4 load balancer can keep sending some new connections to a
   * relay that has just died, until it takes the relay out of rotation, so
   * the window has to outlast that. Each attempt also has its own, shorter
   * deadline, so one sent to the dead relay is abandoned and dialed again.
   * 60 s also matches how long a pipecat bot's transport waits for a missing
   * peer.
   */
  relayRetryTimeoutMs?: number;
}

interface ResolvedOptions {
  relayUrl: string;
  serverCertificateHashes?: WebTransportHash[];
  clientId: string;
  botId: string;
  namespace: string;
  transcriptTrack: string;
  audioLatencyMs: number;
  audioBufferMaxMs: number | "real-time";
  audioSampleRate: number;
  relayRetryTimeoutMs: number;
}

/** The DeviceErrorType for a getUserMedia failure. */
function deviceErrorType(error: Error): DeviceErrorType {
  switch (error.name) {
    case "NotAllowedError":
      return "permissions";
    case "NotFoundError":
      return "not-found";
    case "NotReadableError":
      return "in-use";
    case "OverconstrainedError":
      return "constraints";
    default:
      return "unknown";
  }
}

function applyDefaults(opts: MoqTransportOptions): ResolvedOptions {
  const relayRetryTimeoutMs = opts.relayRetryTimeoutMs ?? DEFAULT_RELAY_RETRY_TIMEOUT_MS;
  // @moq/net reads a window of zero (or less) as "retry forever", which
  // would leave a page reconnecting silently with nothing to end it.
  if (!Number.isFinite(relayRetryTimeoutMs) || relayRetryTimeoutMs <= 0) {
    throw new RTVIError("MoqTransport `relayRetryTimeoutMs` must be a finite, positive number of milliseconds");
  }
  return {
    relayUrl: opts.relayUrl,
    serverCertificateHashes: opts.serverCertificateHashes,
    clientId: opts.clientId ?? DEFAULT_CLIENT_ID,
    botId: opts.botId ?? DEFAULT_BOT_ID,
    namespace: opts.namespace ?? DEFAULT_NAMESPACE,
    transcriptTrack: opts.transcriptTrack ?? DEFAULT_TRANSCRIPT_TRACK,
    audioLatencyMs: opts.audioLatencyMs ?? DEFAULT_AUDIO_LATENCY_MS,
    audioBufferMaxMs: opts.audioBufferMaxMs ?? DEFAULT_AUDIO_BUFFER_MAX_MS,
    audioSampleRate: opts.audioSampleRate ?? DEFAULT_AUDIO_SAMPLE_RATE,
    relayRetryTimeoutMs,
  };
}

/**
 * Shape of the bot's `/start` response when it's running the MoQ transport
 * (``pipecat.transports.moq.transport``). The bot nests its config under
 * ``moq`` so a single `/start` endpoint can serve multiple transport types
 * — apps pass this straight to ``PipecatClient.connect()`` with no
 * transport-specific glue on the app side.
 */
interface MoqStartResponse {
  moq?: {
    relayUrl: string;
    certHash: string | null;
    namespace: string;
    clientId: string;
    botId: string;
    transcriptTrack: string;
  };
}

function isMoqStartResponse(value: object): value is MoqStartResponse {
  return "moq" in value;
}

/** Decode the bot's base64 SHA-256 cert hash into the ArrayBuffer shape
 *  ``WebTransport.serverCertificateHashes`` expects. */
function decodeCertHash(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

// The relay connection status union (`@moq/net` `Connection.status`).
type RelayStatus = "connecting" | "connected" | "disconnected";

/**
 * ``MoqTransport`` — Pipecat Client SDK transport plugin for Media-over-QUIC.
 *
 * Built on the official ``moq`` library family (0.4/0.5):
 *
 * - ``@moq/net`` for connection management. ``Moq.Connection`` is a
 *   reconnecting, shareable session handle that races WebTransport +
 *   WebSocket and auto-reconnects on drops. Broadcasts are published and
 *   consumed through an ``Origin`` table (``connection.origin``) rather
 *   than through the live session object.
 * - ``@moq/publish`` for mic capture and Opus encoding:
 *   ``Publish.Source.Microphone`` owns getUserMedia, ``Publish.Audio.Capture``
 *   pumps PCM, and ``Publish.Audio.Encoder`` registers the audio rendition
 *   on a ``Publish.Broadcast``.
 * - ``@moq/watch`` for bot audio playback: ``Watch.Broadcast`` discovers
 *   the catalog, ``Watch.Audio.Source`` picks a rendition, and
 *   ``Watch.Audio.Decoder`` + ``Watch.Audio.Emitter`` drive an
 *   ``AudioWorklet`` with a ring buffer (loss-tolerant, low-latency).
 * - ``@moq/json`` for the transcript tracks — the ``Stream`` mode: an
 *   ordered, lossless append-log (wire-compatible with the bot's Rust
 *   ``moq_json::stream``), so no RTVI event is dropped. Not the snapshot
 *   mode, which collapses to the latest value.
 * - ``@moq/signals`` for reactive plumbing.
 *
 * Two transcript tracks flow in opposite directions, both named
 * ``transcript.json.z`` (or whatever the shared ``transcriptTrack`` option
 * is set to) on their respective broadcasts:
 *
 * - Bot → client: bot publishes RTVI events (``bot-output``,
 *   ``bot-transcription``, ``bot-started-speaking``, ``metrics``, …);
 *   client subscribes and delivers to ``PipecatClient`` via ``_onMessage``.
 * - Client → bot: ``sendMessage`` writes each RTVI message on the client's
 *   own transcript track; the bot's Python transport
 *   (``pipecat.transports.moq.transport``) subscribes and dispatches them
 *   through ``RTVIProcessor`` the same way any other transport does. This
 *   is what carries ``client-ready`` for protocol-version negotiation,
 *   typed text input, function-call results, and any other client→server
 *   RTVI traffic.
 *
 * Records on both tracks carry ``seq`` and ``epoch`` (see
 * :type:`TranscriptRecord`): each side numbers what it sends and drops
 * what it has already received, so a reconnect on either side, which
 * replays the whole log, does not redeliver messages such as
 * ``client-ready``.
 *
 * Each side appends a ``session-ending`` marker to its transcript before
 * it leaves. The bot's tracks ending after the marker is a hangup; ending
 * without it may be a failed relay between the peers, which looks the
 * same on the wire — the origin-held request stays open, so a bot that
 * redials and republishes re-resolves it and the subscriptions re-attach.
 */
export class MoqTransport extends Transport {
  public static SERVICE_NAME = "moq-transport";

  // Resolved options (defaults applied), captured at construction time
  // and overridden by `_validateConnectionParams` at connect time.
  private _moqOptions: ResolvedOptions;

  // Connection + reactive root. The connection's shared `origin` is
  // bidirectional: the client's broadcast is published into it (and
  // announced to the relay) and the bot's broadcast is consumed from it.
  private _connection: Moq.Connection | null = null;
  private _signals: Effect | null = null;

  // Publish side (mic → bot).
  private _publishBroadcast: Publish.Broadcast | null = null;
  // The Microphone owns getUserMedia and device selection. It's held in a
  // signal so the publish pipeline follows a replacement (see enableMic()).
  private _microphone = new Signal<Publish.Source.Microphone | undefined>(
    undefined,
  );
  // Effects that mirror the current Microphone's outputs (local track,
  // selected and available mics, capture errors) into the RTVI callbacks.
  private _micSignals: Effect | null = null;
  // What we last told the app, so the callbacks fire only on a change.
  private _lastReportedMicTrack?: MediaStreamTrack;
  private _lastReportedMicId?: string;
  private _capture: Publish.Audio.Capture | null = null;
  private _encoder: Publish.Audio.Encoder | null = null;
  // The reactive audio capture source, derived from the mic's `Media`
  // output (its `.audio` member). Fed to `Publish.Audio.Capture`.
  private _micAudioSource = new Signal<Publish.Audio.Source | undefined>(
    undefined,
  );
  // RTVI JSON side-channel from client → bot, symmetric with the bot's
  // outbound `transcript` track. Published as a lossless `@moq/json`
  // append-stream (compression on) on a statically-inserted track: moq's
  // group cache replays the whole log to a bot that subscribes late, so a
  // single Producer serves every subscriber. `sendMessage` appends each
  // RTVI message; the bot's `_forward_peer_transcript` on the Python side
  // drains it.
  private _transcriptOut: Json.Stream.Producer<TranscriptRecord> | null = null;
  private _transcriptLog: TranscriptRecord[] | null = null;
  // Identifies this connection's log to the bot's replay check; each
  // record's `seq` is its index in `_transcriptLog`.
  private _transcriptEpoch: string | null = null;
  // Last record accepted from the bot. Kept across the bot's re-announces
  // within one connection, since each re-subscribe replays its whole log.
  private _peerWatermark: TranscriptWatermark = { epoch: undefined, lastSeq: -1 };
  // Connection's enabled signal (the connection auto-reconnects on drops).
  private _reloadEnabled: Signal<boolean> | null = null;
  private _micEnabled = new Signal(true);
  private _micConstraints = new Signal<MediaTrackConstraints | undefined>(
    undefined,
  );
  private _preferredMicId = new Signal<string | undefined>(undefined);
  // Encoder sample rate is wired into the catalog the bot reads. We
  // expose this as a Signal so `_connect` can update it from the resolved
  // options at connect time.
  private _audioSampleRate = new Signal<number | undefined>(undefined);

  // Watch side (bot → playback). Buffered playback via @moq/watch:
  // Broadcast -> Audio.Source -> Decoder -> Emitter, with `Sync.buffer`
  // letting faster-than-real-time TTS build up instead of the player
  // skipping ahead, and `reset()` flushing the buffer on interruption.
  private _watchBroadcast: Watch.Broadcast | null = null;
  private _sync: Watch.Sync | null = null;
  private _audioSource: Watch.Audio.Source | null = null;
  private _audioDecoder: Watch.Audio.Decoder | null = null;
  private _audioEmitter: Watch.Audio.Emitter | null = null;

  // Synthesized `MediaStreamTrack` for the bot, so `tracks().bot.audio`
  // returns something a `<audio>` element / visualizer can consume.
  // Tapped off `Watch.Audio.Decoder.out.root` (an `AudioNode`) into a
  // `MediaStreamAudioDestinationNode`.
  private _botAudioTrack: MediaStreamTrack | undefined;

  // Transport lifecycle state. Mirrored to `_callbacks.onTransportStateChanged`.
  declare protected _state: TransportState;

  // Whether `sendReadyMessage` has taken this session to `ready`. From then
  // on the relay status no longer drives the state (see `_onRelayStatus`).
  private _wasReady = false;

  // Settles a pending `_waitForBotAudio`.
  private _endBotAudioWait: (() => void) | null = null;

  constructor(options: MoqTransportOptions) {
    super();
    this._moqOptions = applyDefaults(options);
    this._state = "disconnected";
  }

  // --------------------------------------------------------------------
  // Lifecycle
  // --------------------------------------------------------------------

  initialize(
    options: PipecatClientOptions,
    messageHandler: (ev: RTVIMessage) => void,
  ): void {
    this._options = options;
    this._callbacks = options.callbacks ?? ({} as RTVIEventCallbacks);
    this._onMessage = messageHandler;
    this._micEnabled.set(options.enableMic ?? true);
    this.state = "initialized";
  }

  // Start the Microphone by the enableMic flag, so the mic is live (and the
  // device labels available for a picker) before the user clicks Connect.
  // Real capture constraints (incl. sample rate) get applied in `_connect`
  // once we have the resolved options.
  async initDevices(): Promise<void> {
    // PipecatClient only initializes the devices before anything has started
    // them in this session, so this shouldn't happen. If it does, leave the
    // running mic as it is.
    if (!this._microphone.peek()) {
      this._micEnabled.set(this._options.enableMic ?? true);
      this._startMicrophone();
    }
    this._callbacks.onAvailableMicsUpdated?.(await this.getAllMics());
  }

  // Replace the Microphone (closing any current one) with a fresh one, which
  // captures right away while the mic is enabled.
  private _startMicrophone(): void {
    this._micSignals?.close();
    this._microphone.peek()?.close();
    const microphone = new Publish.Source.Microphone({
      enabled: this._micEnabled,
      constraints: this._micConstraints,
      device: { preferred: this._preferredMicId },
    });
    this._microphone.set(microphone);

    // Report the Microphone's outputs through the RTVI callbacks, the way
    // the other transports do.
    const signals = new Effect();
    this._micSignals = signals;
    signals.run((eff) => {
      const mics = eff.get(microphone.device.out.available);
      if (mics) this._callbacks.onAvailableMicsUpdated?.(mics);
    });
    signals.run((eff) => {
      const id = eff.get(microphone.device.out.active);
      const mics = eff.get(microphone.device.out.available);
      const mic = id ? mics?.find((d) => d.deviceId === id) : undefined;
      if (!mic || mic.deviceId === this._lastReportedMicId) return;
      this._lastReportedMicId = mic.deviceId;
      this._callbacks.onMicUpdated?.(mic);
    });
    signals.run((eff) => {
      this._reportMicTrack(
        this._audioSourceTrack(eff.get(microphone.out.source)?.audio),
      );
    });
    // Nothing else in the stack reports a failed capture (e.g. a blocked
    // mic): the Microphone just stops trying until permission changes.
    signals.run((eff) => {
      const error = eff.get(microphone.out.error);
      if (!error) return;
      this._callbacks.onDeviceError?.(
        new DeviceError(["mic"], deviceErrorType(error), error.message),
      );
    });
  }

  // Close the Microphone and mark the mic off. The track the app was told
  // about goes with it.
  private _closeMicrophone(): void {
    try {
      this._micSignals?.close();
      this._microphone.peek()?.close();
    } finally {
      this._micSignals = null;
      this._microphone.set(undefined);
      this._micEnabled.set(false);
      this._reportMicTrack(undefined);
      this._lastReportedMicId = undefined;
    }
  }

  private _reportMicTrack(track: MediaStreamTrack | undefined): void {
    if (track === this._lastReportedMicTrack) return;
    const participant = { id: "local", name: "", local: true };
    if (this._lastReportedMicTrack) {
      this._callbacks.onTrackStopped?.(this._lastReportedMicTrack, participant);
    }
    if (track) this._callbacks.onTrackStarted?.(track, participant);
    this._lastReportedMicTrack = track;
  }

  _validateConnectionParams(connectParams?: unknown): MoqTransportOptions {
    if (connectParams === undefined || connectParams === null) {
      return this._optionsAsInput();
    }
    if (typeof connectParams !== "object") {
      throw new RTVIError("MoqTransport connect params must be an object");
    }
    // The bot's `/start` response is `{ moq: {...} }`, not already-shaped
    // `MoqTransportOptions` — unwrap and decode it here so apps can pass
    // the raw response straight through with no transport-specific glue.
    if (isMoqStartResponse(connectParams)) {
      const { moq } = connectParams;
      if (!moq) {
        throw new RTVIError(
          "MoqTransport connect params did not include `moq` config (server may not be running with `-t moq`)",
        );
      }
      return {
        ...this._optionsAsInput(),
        relayUrl: moq.relayUrl,
        clientId: moq.clientId,
        botId: moq.botId,
        namespace: moq.namespace,
        transcriptTrack: moq.transcriptTrack,
        serverCertificateHashes: moq.certHash
          ? [{ algorithm: "sha-256", value: decodeCertHash(moq.certHash) }]
          : undefined,
      };
    }
    return { ...this._optionsAsInput(), ...(connectParams as Partial<MoqTransportOptions>) };
  }

  /** Return the resolved options re-shaped to the public input type
   *  (used when merging with connect-time params). */
  private _optionsAsInput(): MoqTransportOptions {
    return { ...this._moqOptions };
  }

  async _connect(connectParams?: MoqTransportOptions): Promise<void> {
    const merged = connectParams
      ? { ...this._moqOptions, ...applyDefaults({ ...this._moqOptions, ...connectParams }) }
      : this._moqOptions;
    if (!merged.relayUrl) {
      throw new RTVIError("MoqTransport requires `relayUrl`");
    }
    this._moqOptions = merged;

    this._wasReady = false;
    this.state = "connecting";

    let url: URL;
    try {
      url = new URL(merged.relayUrl);
    } catch (err) {
      this.state = "error";
      throw new RTVIError(
        `MoqTransport invalid relayUrl ${JSON.stringify(merged.relayUrl)}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    // @moq/net narrows `algorithm` to the literal `"sha-256"`, while
    // the browser's `WebTransportHash` types it as `string`. Cast at
    // the boundary; SHA-256 is the only algorithm WebTransport accepts.
    const webtransport = merged.serverCertificateHashes
      ? {
          serverCertificateHashes: merged.serverCertificateHashes.flatMap(
            (h) =>
              h.value ? [{ algorithm: "sha-256" as const, value: h.value }] : [],
          ),
        }
      : undefined;

    // The connection is a reconnecting, shareable handle. Its `origin` is a
    // single bidirectional table: a broadcast published into it is announced
    // to the relay, and the peer's announced broadcasts are consumed from it.
    // Both the publish broadcast and the watch/transcript consumers read
    // `connection.origin`, so it spans reconnects.
    this._reloadEnabled = new Signal(true);
    // `share: false` gets a private reconnect loop, which honors a pinned
    // certificate (`webtransport`) and `delay`. `delay.timeout` bounds the
    // retry window: a relay down that long surfaces on `connection.error`
    // and the give-up watch below. The transport adds a deadline per attempt,
    // and keeps the window itself once one is abandoned
    // (`_boundRelayAttempts`).
    this._connection = new Moq.Connection({
      enabled: this._reloadEnabled,
      url: new Signal(url),
      webtransport,
      share: false,
      delay: { timeout: merged.relayRetryTimeoutMs as Moq.Time.Milli },
    });
    const connection = this._connection;

    // One reactive root for status mirroring and the give-up watch.
    // Publish/Watch are self-driving via their own internal effects.
    this._signals = new Effect();
    this._signals.run((eff) => {
      this._onRelayStatus(eff.get(connection.status));
    });
    // `connection.error` is set once the connection stops retrying the
    // current URL (auth rejection, or the retry window expired). That is
    // the "gave up reconnecting" signal that old `reload.closed` carried.
    this._signals.run((eff) => {
      const err = eff.get(connection.error);
      if (err) this._onRelayGaveUp(connection, err);
    });
    this._boundRelayAttempts(connection, merged.relayRetryTimeoutMs);

    const ourPath = Moq.Path.from(merged.namespace, merged.clientId);
    const botPath = Moq.Path.from(merged.namespace, merged.botId);

    // ----------------------------------------------------------------
    // Publish — Microphone owns getUserMedia and device selection and
    // produces a reactive `Media` output; we take its `.audio` source and
    // feed it to Audio.Capture, which Audio.Encoder reads to produce the
    // `audio/data` rendition on Publish.Broadcast. Constraints
    // (channelCount:1, sampleRate) and preferred deviceId flow through the
    // signals we hold references to, so updateMic() re-routes audio without
    // re-creating the broadcast. The encoder's sampleRate Signal pins what
    // the catalog advertises.
    // ----------------------------------------------------------------
    this._micConstraints.set({
      channelCount: { exact: 1 },
      sampleRate: { ideal: merged.audioSampleRate },
      echoCancellation: true,
      noiseSuppression: true,
    });
    this._audioSampleRate.set(merged.audioSampleRate);

    // Keep the mic as initDevices() / enableMic() left it; start one only if
    // nothing has.
    if (!this._microphone.peek()) this._startMicrophone();

    // Derive the audio capture source from the mic's `Media` output.
    this._signals.run((eff) => {
      const microphone = eff.get(this._microphone);
      this._micAudioSource.set(
        microphone ? eff.get(microphone.out.source)?.audio : undefined,
      );
    });

    // The broadcast is bound to the connection's shared origin, which
    // announces it to the relay. Its catalog is populated by the encoder.
    this._publishBroadcast = new Publish.Broadcast({
      origin: connection.origin,
      enabled: new Signal(true),
      name: new Signal(ourPath),
    });

    this._capture = new Publish.Audio.Capture({
      source: this._micAudioSource,
      enabled: this._micEnabled,
      sampleRate: this._audioSampleRate,
      channelCount: new Signal<number | undefined>(1),
    });
    this._encoder = new Publish.Audio.Encoder(CLIENT_AUDIO_TRACK, {
      enabled: this._micEnabled,
      broadcast: new Signal<Publish.Broadcast | undefined>(this._publishBroadcast),
      capture: new Signal<Publish.Audio.Capture | undefined>(this._capture),
      bandwidth: new Signal(undefined),
      codec: "opus",
    });

    // Client-side transcript: `sendMessage` appends each RTVI message to a
    // lossless JSON append-stream on a statically-inserted track. moq's
    // group cache replays the whole group to a bot that subscribes late,
    // so one Producer serves every subscriber — no per-subscription
    // fan-out. The track lives on the broadcast's net-level producer
    // (`broadcast.net`), which appears once the origin has a session; we
    // create it in an effect and replay any messages queued before then.
    // The bot subscribes to this track by its name — same convention as
    // the bot's own transcript track — so no catalog entry is needed.
    this._transcriptLog = [];
    this._transcriptEpoch = newTranscriptEpoch();
    this._peerWatermark = { epoch: undefined, lastSeq: -1 };
    this._transcriptOut = null;
    this._signals.run((eff) => {
      const net = eff.get(this._publishBroadcast!.net);
      if (!net) return;
      const track = net.createTrack(merged.transcriptTrack);
      const producer = new Json.Stream.Producer<TranscriptRecord>({
        track,
        compression: "deflate",
      });
      for (const record of this._transcriptLog ?? []) producer.append(record);
      this._transcriptOut = producer;
      eff.cleanup(() => {
        if (this._transcriptOut === producer) this._transcriptOut = null;
        producer.finish();
      });
    });

    // Log the mic settings the browser actually granted, so we can see
    // when a UA ignores the constraint (e.g. macOS often pins 48k
    // regardless of `sampleRate.ideal`).
    this._signals.run((eff) => {
      const microphone = eff.get(this._microphone);
      const src = microphone ? eff.get(microphone.out.source)?.audio : undefined;
      const track = this._audioSourceTrack(src);
      if (!track) return;
      const s = track.getSettings();
      console.log(
        `[MoqTransport] publish: requested=${merged.audioSampleRate}Hz, ` +
          `mic granted=${s.sampleRate}Hz, channels=${s.channelCount}, ` +
          `deviceId=${s.deviceId}`,
      );
    });

    // ----------------------------------------------------------------
    // Watch — Broadcast handles catalog discovery and rendition
    // tracking; Audio.Source picks the active audio rendition;
    // Audio.Decoder runs the WebCodecs decode loop and feeds an
    // AudioWorklet ring buffer; Audio.Emitter routes that to the
    // speakers. `Sync.buffer` lets faster-than-real-time TTS build up a
    // buffer instead of the player skipping ahead; `reset()` (invoked on
    // `user-started-speaking`) flushes it on interruption. We also tap
    // Decoder.out.root → MediaStreamAudioDestinationNode so
    // tracks().bot.audio returns a MediaStreamTrack.
    //
    // `catalogFormat: "hang"` is pinned because the pipecat bot publishes
    // a hang-format catalog (camelCase `sampleRate`).
    // ----------------------------------------------------------------
    this._watchBroadcast = new Watch.Broadcast({
      origin: connection.origin,
      enabled: new Signal(true),
      // Wait for the bot's announcement before subscribing. The bot
      // cold-starts after we connect (it is spun up in response to our
      // session), and subscribing to a not-yet-served path gets the stream
      // reset. `Watch.Broadcast` self-gates the catalog + audio on the
      // announcement, (re)subscribing when the bot appears and again across
      // reconnects — no manual retry needed.
      announced: new Signal(true),
      name: new Signal(botPath),
      catalogFormat: new Signal<Watch.CatalogFormat>("hang"),
    });

    // Latency: `delay` is the interactive jitter floor (audioLatencyMs);
    // `buffer` is how much faster-than-real-time TTS the player holds
    // before dropping (audioBufferMaxMs). "real-time" collapses to
    // "instant" (present ASAP, no lookahead).
    const realTime = merged.audioBufferMaxMs === "real-time";
    this._sync = new Watch.Sync({
      probe: connection.probe,
      delay: realTime
        ? "instant"
        : (merged.audioLatencyMs as Moq.Time.Milli),
      buffer: (realTime ? 0 : merged.audioBufferMaxMs) as Moq.Time.Milli,
    });
    this._audioSource = new Watch.Audio.Source({
      broadcast: new Signal<Watch.Broadcast | undefined>(this._watchBroadcast),
      // Required: the Source only populates its rendition list when a
      // `supported` probe is provided (it filters catalog renditions through
      // it). Use the decoder's WebCodecs probe, same as `<moq-watch>`.
      supported: new Signal(Watch.Audio.Decoder.supported),
    });
    this._audioDecoder = new Watch.Audio.Decoder({
      source: this._audioSource,
      sync: this._sync,
      enabled: new Signal(true),
    });
    this._audioEmitter = new Watch.Audio.Emitter({
      source: this._audioDecoder,
    });

    // Bridge Decoder.out.root (AudioNode) → MediaStreamTrack for tracks().bot.audio.
    this._signals.run((eff) => {
      const ctx = eff.get(this._audioDecoder!.out.context);
      const root = eff.get(this._audioDecoder!.out.root);
      if (!ctx || !root) return;
      // The AudioContext is created several seconds after the user's
      // Connect click (the bot cold-starts, then the catalog resolves), so
      // it starts "suspended" under the browser's autoplay policy. Resume
      // it (the page has sticky activation from the click) or playback is
      // silent even though decode runs.
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      const dest = ctx.createMediaStreamDestination();
      root.connect(dest);
      this._botAudioTrack = dest.stream.getAudioTracks()[0];
      eff.cleanup(() => {
        try {
          root.disconnect(dest);
        } catch {
          // best-effort.
        }
        this._botAudioTrack?.stop();
        this._botAudioTrack = undefined;
      });
    });

    // Log the bot's announced audio config + the AudioContext rate we
    // ended up at. If these disagree the voice will play at the wrong
    // pitch — the catalog drives the AudioContext, so a mismatch means
    // either a parser bug or the bot is advertising a rate that doesn't
    // match its actual Opus stream.
    this._signals.run((eff) => {
      const config = eff.get(this._audioSource!.out.config);
      const ctx = eff.get(this._audioDecoder!.out.context);
      if (!config && !ctx) return;
      console.log(
        `[MoqTransport] consume: catalog codec=${config?.codec}, ` +
          `catalog sampleRate=${config?.sampleRate}Hz, ` +
          `catalog channels=${config?.numberOfChannels}, ` +
          `AudioContext rate=${ctx?.sampleRate}Hz`,
      );
    });

    // Transcript — a lossless JSON append-stream over a single track,
    // re-subscribed on every (re-)announce. @moq/json's stream Consumer
    // yields every appended record in order, losslessly.
    //
    // Consuming goes through the origin: `request(botPath, {announced: true})`
    // gates the subscribe on the bot's announcement. `req.active` resolves
    // once the bot serves the path and swaps across reconnects and
    // republishes, since the request is held on the origin, which spans
    // sessions.
    this._signals.run((eff) => {
      const origin = eff.get(connection.origin);
      if (!origin) return;
      // Gate on the bot's announcement (same as the catalog/audio above):
      // `announced: true` makes the request resolve `active` only once the
      // bot serves the path, so the subscribe never races the cold-start.
      // `active` re-resolves across reconnects/republishes, and the inner
      // effect re-subscribes each time.
      const req = origin.request(botPath, { announced: true });
      const inner = new Effect();
      inner.run((e2) => {
        const botBroadcast = e2.get(req.active);
        if (!botBroadcast) return;
        const track = botBroadcast
          .track(merged.transcriptTrack)
          .subscribe({ priority: 0 });
        const consumer = new Json.Stream.Consumer<TranscriptRecord>({
          track,
          compression: "deflate",
        });
        const ac = new AbortController();
        this._drainTranscript(consumer, ac.signal).catch((e) => {
          if (!ac.signal.aborted) {
            console.warn("MoqTransport bot-transcript loop:", e);
          }
        });
        e2.cleanup(() => {
          ac.abort();
          try {
            track.close();
          } catch {
            // best-effort.
          }
        });
      });
      eff.cleanup(() => {
        inner.close();
        req.close();
      });
    });
  }

  /** Get the underlying `MediaStreamTrack` from a publish audio source, if
   *  it is a capture track (vs a decoded/file source). */
  private _audioSourceTrack(
    src: Publish.Audio.Source | undefined,
  ): MediaStreamTrack | undefined {
    if (!src) return undefined;
    if (src instanceof MediaStreamTrack) return src;
    if (typeof src === "object" && "track" in src) {
      const t = (src as { track?: unknown }).track;
      if (t instanceof MediaStreamTrack) return t;
    }
    return undefined;
  }

  /** Mirror the relay connection status into the transport state, until
   *  the session is ready. After that the state holds `ready` while the
   *  connection redials: `PipecatClient` only lets `sendText` and the like
   *  through in `ready`, and a message sent meanwhile is kept in the
   *  transcript log and replayed to the bot. A ready session ends through
   *  `_disconnect` or `_onRelayGaveUp`. `disconnecting` and `error` hold
   *  until the disconnect completes, whatever the connection does
   *  meanwhile. */
  private _onRelayStatus(status: RelayStatus): void {
    if (
      this._wasReady ||
      this._state === "disconnecting" ||
      this._state === "error"
    ) {
      return;
    }
    if (status === "connected") {
      if (this._state === "connecting") this.state = "connected";
    } else if (status === "connecting") {
      this.state = "connecting";
    } else if (status === "disconnected") {
      if (this._state !== "disconnected") this.state = "disconnected";
    }
  }

  /** The connection stopped retrying: the relay stayed unreachable for its
   *  whole retry window (or auth was rejected). Reported as fatal, which
   *  is `PipecatClient`'s cue to disconnect. Ignored from a connection this
   *  transport has moved on from, during a disconnect already under way,
   *  and once already reported. */
  private _onRelayGaveUp(connection: Moq.Connection, err: unknown): void {
    if (!this._isLiveRelay(connection)) return;
    // `connect` races its dials with `Promise.any`, whose AggregateError
    // carries the causes in `errors` and nothing useful in `message`.
    const errors = (err as { errors?: unknown } | null)?.errors;
    const causes: unknown[] = Array.isArray(errors) ? errors : [err];
    const reason = causes
      .map((cause) => (cause instanceof Error ? cause.message : String(cause)))
      .join("; ");
    this.state = "error";
    this._callbacks?.onError?.(
      RTVIMessage.error(
        `MoqTransport could not connect to the relay: ${reason}`,
        true,
      ),
    );
  }

  /** Put a deadline on each attempt to reach the relay, and keep the retry
   *  window once an attempt has been abandoned.
   *
   *  `@moq/net` races WebTransport against WebSocket and waits for both to
   *  fail, with no deadline of its own. Against an address that never
   *  answers, Chrome on macOS gives up on WebTransport after 4 s but on
   *  WebSocket only after 75 s (the OS's TCP connect timeout). A load
   *  balancer can still send some new connections to a relay that has just
   *  died, and every packet of such a connection goes to the dead relay, so
   *  waiting on it never helps. An attempt still connecting at its deadline
   *  is abandoned and dialed again, as a new connection. The deadline doubles
   *  for each one that runs out until the relay is reached, so a slow but
   *  working network still gets through.
   *
   *  The connection checks its retry window only when an attempt fails by
   *  itself, which an abandoned one never does, and abandoning one restarts
   *  that window anyway. So once an attempt has been abandoned, the window is
   *  kept here, from the start of the outage: the first dial, or losing the
   *  relay. Until then the connection's own window applies, and its give-up
   *  carries the reasons the dials failed.
   *
   *  A page hidden away parks the reconnect loop in `@moq/net`, which
   *  starts a fresh retry window when the page shows again. The window
   *  kept here follows the same events, and a give-up timer that fires
   *  overdue with window left on the clock re-arms with the remainder. */
  private _boundRelayAttempts(
    connection: Moq.Connection,
    retryTimeoutMs: number,
  ): void {
    const signals = this._signals;
    if (!signals) return;

    let outageSince: number | undefined = performance.now();
    let attemptMs = RELAY_ATTEMPT_TIMEOUT_MS;
    let abandonedCount = 0;
    const abandoned = new Signal(false);
    const windowLeft = (since: number) =>
      Math.max(since + retryTimeoutMs - performance.now(), 0);
    const giveUp = () => {
      const dials =
        abandonedCount === 0
          ? ""
          : `; ${abandonedCount} attempt${abandonedCount === 1 ? "" : "s"} got no answer`;
      this._giveUpOnRelay(
        connection,
        new Error(`still unreachable after ${retryTimeoutMs / 1000} s${dials}`),
      );
    };

    // `@moq/net` parks its reconnect loop while the page is hidden away
    // (pagehide) and starts a fresh retry window when the page shows again
    // (pageshow, or turning visible). The window kept here follows the
    // same events.
    const suspended = new Signal(false);
    const resume = () => {
      if (!suspended.peek()) return;
      if (outageSince !== undefined) {
        outageSince = performance.now();
        attemptMs = RELAY_ATTEMPT_TIMEOUT_MS;
      }
      suspended.set(false);
    };
    if (typeof window !== "undefined" && typeof document !== "undefined") {
      signals.event(window, "pagehide", () => suspended.set(true));
      signals.event(window, "pageshow", resume);
      signals.event(document, "visibilitychange", () => {
        if (!document.hidden) resume();
      });
    }

    signals.run((eff) => {
      const status = eff.get(connection.status);
      if (status === "connected") {
        eff.timer(() => {
          outageSince = undefined;
          attemptMs = RELAY_ATTEMPT_TIMEOUT_MS;
          abandonedCount = 0;
          abandoned.set(false);
        }, RELAY_HELD_MS);
        return;
      }
      const since = (outageSince ??= performance.now());
      if (status !== "connecting" || eff.get(suspended)) return;
      // No longer than the whole window, so a short window is not overrun.
      const ms = Math.min(attemptMs, retryTimeoutMs);
      // Decided at arm time: a browser may fire the timer a fraction of a
      // millisecond early by `performance.now()`.
      const last = windowLeft(since) <= ms;
      eff.timer(() => {
        // Out of time: end the session.
        if (last) {
          giveUp();
          return;
        }
        attemptMs = Math.min(attemptMs * 2, RELAY_ATTEMPT_TIMEOUT_MAX_MS);
        abandonedCount += 1;
        abandoned.set(true);
        this._abandonRelayAttempt(connection, ms);
      }, ms);
    });

    // A window longer than a timer can wait is waited out in steps, and a
    // timer that fires with window left (overdue after a page suspension or
    // a system sleep) re-arms with the remainder. A session that reaches
    // the relay disarms it, and one that drops before it held re-arms it
    // with whatever is left.
    const recheck = new Signal(0);
    signals.run((eff) => {
      eff.get(recheck);
      if (eff.get(suspended)) return;
      if (eff.get(connection.status) === "connected") return;
      if (!eff.get(abandoned) || outageSince === undefined) return;
      const left = windowLeft(outageSince);
      eff.timer(
        () => {
          const since = outageSince;
          if (since !== undefined && windowLeft(since) > 0) {
            recheck.update((n) => n + 1);
            return;
          }
          giveUp();
        },
        Math.min(left, MAX_TIMER_MS),
      );
    });
  }

  /** Cancel the attempt in flight and dial again at once. Turning the
   *  connection off cancels its attempt. Signal writes coalesce until a
   *  microtask flushes them, so it is turned back on a task later, after
   *  the connection has seen it off. From `@moq/net` 0.4.4 it also drops a
   *  relay a GOAWAY redirected the connection to, so the next dial goes to
   *  the configured URL: the relay it was sent to did not answer. */
  private _abandonRelayAttempt(connection: Moq.Connection, ms: number): void {
    const enabled = this._reloadEnabled;
    if (!enabled || !this._isLiveRelay(connection)) return;
    console.warn(
      `[MoqTransport] no answer from the relay within ${ms / 1000} s; dialing again`,
    );
    enabled.set(false);
    setTimeout(() => {
      if (this._isLiveRelay(connection)) enabled.set(true);
    }, 0);
  }

  /** The relay stayed out of reach for the whole retry window: stop
   *  dialing and report it. */
  private _giveUpOnRelay(connection: Moq.Connection, err: Error): void {
    if (!this._isLiveRelay(connection)) return;
    this._reloadEnabled?.set(false);
    this._onRelayGaveUp(connection, err);
  }

  /** Whether `connection` still carries this session: not replaced, and
   *  with no disconnect or give-up under way. */
  private _isLiveRelay(connection: Moq.Connection): boolean {
    return (
      this._connection === connection &&
      this._state !== "disconnecting" &&
      this._state !== "error"
    );
  }

  async _disconnect(): Promise<void> {
    // Before `ready`, `disconnected` can also mean the connection is
    // between attempts (see `_onRelayStatus`), so a live connection is
    // still torn down. With no session at all, a mic started since the
    // last one (e.g. on a pre-join screen) still goes off.
    if (this._state === "disconnected" && !this._connection) {
      this._closeMicrophone();
      return;
    }
    this.state = "disconnecting";
    // Tell the bot this side is leaving, so it ends the call at once
    // rather than treating the tracks ending as a possible relay failure.
    // Best-effort: give the record a moment to reach the wire before the
    // producers are finished.
    if (
      this._appendTranscriptRecord({
        label: "moq-transport",
        type: "session-ending",
      } as RTVIMessage)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    try {
      this._endBotAudioWait?.();
      this._audioEmitter?.close();
      this._audioDecoder?.close();
      this._audioSource?.close();
      this._sync?.close();
      this._watchBroadcast?.close();
      // The transcript producer's own effect.cleanup (registered in
      // `_connect`) calls producer.finish() when the signals scope closes
      // below — no need to finish it explicitly here.
      this._encoder?.close();
      this._capture?.close();
      this._publishBroadcast?.close();
      this._signals?.close();
      this._connection?.close();
    } finally {
      this._audioEmitter = null;
      this._audioDecoder = null;
      this._audioSource = null;
      this._sync = null;
      this._watchBroadcast = null;
      this._transcriptOut = null;
      this._transcriptLog = null;
      this._transcriptEpoch = null;
      this._encoder = null;
      this._capture = null;
      this._publishBroadcast = null;
      this._closeMicrophone();
      this._signals = null;
      this._connection = null;
      this._reloadEnabled = null;
      this._wasReady = false;
      this.state = "disconnected";
      // Fire the SDK's disconnected callback. `state = "disconnected"`
      // above already triggers `onTransportStateChanged`, but the SDK
      // wires UI teardown (voice-ui-kit's connection-state hook, the
      // `Disconnected` event, message-dispatcher cleanup) through
      // `onDisconnected` — without this call the transport goes idle
      // but the UI stays stuck in "connected" and never restores its
      // "Connect" button. Matches the pattern used by
      // small-webrtc-transport, openai-realtime-webrtc-transport, and
      // gemini-live-websocket-transport.
      this._callbacks?.onDisconnected?.();
    }
  }

  async sendReadyMessage(): Promise<void> {
    // `client-ready` is the bot's cue to start speaking, and its audio is
    // live media with no replay — so hold it until our audio subscription
    // is on the wire, or the head of the first utterance is lost.
    const connection = this._connection;
    await this._waitForBotAudio();
    // Torn down while waiting: this session never became ready.
    if (this._connection !== connection) return;
    this._wasReady = true;
    this.state = "ready";
    this.sendMessage(RTVIMessage.clientReady());
  }

  /** Resolve once the watch side has issued its audio-track subscribe —
   *  `Watch.Audio.Decoder` subscribes in an effect gated on exactly these
   *  three signals. Not gated on received audio: the bot won't speak
   *  until `client-ready` arrives. The timeout keeps `connect()` from
   *  hanging against a bot with no audio track. Its clock starts once the
   *  relay is connected, so a relay that was never reached does not time
   *  out into `ready`; `_disconnect` settles a wait still pending. */
  private _waitForBotAudio(timeoutMs = 20_000): Promise<void> {
    const source = this._audioSource;
    const broadcast = this._watchBroadcast;
    const connection = this._connection;
    // All are set in _connect(); if they're null
    // (bc a `disconnect` happened); resolve immediately;
    if (!source || !broadcast || !connection) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const eff = new Effect();
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        eff.close();
        if (this._endBotAudioWait === finish) this._endBotAudioWait = null;
        resolve();
      };
      this._endBotAudioWait = finish;
      eff.run((e) => {
        if (timer === undefined) {
          if (e.get(connection.status) !== "connected") return;
          timer = setTimeout(() => {
            console.warn(
              "[MoqTransport] bot audio not subscribed after " +
                `${timeoutMs}ms; sending client-ready anyway`
            );
            finish();
          }, timeoutMs);
        }
        if (e.get(source.out.track) && e.get(source.out.config)) {
          // One macrotask, so the decoder's subscribe effect runs first.
          setTimeout(finish, 0);
        }
      });
    });
  }

  // --------------------------------------------------------------------
  // State
  // --------------------------------------------------------------------

  get state(): TransportState {
    return this._state;
  }

  set state(next: TransportState) {
    if (this._state === next) return;
    this._state = next;
    this._callbacks?.onTransportStateChanged?.(next);
  }

  // --------------------------------------------------------------------
  // Devices
  // --------------------------------------------------------------------

  async getAllMics(): Promise<MediaDeviceInfo[]> {
    // enumerateDevices() rather than the Microphone's list, which doesn't
    // exist before a device call (and is empty until permission is granted).
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "audioinput");
  }

  async getAllCams(): Promise<MediaDeviceInfo[]> {
    return [];
  }

  async getAllSpeakers(): Promise<MediaDeviceInfo[]> {
    return [];
  }

  updateMic(micId: string): void {
    this._preferredMicId.set(micId);
  }

  updateCam(_camId: string): void {}

  updateSpeaker(_speakerId: string): void {}

  get selectedMic(): MediaDeviceInfo | Record<string, never> {
    const microphone = this._microphone.peek();
    const id = microphone?.device.out.active.peek();
    if (!id) return {};
    return (
      microphone?.device.out.available
        .peek()
        ?.find((d) => d.deviceId === id) ?? {}
    );
  }

  get selectedCam(): MediaDeviceInfo | Record<string, never> {
    return {};
  }

  get selectedSpeaker(): MediaDeviceInfo | Record<string, never> {
    return {};
  }

  enableMic(enable: boolean): void {
    this._micEnabled.set(enable);
    if (!enable) return;
    // With no Microphone yet, start one. One whose capture failed (e.g. a
    // blocked mic) doesn't try again on its own until the browser's
    // permission changes, so replace it: the new one captures again, and
    // either gets the mic or reports the failure.
    const microphone = this._microphone.peek();
    if (!microphone || microphone.out.error.peek()) this._startMicrophone();
  }

  enableCam(_enable: boolean): void {
    // There's no cam, but the call still counts as a device call: made
    // before anything has started the mic, it leaves the mic off.
    if (!this._microphone.peek()) this._micEnabled.set(false);
    throw new UnsupportedFeatureError(
      "enableCam",
      "moqTransport",
      "MoqTransport carries no video",
    );
  }

  enableScreenShare(_enable: boolean): void {}

  get isCamEnabled(): boolean {
    return false;
  }

  // On as requested, unless the Microphone's capture has failed.
  get isMicEnabled(): boolean {
    return (
      this._micEnabled.peek() && !this._microphone.peek()?.out.error.peek()
    );
  }

  get isSharingScreen(): boolean {
    return false;
  }

  /** Carries the user's microphone and the bot's audio only. */
  get mediaSupport(): MediaSupport {
    return {
      mic: true,
      cam: false,
      screenShare: false,
      botAudio: true,
      botVideo: false,
    };
  }

  // --------------------------------------------------------------------
  // Messaging + tracks
  // --------------------------------------------------------------------

  sendMessage(message: RTVIMessage): void {
    if (!this._appendTranscriptRecord(message)) {
      console.warn(
        "[MoqTransport] sendMessage called before connect; dropping",
        message,
      );
    }
  }

  /** Append a message to the client's transcript stream. Returns false
   *  before connect, when there is no log to append to.
   *
   *  The stream is lossless, and a log of it is kept so a bot that
   *  subscribes later is replayed every message in order (via the single
   *  Producer created in `_connect`, or the log replayed into it when it
   *  first appears). The record carries its position in the log and the
   *  log's epoch, which is what lets the bot skip the replay. */
  private _appendTranscriptRecord(message: RTVIMessage): boolean {
    if (!this._transcriptLog) return false;
    const record: TranscriptRecord = {
      ...message,
      seq: this._transcriptLog.length,
      epoch: this._transcriptEpoch ?? undefined,
    };
    this._transcriptLog.push(record);
    this._transcriptOut?.append(record);
    return true;
  }

  tracks(): Tracks {
    const localAudio = this._audioSourceTrack(
      this._microphone.peek()?.out.source.peek()?.audio,
    );
    return {
      local: localAudio ? { audio: localAudio } : {},
      bot: this._botAudioTrack ? { audio: this._botAudioTrack } : {},
    };
  }

  // --------------------------------------------------------------------
  // Internals — transcript
  // --------------------------------------------------------------------

  /** Pull RTVI messages off the @moq/json stream consumer and hand each
   *  one to `PipecatClient` via `_onMessage`, skipping records the
   *  watermark shows were already delivered. The handler resolves the
   *  SDK's connect promise when bot-ready arrives. */
  private async _drainTranscript(
    consumer: Json.Stream.Consumer<TranscriptRecord>,
    signal: AbortSignal,
  ): Promise<void> {
    for (;;) {
      const record = await consumer.next();
      if (!record || signal.aborted) break;
      if (typeof record !== "object") continue;
      const message = acceptTranscriptRecord(this._peerWatermark, record);
      if (!message) continue;
      // Intra-transport shutdown signal from the bot: bot is about to
      // close its MoQ session. Disable auto-reconnect, tear down the
      // audio decoder + subscribers on our side while WebTransport is
      // still healthy — without this the connection just vanishes
      // underneath Chrome's WebCodecs decoder and can crash the
      // renderer. Not an RTVI event; don't forward it to `_onMessage`.
      const label = (message as { label?: string }).label;
      const type = (message as { type?: string }).type;
      if (label === "moq-transport" && type === "session-ending") {
        console.log("[MoqTransport] bot signaled session-ending — closing cleanly");
        // Fire-and-forget; we're returning from the drain loop right
        // after, and _disconnect() aborts the consumer that owns us.
        void this._disconnect();
        return;
      }
      // Interruption: the user started talking, so flush the
      // already-buffered TTS for the bot's previous utterance instead
      // of letting it drain. With the bot writing faster than
      // real-time, that buffer can be seconds long.
      if (type === "user-started-speaking") {
        this._resetBotAudio();
      }
      this._onMessage?.(message);
    }
    // The stream ended (the bot left, or a relay between the peers
    // dropped it). The origin request re-resolves when the bot
    // republishes and the subscribe effect re-runs; the connection
    // reconnects the relay session on its own.
  }

  /** Flush buffered bot audio and re-anchor playback at an utterance
   *  boundary. Called on interruption (`user-started-speaking`) so the
   *  already-buffered TTS for the previous utterance stops immediately
   *  instead of draining: re-anchor the sync reference and flush the
   *  decoder's ring buffer. */
  private _resetBotAudio(): void {
    this._sync?.reset();
    this._audioDecoder?.reset();
  }
}
