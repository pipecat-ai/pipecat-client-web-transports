# Changelog

All notable changes to **Pipecat LiveKit Transport** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/livekit-transport-v1.1.4...livekit-transport-v1.2.0) (2026-12-09)

### Changed

* `sendReadyMessage()` no longer rejects when the room disconnects while it waits for the bot's media. It now returns without sending `client-ready`, and `PipecatClient` fails `connect()` on the disconnect itself. ([#296](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/296))
* `@pipecat-ai/livekit-transport` now requires `@pipecat-ai/client-js` `~1.19.0` as a peer dependency. Upgrade your client to `1.19.x` alongside this release. ([72b50b2](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/72b50b2e9869fe4e2ae1ad1ac62482d1aff0944c))

### Bug Fixes

* **livekit-transport:** match the device contract ([b598d60](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/b598d609476a072404ef7ec0e8ba5365bd37afee))
* report a device as granted once it recovers from an error ([942ca0c](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/942ca0c7a94e8bb74eedd99347788a085a96abdb))
* report whether the device is on from isMicEnabled / isCamEnabled ([988a49e](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/988a49e86df2f98c591a44fd460fa07a7ca97ebc))
* Fixed the device list not being reported again when a blocked mic or camera recovers, or when a device is first picked. The transport now reports it alongside the selected device. ([#297](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/297))
* `initDevices()` acquires devices by the `enableMic` / `enableCam` flags again, including after a disconnect or a pre-connect `enableMic(false)`, and leaves devices that are already running alone. A toggle made while a device is still being acquired is no longer lost, and two quick `enableMic(true)` calls no longer acquire two tracks. ([5c8680a](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/5c8680aff1b1bd62003915a9d814756dacd4dcc1))
* `isMicEnabled` / `isCamEnabled` report whether each device is on: the requested state right after a call, `false` when acquisition fails, and the actual track state when a toggle fails. Both start `false` until the first device call. ([5c8680a](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/5c8680aff1b1bd62003915a9d814756dacd4dcc1), [33ae781](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/33ae781b4249223c1a25c8c5cf3073df309248b9))
* Fixed `connect()` never finishing when the bot joins but never publishes a track. `sendReadyMessage()` now waits at most 20 seconds for the bot's mic or camera track, then logs a warning and sends `client-ready` anyway. ([#296](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/296))

## [1.1.4](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/livekit-transport-v1.1.3...livekit-transport-v1.1.4) (2026-11-26)

### Other

* `@pipecat-ai/livekit-transport` now requires `@pipecat-ai/client-js` `~1.18.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.18.x alongside this release. ([856af9f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/856af9f9eb692dc1d1f3fa28ee126445776778f0))

## [1.1.3](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/livekit-transport-v1.1.2...livekit-transport-v1.1.3) (2026-11-23)

### Other

* `@pipecat-ai/livekit-transport` now requires `@pipecat-ai/client-js` `~1.17.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.17.x alongside this release. ([9ac2741](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/9ac274142da27428c897e2a4e210412a2922257e))

## [1.1.2](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/livekit-transport-v1.1.1...livekit-transport-v1.1.2) (2026-10-29)

### Other

* `@pipecat-ai/livekit-transport` now requires `@pipecat-ai/client-js` `~1.16.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.16.x alongside this release. ([c5465cd](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c5465cddb143693cc1cac445b47c64e13af59ca4))

## [1.1.1](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/livekit-transport-v1.1.0...livekit-transport-v1.1.1) (2026-10-25)

### Changed

* `@pipecat-ai/livekit-transport` now requires `@pipecat-ai/client-js` `~1.15.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.15.x alongside this release. ([d2a5122](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/d2a51222639c6013e1202d74a6abea17204b41df))

## [1.1.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/livekit-transport-v1.0.0...livekit-transport-v1.1.0) (2026-10-17)

### Features

* `LiveKitTransport` now implements the `mediaSupport` getter, reporting that it carries the user's microphone and camera and the bot's audio and video, plus screen share where the browser can share a screen. `PipecatClient.mediaSupport` combines this with what the bot supports so your UI can hide controls that can't work. Requires `@pipecat-ai/client-js` 1.14.0 or later. ([9b4eefc](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/9b4eefce744f36e69acc7e4c4c52425efb18237b))

### Other

* Bumped the `@pipecat-ai/client-js` peer dependency to `~1.14.0`. Projects using `@pipecat-ai/livekit-transport` should upgrade `@pipecat-ai/client-js` to 1.14.x. ([6f1bf1a](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/6f1bf1a37e7077e54e27a92b810c1e146be781fe))

## [1.0.0] - 2026-01-18

### Added

- Initial release of `@pipecat-ai/livekit-transport`
- WebRTC transport implementation using LiveKit infrastructure
- Complete device management for microphone, camera, and speaker
- Support for flexible authentication via `authUrl` or direct `url`/`token`
- Screen sharing functionality
- Real-time messaging via LiveKit data channels
- Comprehensive event handling for all LiveKit room events
- Participant tracking and management
- Transport state management aligned with Pipecat transport lifecycle
- Full TypeScript type definitions
- Integration with `@pipecat-ai/client-js` v1.13.0+

### Features

- 🎥 Camera device management with hot-swapping
- 🎤 Microphone input handling with device switching
- 🔊 Speaker output control
- 📡 WebRTC connection management via LiveKit SDK
- 🤖 Bot participant identification and tracking
- 📺 Screen sharing with audio support
- 💬 Real-time messaging and data channel communication
- 🔐 Flexible authentication methods (auth URL or direct credentials)
- ⚡ Automatic device enumeration and change detection
- 🎯 Proper synchronization of device states

### Dependencies

- `livekit-client`: ^2.17.0
- `@pipecat-ai/client-js`: ^1.13.0 (peer dependency)
