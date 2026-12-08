import cloneDeep from "lodash/cloneDeep";
import {
  APIRequest,
  isAPIRequest,
  logger,
  makeRequest,
  MediaSupport,
  messageSizeWithinLimit,
  MessageTooLargeError,
  RTVIError,
  RTVIMessage,
  Participant,
  PipecatClientOptions,
  Tracks,
  Transport,
  TransportStartError,
  TransportState,
  UnsupportedFeatureError,
} from "@pipecat-ai/client-js";
import {
  DailyMediaManager,
  LocalTrackType,
  MediaManager,
} from "@pipecat-ai/transport-lib";

class TrackStatusMessage {
  type = "trackStatus";
  receiver_index: number;
  enabled: boolean;
  constructor(receiver_index: number, enabled: boolean) {
    this.receiver_index = receiver_index;
    this.enabled = enabled;
  }
}

class WebRTCTrack {
  track: MediaStreamTrack;
  status: "new" | "muted" | "unmuted" | "ended";

  constructor(track: MediaStreamTrack) {
    this.track = track;
    this.status = "new";
  }
}

export type IceConfig = {
  iceServers?: RTCIceServer[];
};

export type SmallWebRTCTransportConnectionOptions = {
  /** @deprecated Use webrtcRequestParams instead */
  connectionUrl?: string;
  /** @deprecated Use webrtcRequestParams instead */
  webrtcUrl?: string;
  webrtcRequestParams?: APIRequest;
  iceConfig?: IceConfig;
};

export interface SmallWebRTCTransportConstructorOptions extends SmallWebRTCTransportConnectionOptions {
  iceServers?: RTCIceServer[];
  waitForICEGathering?: boolean;
  audioCodec?: string;
  videoCodec?: string;
  mediaManager?: MediaManager;
  offerUrlTemplate?: string;
}

const RENEGOTIATE_TYPE = "renegotiate";
class RenegotiateMessage {
  type = RENEGOTIATE_TYPE;
}

const PEER_LEFT_TYPE = "peerLeft";
class PeerLeftMessageMessage {
  type = PEER_LEFT_TYPE;
}

type OutboundSignallingMessage = TrackStatusMessage;

type InboundSignallingMessage = RenegotiateMessage | PeerLeftMessageMessage;

// Interface for the structure of the signalling message
const SIGNALLING_TYPE = "signalling";
class SignallingMessageObject {
  type: typeof SIGNALLING_TYPE = SIGNALLING_TYPE;
  message: InboundSignallingMessage | OutboundSignallingMessage;
  constructor(message: InboundSignallingMessage | OutboundSignallingMessage) {
    this.message = message;
  }
}

// A 4xx means the server refused this offer; re-sending it can't succeed.
const isOfferRefused = (e: unknown): e is Response =>
  typeof Response !== "undefined" &&
  e instanceof Response &&
  e.status >= 400 &&
  e.status < 500;

const AUDIO_TRANSCEIVER_INDEX = 0;
const VIDEO_TRANSCEIVER_INDEX = 1;
const SCREEN_VIDEO_TRANSCEIVER_INDEX = 2;

/**
 * SmallWebRTCTransport is a class that provides a client-side
 * interface for connecting to the SmallWebRTCTransport provided by Pipecat
 */
export class SmallWebRTCTransport extends Transport {
  public static SERVICE_NAME = "small-webrtc-transport";

  private _webrtcRequest: APIRequest | null = null;

  // Trigger when the peer connection is finally ready or in case it has failed all the attempts to connect
  private _connectResolved: ((value: PromiseLike<void> | void) => void) | null =
    null;
  private _connectFailed: ((reason?: any) => void) | null = null;

  // Utilities for audio.
  declare private mediaManager: MediaManager;

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private audioCodec: string | null | "default" = null;
  private videoCodec: string | null | "default" = null;
  private pc_id: string | null = null;
  private offerUrlTemplate: string | null = null;

  private reconnectionAttempts = 0;
  private maxReconnectionAttempts = 3;
  private isReconnecting = false;
  private keepAliveInterval: number | null = null;

  private _iceServers: RTCIceServer[] = [];
  private readonly _waitForICEGathering: boolean;

  private _incomingTracks: Map<string, WebRTCTrack> = new Map();

  private _canSendIceCandidates: boolean = false;
  private _candidateQueue: RTCIceCandidate[] = [];
  private __flushTimeout: ReturnType<typeof setTimeout> | null = null;
  private _flushDelay = 200;
  private _lastNegotiationError: unknown = null;

  constructor(opts: SmallWebRTCTransportConstructorOptions = {}) {
    super();
    this._iceServers = opts.iceServers ?? [];
    this._waitForICEGathering = opts.waitForICEGathering ?? false;
    this.audioCodec = opts.audioCodec ?? null;
    this.videoCodec = opts.videoCodec ?? null;
    this.offerUrlTemplate = opts.offerUrlTemplate ?? null;

    this._webrtcRequest = this._resolveRequestInfo(opts);

    this.mediaManager =
      opts.mediaManager || new DailyMediaManager(false, false);
    // Whichever manager is in use, its local tracks have to reach the peer
    // connection; addUserMedia() only sends the ones that exist at connect().
    this.mediaManager.registerTrackCallbacks(
      this._handleTrackStarted.bind(this),
      this._handleTrackStopped.bind(this)
    );
  }

  public initialize(
    options: PipecatClientOptions,
    messageHandler: (ev: RTVIMessage) => void
  ): void {
    this._options = options;
    this._callbacks = options.callbacks ?? {};
    this._onMessage = messageHandler;
    this.mediaManager.setClientOptions(options);

    this.state = "disconnected";
    logger.debug("[RTVI Transport] Initialized");
  }

  private _handleTrackStarted(track: MediaStreamTrack, type: LocalTrackType) {
    if (type === "screenAudio") {
      logger.info(
        "SmallWebRTCMediaManager does not yet support screen audio. Track is ignored."
      );
      return;
    }
    void this._attachLocalTrack(track, type);
  }

  private _handleTrackStopped(track: MediaStreamTrack, type: LocalTrackType) {
    logger.debug("SmallWebRTCMediaManager track stopped:", type, track);
  }

  // Send a local track the media manager has just reported on the matching
  // transceiver. Before connect() there is no peer connection and
  // addUserMedia() picks the track up then.
  private async _attachLocalTrack(
    track: MediaStreamTrack,
    type: Exclude<LocalTrackType, "screenAudio">
  ): Promise<void> {
    if (!this.pc) return;
    let transceiver: RTCRtpTransceiver | undefined;
    if (type === "audio") {
      transceiver = this.getAudioTransceiver();
    } else if (type === "video") {
      transceiver = this.getVideoTransceiver();
    } else if (this.mediaManager.supportsScreenShare) {
      transceiver = this.getScreenVideoTransceiver();
    }
    if (!transceiver || transceiver.sender.track === track) return;
    try {
      await transceiver.sender.replaceTrack(track);
    } catch (e) {
      logger.error("[RTVI Transport] Failed to send local track", e);
    }
  }

  async initDevices() {
    this.state = "initializing";
    await this.mediaManager.initialize();
    this.state = "initialized";
  }

  setAudioCodec(audioCodec: string | null): void {
    this.audioCodec = audioCodec;
  }

  setVideoCodec(videoCodec: string | null): void {
    this.videoCodec = videoCodec;
  }

  _resolveRequestInfo(
    params:
      | SmallWebRTCTransportConstructorOptions
      | SmallWebRTCTransportConnectionOptions
  ): APIRequest | null {
    let requestInfo: APIRequest | null = null;
    const _webrtcUrl = params.webrtcUrl ?? params.connectionUrl ?? null;
    if (_webrtcUrl) {
      const key = params.webrtcUrl ? "webrtcUrl" : "connectionUrl";
      logger.warn(`${key} is deprecated. Use webrtcRequestParams instead.`);
      if (params.webrtcRequestParams) {
        logger.warn(
          `Both ${key} and webrtcRequestParams provided. Using webrtcRequestParams.`
        );
      } else {
        if (typeof _webrtcUrl === "string") {
          requestInfo = { endpoint: _webrtcUrl };
        } else {
          logger.error(`Invalid ${key} provided in params. Ignoring.`);
        }
      }
    }
    if (params.webrtcRequestParams) {
      if (isAPIRequest(params.webrtcRequestParams)) {
        // Override any previous request set in the constructor, do not try to merge
        requestInfo = params.webrtcRequestParams;
      } else {
        logger.error(
          `Invalid webrtcRequestParams provided in params. Ignoring.`
        );
      }
    }
    return requestInfo ?? this._webrtcRequest;
  }

  _getStartEndpointAsString(): string | undefined {
    const startEndpoint = this.startBotParams?.endpoint;
    switch (typeof startEndpoint) {
      case "string":
        return startEndpoint;
      case "object":
        if (startEndpoint instanceof URL) {
          return startEndpoint.toString();
        }
        if (
          typeof Request !== "undefined" &&
          startEndpoint instanceof Request
        ) {
          return startEndpoint.url;
        }
    }
    return;
  }

  private _isValidObject(value: unknown): value is object {
    if (value === null || value === undefined) return false;
    if (typeof value !== "object") {
      throw new RTVIError("Invalid connection parameters");
    }
    return true;
  }

  private _fixConnectionOptionsParams(
    params: Record<string, any>,
    supportedKeys: string[]
  ): SmallWebRTCTransportConnectionOptions {
    const snakeToCamel = (snakeCaseString: string) => {
      return snakeCaseString.replace(/_([a-z,A-Z])/g, (_, letter) =>
        letter.toUpperCase()
      );
    };

    let result: SmallWebRTCTransportConnectionOptions = {};
    let sessionId;
    for (const [key, val] of Object.entries(params)) {
      const camelKey = snakeToCamel(key);
      if (camelKey === "sessionId") {
        sessionId = val;
        continue;
      }
      if (!supportedKeys.includes(camelKey)) {
        // Start endpoints may return more than this transport consumes
        // (fileUploadUrl, ...). Ignore the rest rather than failing the
        // connect. This matches the behavior of other transports.
        logger.info(`Unrecognized connection parameter: ${key}. Ignored.`);
        continue;
      }
      result[camelKey as keyof SmallWebRTCTransportConnectionOptions] =
        val as any;
    }

    if (sessionId && this._shouldUseStartBotFallback(result)) {
      result.webrtcRequestParams =
        this._buildRequestParamsBasedOnStartBotParams(sessionId);
    }

    return result;
  }

  private _shouldUseStartBotFallback(
    options: SmallWebRTCTransportConnectionOptions
  ): boolean {
    const hasStartEndpoint = !!this._getStartEndpointAsString();

    const hasNoConnectionParams =
      !options.webrtcUrl &&
      !options.connectionUrl &&
      !options.webrtcRequestParams;

    return hasStartEndpoint && hasNoConnectionParams;
  }

  private _buildRequestParamsBasedOnStartBotParams(
    sessionId: string
  ): APIRequest {
    const startEndpoint = this._getStartEndpointAsString()!;
    const offerUrl = this.offerUrlTemplate
      ? this.offerUrlTemplate.replace(":sessionId", sessionId)
      : startEndpoint.replace("/start", `/sessions/${sessionId}/api/offer`);
    if (
      typeof Request !== "undefined" &&
      this.startBotParams!.endpoint instanceof Request
    ) {
      return {
        endpoint: new Request(offerUrl, this.startBotParams?.endpoint),
      };
    }
    return {
      endpoint: offerUrl,
      headers: this.startBotParams!.headers,
    };
  }

  _validateConnectionParams(
    connectParams: unknown
  ): SmallWebRTCTransportConnectionOptions | undefined {
    if (!this._isValidObject(connectParams)) return undefined;

    const params = connectParams as Record<string, any>;

    const supportedKeys = [
      "webrtcUrl",
      "connectionUrl",
      "webrtcRequestParams",
      "iceConfig",
    ];

    const fixedParams = this._fixConnectionOptionsParams(params, supportedKeys);
    const webrtcRequestParams = this._resolveRequestInfo(fixedParams);
    if (webrtcRequestParams) {
      fixedParams.webrtcRequestParams = webrtcRequestParams;
    }
    delete fixedParams.connectionUrl;
    delete fixedParams.webrtcUrl;

    if (Object.keys(fixedParams).length === 0) {
      return undefined;
    }
    return fixedParams;
  }

  async _connect(
    connectParams?: SmallWebRTCTransportConnectionOptions
  ): Promise<void> {
    if (this._abortController?.signal.aborted) return;

    this.state = "connecting";

    if (connectParams?.iceConfig?.iceServers) {
      this._iceServers = connectParams?.iceConfig?.iceServers;
    }

    // Note: There is no need to validate the params here, as they were already
    //       validated and fixed in the parent class's connect() method (which calls
    //       _validateConnectionParams() and passes the result to _connect()).
    this._webrtcRequest =
      connectParams?.webrtcRequestParams ?? this._webrtcRequest;
    if (!this._webrtcRequest) {
      logger.error("No request details provided for WebRTC connection");
      this.state = "error";
      throw new TransportStartError();
    }

    await this.mediaManager.connect();

    // Wired up before startNewPeerConnection() so a negotiation failure
    // during the very first attempt can reject this promise via stop(),
    // rather than racing to set these fields only after the call returns.
    const connected = new Promise<void>((resolve, reject) => {
      this._connectResolved = resolve;
      this._connectFailed = reject;
    });

    await this.startNewPeerConnection();

    if (this._abortController?.signal.aborted) return;

    if (this.dc?.readyState !== "open") {
      // Wait until we are actually connected and the data channel is ready
      await connected;
    }

    this.state = "connected";
    this._callbacks.onConnected?.();
    this._callbacks.onBotConnected?.(botParticipant(this.pc_id));
  }

  private syncTrackStatus() {
    // Sending the current status from the tracks to Pipecat
    this.sendSignallingMessage(
      new TrackStatusMessage(
        AUDIO_TRANSCEIVER_INDEX,
        this.mediaManager.isMicEnabled
      )
    );
    this.sendSignallingMessage(
      new TrackStatusMessage(
        VIDEO_TRANSCEIVER_INDEX,
        this.mediaManager.isCamEnabled
      )
    );
    if (this.mediaManager.supportsScreenShare) {
      this.sendSignallingMessage(
        new TrackStatusMessage(
          SCREEN_VIDEO_TRANSCEIVER_INDEX,
          this.mediaManager.isSharingScreen &&
            !!this.mediaManager.tracks().local.screenVideo
        )
      );
    }
  }

  sendReadyMessage() {
    this.state = "ready";
    // Sending message that the client is ready, just for testing
    //this.dc?.send(JSON.stringify({id: 'clientReady', label: 'rtvi-ai', type:'client-ready'}))
    this.sendMessage(RTVIMessage.clientReady());
  }

  sendMessage(message: RTVIMessage) {
    if (!this.dc || this.dc.readyState !== "open") {
      logger.warn(`Datachannel is not ready. Message not sent: ${message}`);
      return;
    }

    // Note: This shouldn't happen since client-js should have already checked this
    if (!messageSizeWithinLimit(message, this._maxMessageSize)) {
      throw new MessageTooLargeError(
        "Message data too large. Max size is " + this._maxMessageSize
      );
    }
    this.dc?.send(JSON.stringify(message));
  }

  private sendSignallingMessage(message: OutboundSignallingMessage) {
    if (!this.dc || this.dc.readyState !== "open") {
      logger.warn(`Datachannel is not ready. Message not sent: ${message}`);
      return;
    }
    const signallingMessage = new SignallingMessageObject(message);
    this.dc?.send(JSON.stringify(signallingMessage));
  }

  async _disconnect(): Promise<void> {
    this.state = "disconnecting";
    await this.stop();
    this.state = "disconnected";
    this._callbacks.onDisconnected?.();
  }

  private createPeerConnection(): RTCPeerConnection {
    const config: RTCConfiguration = {
      iceServers: this._iceServers,
    };

    let pc = new RTCPeerConnection(config);

    pc.onicecandidate = async (event) => {
      if (event.candidate) {
        logger.debug("New ICE candidate:", event.candidate);
        await this.sendIceCandidate(event.candidate);
      } else {
        logger.info("All ICE candidates have been sent.");
      }
    };

    pc.addEventListener("icegatheringstatechange", () => {
      if (
        pc.iceGatheringState === "complete" &&
        pc.iceConnectionState === "checking" &&
        this._waitForICEGathering
      ) {
        logger.info(
          "Ice gathering completed and connection is still checking. Trying to reconnect."
        );
        // If ICE gathering has completed and the previous connection was still in the "checking" state,
        // we will reconnect to use all the new ICE candidates.
        void this.attemptReconnection(false);
      }
    });

    pc.addEventListener("iceconnectionstatechange", () =>
      this.handleICEConnectionStateChange()
    );

    logger.debug(`iceConnectionState: ${pc.iceConnectionState}`);

    pc.addEventListener("signalingstatechange", () => {
      if (pc !== this.pc) return;
      logger.debug(`signalingState: ${pc.signalingState}`);
      if (pc.signalingState == "stable") {
        this.handleReconnectionCompleted();
      }
    });
    logger.debug(`signalingState: ${pc.signalingState}`);

    pc.addEventListener("track", (evt: RTCTrackEvent) => {
      const streamType = evt.transceiver
        ? evt.transceiver.mid === "0"
          ? "microphone"
          : evt.transceiver.mid === "1"
            ? "camera"
            : "screenVideo"
        : null;
      if (!streamType) {
        logger.warn("Received track without transceiver mid", evt);
        return;
      }
      logger.debug(`Received new remote track for ${streamType}`);
      this._incomingTracks.set(streamType, new WebRTCTrack(evt.track));
      // After a reconnection the map entry for this stream type is replaced
      // by the new connection's track, but the old track's listeners still
      // fire while the old connection is torn down. Each handler must verify
      // the entry still belongs to its track before acting on it.
      evt.track.addEventListener("unmute", () => {
        const t = this._incomingTracks.get(streamType);
        if (t?.track !== evt.track) return;
        logger.debug(`Remote track unmuted: ${streamType}`);
        t.status = "unmuted";
        this._callbacks.onTrackStarted?.(evt.track);
      });
      evt.track.addEventListener("mute", () => {
        const t = this._incomingTracks.get(streamType);
        if (t?.track !== evt.track || t.status !== "unmuted") return;
        logger.debug(`Remote track muted: ${streamType}`);
        t.status = "muted";
        this._callbacks.onTrackStopped?.(evt.track);
      });
      evt.track.addEventListener("ended", () => {
        const t = this._incomingTracks.get(streamType);
        if (t?.track !== evt.track) return;
        logger.debug(`Remote track ended: ${streamType}`);
        this._callbacks.onTrackStopped?.(evt.track);
        this._incomingTracks.delete(streamType);
      });
    });

    return pc;
  }

  private handleICEConnectionStateChange(): void {
    if (!this.pc) return;
    logger.debug(`ICE Connection State: ${this.pc.iceConnectionState}`);

    if (this.pc.iceConnectionState === "failed") {
      logger.debug("ICE connection failed, attempting restart.");
      void this.attemptReconnection(true);
    } else if (this.pc.iceConnectionState === "disconnected") {
      // Waiting before trying to reconnect to see if it handles it automatically
      setTimeout(() => {
        if (this.pc?.iceConnectionState === "disconnected") {
          logger.debug("Still disconnected, attempting reconnection.");
          void this.attemptReconnection(true);
        }
      }, 5000);
    }
  }

  private handleReconnectionCompleted() {
    this.reconnectionAttempts = 0;
    this.isReconnecting = false;
  }

  private async attemptReconnection(
    recreatePeerConnection: boolean = false
  ): Promise<void> {
    if (this._abortController?.signal.aborted) {
      logger.debug("Transport disconnected, skipping reconnection.");
      return;
    }
    if (this.isReconnecting) {
      logger.debug("Reconnection already in progress, skipping.");
      return;
    }
    if (this.reconnectionAttempts >= this.maxReconnectionAttempts) {
      logger.debug("Max reconnection attempts reached. Stopping transport.");
      await this.stop(this.buildTransportStartError());
      return;
    }
    this.isReconnecting = true;
    this.reconnectionAttempts++;
    logger.debug(`Reconnection attempt ${this.reconnectionAttempts}...`);
    // aiortc does not seem to work when just trying to restart the ice
    // so for this case we create a new peer connection on both sides
    try {
      if (recreatePeerConnection) {
        const oldPC = this.pc;
        await this.startNewPeerConnection(recreatePeerConnection);
        if (oldPC) {
          logger.debug("closing old peer connection");
          this.closePeerConnection(oldPC);
        }
      } else {
        await this.negotiate();
      }
    } catch (e) {
      logger.error(`Reconnection stopped: ${e}`);
    }
  }

  private async waitForIceGatheringComplete(timeoutMs = 2000): Promise<void> {
    const pc = this.pc!;
    if (pc.iceGatheringState === "complete") return;

    logger.info(
      "Waiting for ICE gathering to complete. Current state:",
      pc.iceGatheringState
    );

    return new Promise<void>((resolve) => {
      let timeoutId: ReturnType<typeof setTimeout>;
      const cleanup = () => {
        pc.removeEventListener("icegatheringstatechange", checkState);
        clearTimeout(timeoutId);
      };
      const checkState = () => {
        logger.debug("icegatheringstatechange:", pc.iceGatheringState);
        if (pc.iceGatheringState === "complete") {
          cleanup();
          resolve();
        }
      };
      const onTimeout = () => {
        logger.debug(`ICE gathering timed out after ${timeoutMs} ms.`);
        cleanup();
        resolve();
      };
      pc.addEventListener("icegatheringstatechange", checkState);
      timeoutId = setTimeout(onTimeout, timeoutMs);
      // Checking the state again to avoid race conditions
      checkState();
    });
  }

  private async sendIceCandidate(candidate: RTCIceCandidate): Promise<void> {
    if (!this._webrtcRequest) {
      logger.error("No request details provided for WebRTC connection");
      return;
    }
    this._candidateQueue.push(candidate);
    // We are sending all the ice candidates each 200ms
    if (!this.__flushTimeout) {
      this.__flushTimeout = setTimeout(
        () => this.flushIceCandidates(),
        this._flushDelay
      );
    }
  }

  private async flushIceCandidates(): Promise<void> {
    this.__flushTimeout = null;
    if (
      !this._webrtcRequest ||
      this._candidateQueue.length === 0 ||
      !this._canSendIceCandidates
    )
      return;

    // Drain queue
    const candidates = this._candidateQueue.splice(
      0,
      this._candidateQueue.length
    );

    let headers;
    try {
      if (
        typeof Request !== "undefined" &&
        this._webrtcRequest.endpoint instanceof Request
      ) {
        console.log("Using Request object headers");
        headers = this._webrtcRequest.endpoint.headers;
      } else {
        headers = new Headers({
          "Content-Type": "application/json",
          ...Object.fromEntries(
            (this._webrtcRequest.headers ?? new Headers()).entries()
          ),
        });
      }

      const payload = {
        pc_id: this.pc_id,
        candidates: candidates.map((c) => ({
          candidate: c.candidate,
          sdp_mid: c.sdpMid,
          sdp_mline_index: c.sdpMLineIndex,
        })),
      };

      await fetch(this._webrtcRequest.endpoint, {
        method: "PATCH",
        headers,
        body: JSON.stringify(payload),
      });
    } catch (e) {
      logger.error(`Failed to send ICE candidate: ${e}`);
    }
  }

  private async negotiate(
    recreatePeerConnection: boolean = false
  ): Promise<void> {
    if (!this.pc) {
      return Promise.reject("Peer connection is not initialized");
    }
    if (!this._webrtcRequest) {
      logger.error("No request details provided for WebRTC connection");
      this.state = "error";
      throw new TransportStartError();
    }

    try {
      // Create offer
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);

      // Wait for ICE gathering to complete
      if (this._waitForICEGathering) {
        await this.waitForIceGatheringComplete();
      }

      let offerSdp = this.pc!.localDescription!;
      // Filter audio codec
      if (this.audioCodec && this.audioCodec !== "default") {
        // @ts-ignore
        offerSdp.sdp = this.sdpFilterCodec(
          "audio",
          this.audioCodec,
          offerSdp.sdp
        );
      }
      // Filter video codec
      if (this.videoCodec && this.videoCodec !== "default") {
        // @ts-ignore
        offerSdp.sdp = this.sdpFilterCodec(
          "video",
          this.videoCodec,
          offerSdp.sdp
        );
      }

      logger.debug(`Will create offer for peerId: ${this.pc_id}`);

      // Send offer to server
      const requestData: {
        sdp: string;
        type: string;
        pc_id: string | null;
        restart_pc: boolean;
        requestData?: any;
      } = {
        sdp: offerSdp.sdp,
        type: offerSdp.type as string,
        pc_id: this.pc_id,
        restart_pc: recreatePeerConnection,
      };
      let request: APIRequest;
      if (
        typeof Request !== "undefined" &&
        this._webrtcRequest.endpoint instanceof Request
      ) {
        request = {
          endpoint: new Request(this._webrtcRequest.endpoint, {
            body: JSON.stringify(requestData),
          }),
        };
      } else {
        request = cloneDeep(this._webrtcRequest);
        if (this._webrtcRequest.requestData) {
          requestData.requestData = this._webrtcRequest.requestData;
        }
        request.requestData = requestData;
      }
      const answer: RTCSessionDescriptionInit = (await makeRequest(
        request
      )) as RTCSessionDescriptionInit;

      // @ts-ignore
      this.pc_id = answer.pc_id;
      // @ts-ignore
      logger.debug(`Received answer for peer connection id ${answer.pc_id}`);
      await this.pc!.setRemoteDescription(answer);

      // Only start sending queued ICE candidates once we have a successful
      // answer; sending them against a failed offer just produces PATCHes
      // with a null pc_id.
      this._canSendIceCandidates = true;
      await this.flushIceCandidates();
    } catch (e) {
      this._lastNegotiationError = e;

      // A 4xx from the offer endpoint (auth, quota, validation, ...) is
      // deterministic. Retrying it on a timer cannot succeed, so give up
      // immediately instead of burning through the reconnection attempts.
      if (isOfferRefused(e)) {
        logger.error(`WebRTC offer rejected with status ${e.status}`);
        this.isReconnecting = false;
        await this.stop(this.buildTransportStartError());
        return;
      }

      logger.debug(
        `Reconnection attempt ${this.reconnectionAttempts} failed: ${e}`
      );
      this.isReconnecting = false;
      setTimeout(() => this.attemptReconnection(true), 2000);
    }
  }

  private buildTransportStartError(): TransportStartError {
    const e = this._lastNegotiationError;
    const error = new TransportStartError(
      isOfferRefused(e)
        ? `WebRTC offer rejected with status ${e.status}`
        : `Offer request failed${e ? `: ${String(e)}` : "."}`
    );
    (error as Error & { cause?: unknown }).cause = e;
    (error as Error & { status?: unknown }).status = (
      e as Error & { status?: unknown }
    )?.status;
    return error;
  }

  private addInitialTransceivers() {
    // Transceivers always appear in creation-order for both peers
    // For now we support 3 transceivers meant to hold the following
    // tracks in the given order:
    // audio, video, screenVideo
    this.pc!.addTransceiver("audio", { direction: "sendrecv" });
    this.pc!.addTransceiver("video", { direction: "sendrecv" });
    if (this.mediaManager.supportsScreenShare) {
      // For now, we only support receiving a single video track
      this.pc!.addTransceiver("video", { direction: "sendonly" });
    }
  }

  private getAudioTransceiver() {
    // Transceivers always appear in creation-order for both peers
    // Look at addInitialTransceivers
    return this.pc!.getTransceivers()[AUDIO_TRANSCEIVER_INDEX];
  }

  private getVideoTransceiver() {
    // Transceivers always appear in creation-order for both peers
    // Look at addInitialTransceivers
    return this.pc!.getTransceivers()[VIDEO_TRANSCEIVER_INDEX];
  }

  private getScreenVideoTransceiver() {
    // Transceivers always appear in creation-order for both peers
    // Look at addInitialTransceivers
    return this.pc!.getTransceivers()[SCREEN_VIDEO_TRANSCEIVER_INDEX];
  }

  private async startNewPeerConnection(
    recreatePeerConnection: boolean = false
  ) {
    this.pc = this.createPeerConnection();
    this.addInitialTransceivers();
    this.dc = this.createDataChannel("chat", { ordered: true });
    await this.addUserMedia();
    await this.negotiate(recreatePeerConnection);
  }

  private async addUserMedia(): Promise<void> {
    logger.debug(`addUserMedia this.tracks(): ${this.tracks()}`);

    let audioTrack = this.tracks().local.audio;
    logger.debug(`addUserMedia audioTrack: ${audioTrack}`);
    if (audioTrack) {
      await this.getAudioTransceiver().sender.replaceTrack(audioTrack);
    }

    let videoTrack = this.tracks().local.video;
    logger.debug(`addUserMedia videoTrack: ${videoTrack}`);
    if (videoTrack) {
      await this.getVideoTransceiver().sender.replaceTrack(videoTrack);
    }

    if (this.mediaManager.supportsScreenShare) {
      videoTrack = this.tracks().local.screenVideo;
      logger.debug(`addUserMedia screenVideoTrack: ${videoTrack}`);
      if (videoTrack) {
        await this.getScreenVideoTransceiver().sender.replaceTrack(videoTrack);
      }
    }
  }

  // Method to handle a general message (this can be expanded for other types of messages)
  handleMessage(message: string): void {
    try {
      const messageObj = JSON.parse(message); // Type is `any` initially
      logger.debug("received message:", messageObj);

      // Check if it's a signalling message
      if (messageObj.type === SIGNALLING_TYPE) {
        void this.handleSignallingMessage(
          messageObj as SignallingMessageObject
        ); // Delegate to handleSignallingMessage
      } else {
        // Bubble any messages with rtvi-ai label
        if (messageObj.label === "rtvi-ai") {
          this._onMessage({
            id: messageObj.id,
            type: messageObj.type,
            data: messageObj.data,
          } as RTVIMessage);
        }
      }
    } catch (error) {
      logger.error("Failed to parse JSON message:", error);
    }
  }

  // Method to handle signalling messages specifically
  async handleSignallingMessage(
    messageObj: SignallingMessageObject
  ): Promise<void> {
    // Cast the object to the correct type after verification
    const signallingMessage = messageObj as SignallingMessageObject;

    // Handle different signalling message types
    switch (signallingMessage.message.type) {
      case RENEGOTIATE_TYPE:
        void this.attemptReconnection(false);
        break;
      case PEER_LEFT_TYPE:
        this._callbacks.onBotDisconnected?.(botParticipant(this.pc_id));
        break;
      default:
        logger.warn("Unknown signalling message:", signallingMessage.message);
    }
  }

  private createDataChannel(
    label: string,
    options: RTCDataChannelInit
  ): RTCDataChannel {
    const dc = this.pc!.createDataChannel(label, options);

    dc.addEventListener("close", () => {
      logger.debug("datachannel closed");
      if (this.keepAliveInterval) {
        clearInterval(this.keepAliveInterval);
        this.keepAliveInterval = null;
      }
    });

    dc.addEventListener("open", () => {
      logger.debug("datachannel opened");
      this._maxMessageSize = this.pc?.sctp?.maxMessageSize ?? 64 * 1024;
      if (this._connectResolved) {
        this.syncTrackStatus();
        this._connectResolved();
        this._connectResolved = null;
        this._connectFailed = null;
      }
      // @ts-ignore
      this.keepAliveInterval = setInterval(() => {
        // This interval can fire while the channel is "closing", before it
        // gets cleared on "close". Chrome doesn't mind sending a message
        // then, but Safari will throw an InvalidStateError.
        if (dc.readyState !== "open") return;
        const message = "ping: " + new Date().getTime();
        dc.send(message);
      }, 1000);
    });

    dc.addEventListener("message", (evt: MessageEvent) => {
      let message = evt.data;
      this.handleMessage(message);
    });

    return dc;
  }

  private closePeerConnection(pc: RTCPeerConnection) {
    // During reconnection, the new peer connection may reuse the same local
    // tracks as the previous connection. Closing the old connection is safe,
    // but stopping those tracks would also stop media on the recovered call.
    const tracksInUse = new Set(
      pc !== this.pc
        ? (this.pc?.getSenders() ?? []).map((sender) => sender.track)
        : []
    );

    pc.getTransceivers().forEach((transceiver) => {
      if (transceiver.stop) {
        transceiver.stop();
      }
    });

    pc.getSenders().forEach((sender) => {
      if (sender.track && !tracksInUse.has(sender.track)) {
        sender.track.stop();
      }
    });

    pc.close();
  }

  private async stop(error?: TransportStartError): Promise<void> {
    if (!this.pc) {
      logger.debug("Peer connection is already closed or null.");
      // No session to end, but devices started since the last one (e.g. on
      // a pre-join screen) still go off.
      await this.mediaManager.disconnect();
      return;
    }

    if (error) {
      this.state = "error";
    }

    if (this.dc) {
      this.dc.close();
    }

    this.closePeerConnection(this.pc);
    this.pc = null;

    await this.mediaManager.disconnect();

    // For some reason after we close the peer connection, it is not triggering the listeners
    this.pc_id = null;
    this.reconnectionAttempts = 0;
    this.isReconnecting = false;
    this._lastNegotiationError = null;

    this._candidateQueue = [];
    this._canSendIceCandidates = false;

    // A failure ends in disconnect(), as on the other transports: during
    // connect() the client calls it when connect() rejects (with the error,
    // and its status / cause), and after it a fatal error makes the client
    // call it.
    const connectFailed = this._connectFailed;
    this._connectFailed = null;
    this._connectResolved = null;
    if (connectFailed) {
      connectFailed(error ?? new TransportStartError());
    } else if (error) {
      this._callbacks.onError?.(RTVIMessage.error(error.message, true));
    }
  }

  getAllMics(): Promise<MediaDeviceInfo[]> {
    return this.mediaManager.getAllMics();
  }
  getAllCams(): Promise<MediaDeviceInfo[]> {
    return this.mediaManager.getAllCams();
  }
  getAllSpeakers(): Promise<MediaDeviceInfo[]> {
    return this.mediaManager.getAllSpeakers();
  }

  async updateMic(micId: string): Promise<void> {
    return this.mediaManager.updateMic(micId);
  }
  updateCam(camId: string): void {
    return this.mediaManager.updateCam(camId);
  }
  updateSpeaker(speakerId: string): void {
    return this.mediaManager.updateSpeaker(speakerId);
  }

  get selectedMic(): MediaDeviceInfo | Record<string, never> {
    return this.mediaManager.selectedMic;
  }
  get selectedCam(): MediaDeviceInfo | Record<string, never> {
    return this.mediaManager.selectedCam;
  }
  get selectedSpeaker(): MediaDeviceInfo | Record<string, never> {
    return this.mediaManager.selectedSpeaker;
  }

  set iceServers(iceServers: RTCIceServer[]) {
    this._iceServers = iceServers;
  }

  get iceServers() {
    return this._iceServers;
  }

  enableMic(enable: boolean): void {
    this.mediaManager.enableMic(enable);
    this.sendSignallingMessage(
      new TrackStatusMessage(AUDIO_TRANSCEIVER_INDEX, enable)
    );
  }
  enableCam(enable: boolean): void {
    if (this.mediaManager.mediaSupport.cam === false) {
      // The cam stays off, but the call still counts as a device call: made
      // before anything has started the mic, it leaves the mic off.
      this.mediaManager.enableCam(false);
      throw new UnsupportedFeatureError(
        "enableCam",
        "mediaManager",
        "The current media manager does not capture video"
      );
    }
    this.mediaManager.enableCam(enable);
    this.sendSignallingMessage(
      new TrackStatusMessage(VIDEO_TRANSCEIVER_INDEX, enable)
    );
  }
  async enableScreenShare(enable: boolean): Promise<void> {
    if (!this.mediaManager.supportsScreenShare) {
      throw new UnsupportedFeatureError(
        "enableScreenShare",
        "mediaManager",
        "Screen sharing is not supported by the current media manager"
      );
    }
    this.mediaManager.enableScreenShare(enable);
    this.sendSignallingMessage(
      new TrackStatusMessage(SCREEN_VIDEO_TRANSCEIVER_INDEX, enable)
    );
  }

  get isCamEnabled(): boolean {
    return this.mediaManager.isCamEnabled;
  }
  get isMicEnabled(): boolean {
    return this.mediaManager.isMicEnabled;
  }
  get isSharingScreen(): boolean {
    return this.mediaManager.isSharingScreen;
  }

  /**
   * Carries every kind of media, so what the user can send is what the media
   * manager can capture.
   */
  get mediaSupport(): MediaSupport {
    return {
      ...this.mediaManager.mediaSupport,
      botAudio: true,
      botVideo: true,
    };
  }

  get state(): TransportState {
    return this._state;
  }

  set state(state: TransportState) {
    if (this._state === state) return;

    this._state = state;
    this._callbacks.onTransportStateChanged?.(state);
  }

  tracks(): Tracks {
    return this.mediaManager.tracks();
  }

  private sdpFilterCodec(kind: string, codec: string, realSdp: string): string {
    const allowed: number[] = [];
    const rtxRegex = new RegExp("a=fmtp:(\\d+) apt=(\\d+)\\r$");
    const codecRegex = new RegExp(
      "a=rtpmap:([0-9]+) " + this.escapeRegExp(codec)
    );
    const videoRegex = new RegExp("(m=" + kind + " .*?)( ([0-9]+))*\\s*$");

    const lines = realSdp.split("\n");

    let isKind = false;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("m=" + kind + " ")) {
        isKind = true;
      } else if (lines[i].startsWith("m=")) {
        isKind = false;
      }

      if (isKind) {
        const match = lines[i].match(codecRegex);
        if (match) {
          allowed.push(parseInt(match[1]));
        }

        const matchRtx = lines[i].match(rtxRegex);
        if (matchRtx && allowed.includes(parseInt(matchRtx[2]))) {
          allowed.push(parseInt(matchRtx[1]));
        }
      }
    }

    const skipRegex = "a=(fmtp|rtcp-fb|rtpmap):([0-9]+)";
    let sdp = "";

    isKind = false;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("m=" + kind + " ")) {
        isKind = true;
      } else if (lines[i].startsWith("m=")) {
        isKind = false;
      }

      if (isKind) {
        const skipMatch = lines[i].match(skipRegex);
        if (skipMatch && !allowed.includes(parseInt(skipMatch[2]))) {
          continue;
        } else if (lines[i].match(videoRegex)) {
          sdp += lines[i].replace(videoRegex, "$1 " + allowed.join(" ")) + "\n";
        } else {
          sdp += lines[i] + "\n";
        }
      } else {
        sdp += lines[i] + "\n";
      }
    }

    return sdp;
  }

  private escapeRegExp(string: string): string {
    return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
}

const botParticipant = (pc_id?: string | null): Participant => ({
  id: pc_id || "bot",
  local: false,
  name: "bot",
});
