import { browserSupportsScreenShare } from "./browserSupport";
import { CaptureSupport, isLocalTrackType, MediaManager } from "./mediaManager";
import { MediaStreamRecorder, WavStreamPlayer } from "../wavtools";

import Daily, {
  DailyCall,
  DailyCameraErrorObject,
  DailyCameraErrorType,
  DailyEventObjectAvailableDevicesUpdated,
  DailyEventObjectCameraError,
  DailyEventObjectLocalAudioLevel,
  DailyEventObjectSelectedDevicesUpdated,
  DailyEventObjectTrack,
  DailyParticipant,
  DailyParticipantsObject,
} from "@daily-co/daily-js";
import {
  DeviceArray,
  DeviceError,
  Participant,
  Tracks,
} from "@pipecat-ai/client-js";

export class DailyMediaManager extends MediaManager {
  private _daily: DailyCall;
  private _mediaStreamRecorder: MediaStreamRecorder | undefined;
  private _wavStreamPlayer: WavStreamPlayer | undefined;

  private _connected: boolean;

  private _currentAudioTrack: MediaStreamTrack | null;
  private _selectedCam: MediaDeviceInfo | Record<string, never> = {};
  private _selectedMic: MediaDeviceInfo | Record<string, never> = {};
  // Devices a camera-error reported, whose next local track is reported as
  // a new grant (see _reportRecoveredDevice).
  private _erroredDevices = new Set<DeviceArray[number]>();
  private _selectedSpeaker: MediaDeviceInfo | Record<string, never> = {};

  private _remoteAudioLevelInterval: NodeJS.Timeout | null = null;
  private _playerStarted: Promise<void> | null = null;

  private _recorderChunkSize: number | undefined = undefined;

  constructor(
    enablePlayer: boolean = true,
    enableRecording: boolean = true,
    recorderChunkSize: number | undefined = undefined,
    recorderSampleRate: number = 24000,
    playerSampleRate: number = 24000
  ) {
    super();
    this._connected = false;
    this._currentAudioTrack = null;
    this._recorderChunkSize = recorderChunkSize;

    this._supportsScreenShare = browserSupportsScreenShare();

    this._daily = Daily.getCallInstance() ?? Daily.createCallObject();

    if (enableRecording) {
      this._mediaStreamRecorder = new MediaStreamRecorder({
        sampleRate: recorderSampleRate,
      });
    }
    if (enablePlayer) {
      this._wavStreamPlayer = new WavStreamPlayer({
        sampleRate: playerSampleRate,
      });
    }

    this._daily.on("track-started", this.handleTrackStarted.bind(this));
    this._daily.on("track-stopped", this.handleTrackStopped.bind(this));
    this._daily.on(
      "available-devices-updated",
      this._handleAvailableDevicesUpdated.bind(this)
    );
    this._daily.on(
      "selected-devices-updated",
      this._handleSelectedDevicesUpdated.bind(this)
    );
    this._daily.on("camera-error", this.handleDeviceError.bind(this));
    this._daily.on("local-audio-level", this._handleLocalAudioLevel.bind(this));
  }

  /**
   * Whether startCamera() has yet to run for this call, so setLocalAudio() /
   * setLocalVideo() would do nothing.
   */
  private get _needsStartCamera(): boolean {
    return ["new", "left-meeting", "error"].includes(
      this._daily.meetingState()
    );
  }

  /**
   * Start local media with just this device, for a toggle made before
   * anything has started it. daily-js reports a blocked device through
   * camera-error; a rejection here is any other failure (such as daily-js
   * failing to load), so the device goes off and the failure is reported.
   */
  private _startJust(device: "mic" | "cam"): void {
    this._startCamera({ mic: device === "mic", cam: device === "cam" }).catch(
      (e) => {
        console.error("Failed to start the " + device, e);
        if (device === "mic") this._micEnabled = false;
        else this._camEnabled = false;
        this._callbacks.onDeviceError?.(
          new DeviceError(
            [device],
            "unknown",
            e instanceof Error ? e.message : String(e)
          )
        );
      }
    );
  }

  /**
   * Start local media with the given devices on, report the devices, and get
   * the bot-audio player ready.
   */
  private async _startCamera(on: { mic: boolean; cam: boolean }) {
    const start = this._daily
      .startCamera({
        startVideoOff: !on.cam,
        startAudioOff: !on.mic,
        dailyConfig: { useDevicePreferenceCookies: true },
      })
      .finally(() => this._applyPreInitCache());
    this._cameraStart = start;
    const infos = await start;
    const { devices } = await this._daily.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput");
    const mics = devices.filter((d) => d.kind === "audioinput");
    const speakers = devices.filter((d) => d.kind === "audiooutput");
    this._callbacks.onAvailableCamsUpdated?.(cams);
    this._callbacks.onAvailableMicsUpdated?.(mics);
    this._callbacks.onAvailableSpeakersUpdated?.(speakers);
    this._selectedCam = infos.camera;
    this._callbacks.onCamUpdated?.(infos.camera as MediaDeviceInfo);
    this._selectedMic = infos.mic;
    this._callbacks.onMicUpdated?.(infos.mic as MediaDeviceInfo);
    this._selectedSpeaker = infos.speaker;
    this._callbacks.onSpeakerUpdated?.(infos.speaker as MediaDeviceInfo);

    // Instantiate audio observers
    if (!this._daily.isLocalAudioLevelObserverRunning())
      await this._daily.startLocalAudioLevelObserver(100);

    await this._startPlayer();
  }

  // The startCamera() under way, for connect() to wait on.
  private _cameraStart: Promise<unknown> | null = null;

  // A setLocalAudio() / setLocalVideo() made before daily-js's call machine
  // has set up the session (while startCamera() is starting local media) is
  // lost, so a toggle made then is cached here and applied once the start
  // resolves. Only the last one counts.
  private _preInitCache: { mic?: boolean; cam?: boolean } = {};

  /** Whether daily-js's call machine has set up the session's state. */
  private get _callMachineInitialized(): boolean {
    // Not public: set on call-machine-initialized, reset on leave().
    return !!(this._daily as unknown as { _callMachineInitialized?: boolean })
      ._callMachineInitialized;
  }

  private _applyPreInitCache() {
    const { mic, cam } = this._preInitCache;
    this._preInitCache = {};
    // The start failed, so there's nothing to apply them to.
    if (!this._callMachineInitialized) return;
    if (mic !== undefined) this._setLocalAudio(mic);
    if (cam !== undefined) this._daily.setLocalVideo(cam);
  }

  async initialize(): Promise<void> {
    // PipecatClient only initializes the devices before anything has started
    // local media in this session, so this shouldn't happen. If it does,
    // leave the running devices as they are.
    if (!this._needsStartCamera) return;

    this._micEnabled = this._options?.enableMic ?? true;
    this._camEnabled = this._options?.enableCam ?? false;
    await this._startCamera({ mic: this._micEnabled, cam: this._camEnabled });
  }

  /**
   * Get the bot-audio player ready, once per session. Local media starting
   * does this, so it's usually done (or underway) before connect(); connect()
   * calls it too, for when nothing started local media first, and every
   * caller shares the one start.
   */
  private _startPlayer(): Promise<void> {
    if (!this._playerStarted) {
      const started = this._connectPlayer(
        () => this._playerStarted === started
      );
      this._playerStarted = started;
    }
    return this._playerStarted;
  }

  private async _connectPlayer(isCurrent: () => boolean): Promise<void> {
    if (!this._wavStreamPlayer) return;
    await this._wavStreamPlayer.connect();
    // disconnect() ran while the player was connecting.
    if (!isCurrent()) return;
    this._remoteAudioLevelInterval = setInterval(() => {
      const frequencies = this._wavStreamPlayer!.getFrequencies();
      let aveVal = 0;
      if (frequencies.values?.length) {
        aveVal =
          frequencies.values.reduce((a, c) => a + c, 0) /
          frequencies.values.length;
      }
      this._handleRemoteAudioLevel(aveVal);
    }, 100);
  }

  async connect(): Promise<void> {
    if (this._connected) {
      console.warn("DailyMediaManager already connected");
      return;
    }
    this._connected = true;

    // Keep local media as it is if something already started it. If nothing
    // did, start it with the devices as _micEnabled / _camEnabled have them:
    // the flags if nothing changed them, otherwise whatever enableMic() /
    // enableCam() or disconnect() left. (PipecatClient initializes the
    // devices first when it wants the flags applied.)
    if (this._needsStartCamera) {
      await this._startCamera({ mic: this._micEnabled, cam: this._camEnabled });
    } else if (!this._callMachineInitialized) {
      // A startCamera() is under way.
      await this._cameraStart?.catch(() => {});
      // disconnect() ran while waiting on the start.
      if (!this._connected) return;
    }

    await this._startPlayer();

    // A mic track that started before connect() is waiting in the recorder;
    // one that starts later begins recording from handleTrackStarted.
    if (
      this._micEnabled &&
      this._mediaStreamRecorder?.getStatus() === "paused"
    ) {
      this._startRecording();
    }
  }

  async disconnect(): Promise<void> {
    if (this._remoteAudioLevelInterval) {
      clearInterval(this._remoteAudioLevelInterval);
    }
    this._remoteAudioLevelInterval = null;
    this._playerStarted = null;
    this._connected = false;
    this._preInitCache = {};
    await this._daily.leave();
    // leave() turns the devices off without track-stopped events.
    this._micEnabled = false;
    this._camEnabled = false;
    this._currentAudioTrack = null;
    if (this._mediaStreamRecorder?.getStatus() !== "ended") {
      await this._mediaStreamRecorder?.end();
    }
    this._wavStreamPlayer?.interrupt();
  }

  async interruptBotAudio(): Promise<unknown> {
    return this._wavStreamPlayer?.interrupt();
  }

  bufferBotAudio(
    data: ArrayBuffer | Int16Array,
    id?: string
  ): Int16Array | undefined {
    return this._wavStreamPlayer?.add16BitPCM(data, id);
  }

  async getAllMics(): Promise<MediaDeviceInfo[]> {
    let devices = (await this._daily.enumerateDevices()).devices;
    return devices.filter((device) => device.kind === "audioinput");
  }
  async getAllCams(): Promise<MediaDeviceInfo[]> {
    let devices = (await this._daily.enumerateDevices()).devices;
    return devices.filter((device) => device.kind === "videoinput");
  }
  async getAllSpeakers(): Promise<MediaDeviceInfo[]> {
    let devices = (await this._daily.enumerateDevices()).devices;
    return devices.filter((device) => device.kind === "audiooutput");
  }

  updateMic(micId: string) {
    this._daily
      .setInputDevicesAsync({ audioDeviceId: micId })
      .then((deviceInfo) => {
        this._selectedMic = deviceInfo.mic;
      });
  }
  updateCam(camId: string) {
    this._daily
      .setInputDevicesAsync({ videoDeviceId: camId })
      .then((deviceInfo) => {
        this._selectedCam = deviceInfo.camera;
      });
  }
  async updateSpeaker(speakerId: string): Promise<void> {
    if (!this._wavStreamPlayer) {
      try {
        const dInfo = await this._daily.setOutputDeviceAsync({
          outputDeviceId: speakerId,
        });
        this._selectedSpeaker = dInfo.speaker as MediaDeviceInfo;
        this._callbacks.onSpeakerUpdated?.(this._selectedSpeaker);
      } catch (e) {
        console.error("Error setting output device", e);
      }
      return;
    }

    if (speakerId !== "default" && this._selectedSpeaker.deviceId === speakerId)
      return;

    let sID = speakerId;
    if (sID === "default") {
      const speakers = await this.getAllSpeakers();
      const defaultSpeaker = speakers.find((s) => s.deviceId === "default");
      if (!defaultSpeaker) {
        console.warn("No default speaker found");
        return;
      }
      speakers.splice(speakers.indexOf(defaultSpeaker), 1);
      const defaultSpeakerCp = speakers.find((s) =>
        defaultSpeaker.label.includes(s.label)
      );
      sID = defaultSpeakerCp?.deviceId ?? speakerId;
    }
    this._wavStreamPlayer?.updateSpeaker(sID).then(() => {
      this._selectedSpeaker = { deviceId: speakerId } as MediaDeviceInfo;
      this._callbacks.onSpeakerUpdated?.(this._selectedSpeaker);
    });
  }

  get selectedMic(): MediaDeviceInfo | Record<string, never> {
    return this._selectedMic;
  }
  get selectedCam(): MediaDeviceInfo | Record<string, never> {
    return this._selectedCam;
  }
  get selectedSpeaker(): MediaDeviceInfo | Record<string, never> {
    return this._selectedSpeaker;
  }

  async enableMic(enable: boolean): Promise<void> {
    this._micEnabled = enable;
    if (this._needsStartCamera) {
      // Nothing has started local media yet, so the cam is off too. Turning
      // the mic on starts local media with just the mic.
      this._camEnabled = false;
      if (enable) this._startJust("mic");
    } else if (!this._callMachineInitialized) {
      this._preInitCache.mic = enable;
    } else {
      this._setLocalAudio(enable);
    }
  }

  private _setLocalAudio(enable: boolean): void {
    this._daily.setLocalAudio(enable);
    if (this._mediaStreamRecorder) {
      if (enable) {
        if (this._mediaStreamRecorder.getStatus() === "paused") {
          this._startRecording();
        } // else, we'll record on the track-started event
      } else {
        if (this._mediaStreamRecorder.getStatus() === "recording") {
          this._mediaStreamRecorder.pause();
        }
      }
    }
  }
  enableCam(enable: boolean): void {
    this._camEnabled = enable;
    if (this._needsStartCamera) {
      this._micEnabled = false;
      if (enable) this._startJust("cam");
    } else if (!this._callMachineInitialized) {
      this._preInitCache.cam = enable;
    } else {
      this._daily.setLocalVideo(enable);
    }
  }
  enableScreenShare(enable: boolean): void {
    if (enable) {
      this._daily.startScreenShare();
    } else {
      this._daily.stopScreenShare();
    }
  }

  // NOTE: deliberately not `this._daily.localVideo()` / `localAudio()`. Daily
  // fires 'track-started'/'track-stopped' *before* it commits the new state
  // to the participant object those getters read from (see daily-js's
  // DAILY_EVENT_PARTICIPANT_UPDATED handling: maybeEventTrackStopped/Started
  // run, then `this._participants[id]` is reassigned). Callers that react to
  // TrackStarted/TrackStopped by reading isCamEnabled/isMicEnabled — e.g. to
  // resync UI state — would otherwise always observe the pre-toggle value.
  // _camEnabled/_micEnabled are updated synchronously in
  // handleTrackStarted/handleTrackStopped below, before those callbacks fire.
  get isCamEnabled(): boolean {
    return this._camEnabled;
  }
  get isMicEnabled(): boolean {
    return this._micEnabled;
  }

  /** Captures the microphone, the camera and, where the browser can, the screen. */
  get mediaSupport(): CaptureSupport {
    return { mic: true, cam: true, screenShare: this._supportsScreenShare };
  }

  get isSharingScreen(): boolean {
    return this._daily.localScreenAudio() || this._daily.localScreenVideo();
  }

  tracks(): Tracks {
    const participants: DailyParticipantsObject = this._daily.participants();
    return {
      local: {
        audio: participants?.local?.tracks?.audio?.persistentTrack,
        screenAudio: participants?.local?.tracks?.screenAudio?.persistentTrack,
        screenVideo: participants?.local?.tracks?.screenVideo?.persistentTrack,
        video: participants?.local?.tracks?.video?.persistentTrack,
      },
    };
  }

  private _startRecording(): void {
    if (!this._connected || !this._mediaStreamRecorder) return;
    try {
      this._mediaStreamRecorder.record((data) => {
        this._userAudioCallback(data.mono);
      }, this._recorderChunkSize);
    } catch (e) {
      const err = e as Error;
      if (!err.message.includes("Already recording")) {
        console.error("Error starting recording", e);
      }
    }
  }

  private _handleAvailableDevicesUpdated(
    event: DailyEventObjectAvailableDevicesUpdated
  ) {
    this._callbacks.onAvailableCamsUpdated?.(
      event.availableDevices.filter((d) => d.kind === "videoinput")
    );
    this._callbacks.onAvailableMicsUpdated?.(
      event.availableDevices.filter((d) => d.kind === "audioinput")
    );
    this._callbacks.onAvailableSpeakersUpdated?.(
      event.availableDevices.filter((d) => d.kind === "audiooutput")
    );
    if (this._selectedSpeaker.deviceId === "default") {
      this.updateSpeaker("default");
    }
  }

  private _handleSelectedDevicesUpdated(
    event: DailyEventObjectSelectedDevicesUpdated
  ) {
    if (this._selectedCam?.deviceId !== event.devices.camera) {
      this._selectedCam = event.devices.camera;
      this._callbacks.onCamUpdated?.(event.devices.camera as MediaDeviceInfo);
    }
    if (this._selectedMic?.deviceId !== event.devices.mic) {
      this._selectedMic = event.devices.mic;
      this._callbacks.onMicUpdated?.(event.devices.mic as MediaDeviceInfo);
    }
  }

  private handleDeviceError(ev: DailyEventObjectCameraError) {
    const generateDeviceError = (
      error: DailyCameraErrorObject<DailyCameraErrorType>
    ) => {
      const devices: DeviceArray = [];
      switch (error.type) {
        case "permissions": {
          error.blockedMedia.forEach((d) => {
            devices.push(d === "video" ? "cam" : "mic");
          });
          return new DeviceError(devices, error.type, error.msg, {
            blockedBy: error.blockedBy,
          });
        }
        case "not-found": {
          error.missingMedia.forEach((d) => {
            devices.push(d === "video" ? "cam" : "mic");
          });
          return new DeviceError(devices, error.type, error.msg);
        }
        case "constraints": {
          error.failedMedia.forEach((d) => {
            devices.push(d === "video" ? "cam" : "mic");
          });
          return new DeviceError(devices, error.type, error.msg, {
            reason: error.reason,
          });
        }
        case "cam-in-use": {
          devices.push("cam");
          return new DeviceError(devices, "in-use", error.msg);
        }
        case "mic-in-use": {
          devices.push("mic");
          return new DeviceError(devices, "in-use", error.msg);
        }
        case "cam-mic-in-use": {
          devices.push("cam");
          devices.push("mic");
          return new DeviceError(devices, "in-use", error.msg);
        }
        case "undefined-mediadevices":
        case "unknown":
        default: {
          devices.push("cam");
          devices.push("mic");
          return new DeviceError(devices, error.type, error.msg);
        }
      }
    };
    const deviceError = generateDeviceError(ev.error);
    // enableMic()/enableCam() set _micEnabled/_camEnabled optimistically,
    // but setLocalAudio()/setLocalVideo() are fire-and-forget — no promise,
    // no synchronous failure signal — so a failed request (blocked
    // permission, device in use, etc.) leaves that optimistic value wrong
    // with nothing to correct it: no track-started/stopped ever fires for
    // an operation that didn't actually take effect. This is the only
    // signal we get that the request failed, so resync from Daily's actual
    // state for whichever device(s) it implicates.
    if (deviceError.devices.includes("mic")) {
      this._micEnabled = this._daily.localAudio();
    }
    if (deviceError.devices.includes("cam")) {
      this._camEnabled = this._daily.localVideo();
    }
    deviceError.devices.forEach((d) => this._erroredDevices.add(d));
    this._callbacks.onDeviceError?.(deviceError);
  }

  /**
   * When a device starts after a camera-error, report it just as we do after
   * the initial permission grant: update both the device lists and the
   * selected device. These updates are what allow the client's mediaState
   * to recover from error, so we must report them explicitly rather than
   * relying on daily-js's device events.
   */
  private async _reportRecoveredDevice(kind: "mic" | "cam") {
    try {
      const [{ devices }, infos] = await Promise.all([
        this._daily.enumerateDevices(),
        this._daily.getInputDevices(),
      ]);
      if (kind === "mic") {
        this._callbacks.onAvailableMicsUpdated?.(
          devices.filter((d) => d.kind === "audioinput")
        );
        this._selectedMic = infos.mic;
        this._callbacks.onMicUpdated?.(infos.mic as MediaDeviceInfo);
      } else {
        this._callbacks.onAvailableCamsUpdated?.(
          devices.filter((d) => d.kind === "videoinput")
        );
        this._selectedCam = infos.camera;
        this._callbacks.onCamUpdated?.(infos.camera as MediaDeviceInfo);
      }
    } catch (e) {
      console.warn(`Failed to report the ${kind}`, e);
    }
  }

  private _handleLocalAudioLevel(ev: DailyEventObjectLocalAudioLevel) {
    this._callbacks.onLocalAudioLevel?.(ev.audioLevel);
  }

  private _handleRemoteAudioLevel(audioLevel: number) {
    this._callbacks.onRemoteAudioLevel?.(audioLevel, botParticipant());
  }

  protected async handleTrackStarted(event: DailyEventObjectTrack) {
    if (!event.participant?.local) return;
    if (event.type === "audio" || event.type === "video") {
      const kind = event.type === "audio" ? "mic" : "cam";
      if (this._erroredDevices.delete(kind)) {
        void this._reportRecoveredDevice(kind);
      }
    }
    if (event.track.kind === "audio") {
      this._micEnabled = true;
      if (this._mediaStreamRecorder) {
        const status = this._mediaStreamRecorder.getStatus();
        switch (status) {
          case "ended":
            try {
              await this._mediaStreamRecorder.begin(event.track);
              if (this._connected) {
                this._startRecording();
              }
            } catch (e) {
              // void. nothing to do.
            }
            break;
          case "paused":
            this._startRecording();
            break;
          case "recording":
          default:
            if (this._currentAudioTrack !== event.track) {
              await this._mediaStreamRecorder.end();
              try {
                await this._mediaStreamRecorder.begin(event.track);
                this._startRecording();
              } catch (e) {
                // void. nothing to do.
              }
            } else {
              console.warn(
                "track-started event received for current track and already recording"
              );
            }
            break;
        }
      }
      this._currentAudioTrack = event.track;
    } else if (event.track.kind === "video") {
      this._camEnabled = true;
    }
    this._callbacks.onTrackStarted?.(
      event.track,
      event.participant
        ? dailyParticipantToParticipant(event.participant)
        : undefined
    );
    if (isLocalTrackType(event.type)) {
      this._onTrackStarted?.(event.track, event.type);
    }
  }

  protected handleTrackStopped(event: DailyEventObjectTrack) {
    if (!event.participant?.local) return;
    if (event.track.kind === "audio") {
      this._micEnabled = false;
      if (
        this._mediaStreamRecorder &&
        this._mediaStreamRecorder.getStatus() === "recording"
      ) {
        this._mediaStreamRecorder.pause();
      }
    } else if (event.track.kind === "video") {
      this._camEnabled = false;
    }
    this._callbacks.onTrackStopped?.(
      event.track,
      event.participant
        ? dailyParticipantToParticipant(event.participant)
        : undefined
    );
    if (isLocalTrackType(event.type)) {
      this._onTrackStopped?.(event.track, event.type);
    }
  }
}

const dailyParticipantToParticipant = (p: DailyParticipant): Participant => ({
  id: p.user_id,
  local: p.local,
  name: p.user_name,
});

const botParticipant = () => ({
  id: "bot",
  local: false,
  name: "Bot",
});
