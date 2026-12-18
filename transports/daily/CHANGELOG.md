# Changelog

All notable changes to **Pipecat Daily WebRTC Transport** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.9.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.8.0...daily-transport-v1.9.0) (2026-12-18)

### Features

* `DailyTransport` now reports the Pipecat client library and version to Daily when joining, so they show up in Daily's call logs. They're sent as `pipecat_library` and `pipecat_library_version` in Daily's `aboutClient` join option and merged with any `aboutClient` your app already passes in its Daily options. This needs a `@pipecat-ai/client-js` release that sets `Transport.aboutClient` ([pipecat-client-web#317](https://github.com/pipecat-ai/pipecat-client-web/pull/317)); with older versions nothing extra is sent. ([43eab1b](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/43eab1bef0523ec2f32485a50ebd2081500c34a2))

### Changed

* `@pipecat-ai/daily-transport` now requires `@pipecat-ai/client-js` `~1.20.0` as a peer dependency (previously `~1.19.0`). Upgrade `@pipecat-ai/client-js` to `1.20.x` alongside this release. ([e024957](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/e0249577e6ae1e01b36f77070c22e959713c49bf))

### Other

* Bumped the `@daily-co/daily-js` dependency to `^0.96.0`. If your app also depends on `@daily-co/daily-js` directly, upgrade it to 0.96.x so only one copy is installed. ([e486471](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/e486471b0a0dd3d1b336325e6d53731edd41947a))

## [1.8.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.7.4...daily-transport-v1.8.0) (2026-12-09)

### Changed

* `@pipecat-ai/daily-transport` now requires `@pipecat-ai/client-js` `~1.19.0` as a peer dependency. Upgrade your client to `1.19.x` alongside this release. ([72b50b2](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/72b50b2e9869fe4e2ae1ad1ac62482d1aff0944c))

### Bug Fixes

* Fixed `mediaState` staying `blocked` after the user allows a blocked mic or camera and the app turns it back on with `enableMic(true)` or `enableCam(true)`. The transport now reports the device list and the selected device again once the device starts. ([#297](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/297))
* `enableMic()` / `enableCam()` work before `initDevices()` or `connect()`: turning a device on starts just that device, and toggles made while daily-js is loading are applied once it has loaded. They no longer change the `startAudioOff` / `startVideoOff` options, so `initDevices()` still applies the `enableMic` / `enableCam` flags. `connect()` joins with the devices in their current state, `initDevices()` leaves already-running devices alone, and `disconnect()` marks both devices off. ([#279](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/279))
* Fixed `connect()` never finishing when the bot joins but never publishes a track. `sendReadyMessage()` now waits at most 20 seconds for the bot's media, then logs a warning and sends `client-ready` anyway. ([#296](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/296))
* Fixed a disconnect while waiting for the bot's media leaving a listener behind that could mark a later session `ready`. Disconnecting, leaving the meeting or a fatal error now ends the wait without sending `client-ready`. ([#296](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/296))

## [1.7.4](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.7.3...daily-transport-v1.7.4) (2026-11-26)

### Other

* `@pipecat-ai/daily-transport` now requires `@pipecat-ai/client-js` `~1.18.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.18.x alongside this release. ([856af9f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/856af9f9eb692dc1d1f3fa28ee126445776778f0))

## [1.7.3](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.7.2...daily-transport-v1.7.3) (2026-11-23)

### Other

* `@pipecat-ai/daily-transport` now requires `@pipecat-ai/client-js` `~1.17.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.17.x alongside this release. ([9ac2741](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/9ac274142da27428c897e2a4e210412a2922257e))

## [1.7.2](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.7.1...daily-transport-v1.7.2) (2026-10-29)

### Other

* `@pipecat-ai/daily-transport` now requires `@pipecat-ai/client-js` `~1.16.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.16.x alongside this release. ([c5465cd](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c5465cddb143693cc1cac445b47c64e13af59ca4))

## [1.7.1](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.7.0...daily-transport-v1.7.1) (2026-10-25)

### Changed

* `@pipecat-ai/daily-transport` now requires `@pipecat-ai/client-js` `~1.15.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.15.x alongside this release. ([d2a5122](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/d2a51222639c6013e1202d74a6abea17204b41df))

## [1.7.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.9...daily-transport-v1.7.0) (2026-10-16)

### Features

* `DailyTransport` now implements the `mediaSupport` getter, reporting that it carries the user's microphone and camera and the bot's audio and video, plus screen share where the browser can share a screen. `PipecatClient.mediaSupport` combines this with what the bot supports so your UI can hide controls that can't work. Requires `@pipecat-ai/client-js` 1.14.0 or later. ([24829e8](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/24829e8d60ada336fe9fd48e5bc3e0cd8e3adc8b))

### Bug Fixes

* Fixed `onLocalAudioLevel` and `onRemoteAudioLevel` never firing when `DailyTransport` connected without running `initDevices()` first, such as when the client starts with `enableMic: false` and `enableCam: false`, and on every reconnect after a `disconnect()`. The audio level observers now also start after a successful join, skipping any that are already running. If an observer can't start, the transport logs a warning instead of failing `connect()` or `initDevices()`. ([c69b589](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c69b589160cf994b7b476bba685b7c83f9b8cdde), [1ec396f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/1ec396f99f1feca64148334b0ddcee9bdb33254a))

### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @pipecat-ai/transport-lib bumped from ^0.1.0 to ^0.2.0

### Other

* Bumped the `@pipecat-ai/client-js` peer dependency to `~1.14.0`. Projects using `@pipecat-ai/daily-transport` should upgrade `@pipecat-ai/client-js` to 1.14.x. ([6f1bf1a](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/6f1bf1a37e7077e54e27a92b810c1e146be781fe))
* `@pipecat-ai/daily-transport` now depends on `@daily-co/daily-js` `^0.94.0` (previously `^0.90.0`). ([1ffa4f8](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/1ffa4f87edd988bf289768877c16c6d4dd37567d))

## [1.6.9](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.8...daily-transport-v1.6.9) (2026-09-15)


### Bug Fixes

* Fixed issue with mute toggle states being delayed ([51954df](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/51954df18f7f1f23b6965e863ac0425493f9be4d))

## [1.6.8](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.7...daily-transport-v1.6.8) (2026-07-16)


### Miscellaneous Chores

* Bump client-js dependency for all transports to 1.13.0

## [1.6.7](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.6...daily-transport-v1.6.7) (2026-06-19)


### Miscellaneous Chores

* Bump client-js dependency for all transports to 1.12.0 ([ef7a2c3](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/ef7a2c30f3082d5433e8b0c0423e732a13e5a95f))

## [1.6.6](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.5...daily-transport-v1.6.6) (2026-06-03)


### Miscellaneous Chores

* Bump client-js dependency for all transports to 1.11.0 ([8a38dab](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/8a38dab477191d4ce2bc31e9f4f40b49da921771))

## [1.6.5](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.4...daily-transport-v1.6.5) (2026-05-27)


### Miscellaneous Chores

* Bump client-js dependency for all transports to 1.10.0 ([7cfe831](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/7cfe83100d4e9f2f598db5013833444fccd5257e))

## [1.6.4](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.3...daily-transport-v1.6.4) (2026-05-15)


### Miscellaneous Chores

* Bump client-js dependency to latest 1.9.0 and clean up changelogs ([fe9347f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/fe9347f73493d2b64a1304a9c6f80ce84fa721a3))
* bump daily-js to latest 0.90.0 ([5f05e59](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/5f05e599ae5f3a1d2c1403c662ad4f81914bed41))

## [1.6.3](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.2...daily-transport-v1.6.3) (2026-05-08)


### Miscellaneous Chores

* Bump client-js dependencies to lastest 1.8.0 ([72c2026](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/72c20269539367048c923b6afa3e9e5bad41f933))

## [1.6.2](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.1...daily-transport-v1.6.2) (2026-05-06)


### Bug Fixes

* persist enableMic/enableCam across the pre-session boundary ([6cf0d9a](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/6cf0d9a6337b7fc4fe04d440809234f82c734c81))
* persist enableMic/enableCam preference across the pre-session boundary ([610b7e3](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/610b7e3f17f23c5c5b507e4821c71a7be32eeafd))

## [1.6.1](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/daily-transport-v1.6.0...daily-transport-v1.6.1) (2026-03-24)

### Changed

- Bump daily-js version dependency to 0.89.1
- Bump client-js version to work with latest 1.7.0 and support latest features

### Bug Fixes

- add exports map for proper ESM/CJS resolution ([bd53457](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/bd53457d82df32117d2bba09261e1763593c6a42))
- Added error handling around `daily.sendAppMessage`
- Set `_maxMessageSize` to the underlyling daily instance's max size (defaults to 10MB)

## [1.6.0]

- Bump client-js version to work with latest 1.6.0 and support latest features

## [1.5.0]

- Bump client-js version to work with latest 1.5.0 and support latest features

## [1.4.1]

- Bump daily-js version dependency to 0.84.0

## [1.4.0]

- Enable useDevicePreferenceCookies to store preferred devices by default
- Bump client-js version to work with latest 1.4.0 and support latest features

## [1.3.0]

- Bump client-js version to work with latest 1.3.0 and support latest features

## [1.2.1]

- Bump daily-js version dependency to 0.83.1 to get Chrome 140 fix

## [1.2.0]

- Add support for current PipecatCloud and Pipecat runners which pass `dailyRoom` and `dailyToken`

## [1.1.0]

- Add support for generating `onDeviceError` callbacks/events when receiving a camera or speaker error.

## [1.0.0]

- PipecatClient and Transport 1.0.0 Updates:
  See [the migration guide](https://docs.pipecat.ai/client/js/migration-guide) for details
  - Updated DailyTransport to PipecatClient 1.0.0 changes, which include:
    - Updating naming/dependencies from RTVIClient -> PipecatClient
    - Added AudioBufferingStarted/Stopped events to allowable base callbacks, making registering for these events simpler and done in the same way you register for other RTVI events.
    - Modified connect() to follow the new pattern of providing connection details at the time of connection vs. constructor
    - Added validation for connection parameters
- New `getSessionInfo()` method returns the [Daily meeting session summary](https://docs.daily.co/reference/daily-js/instance-methods/meeting-session-summary#main) making it easier to dynamically grab the session id for the Daily call.

## [0.4.0]

- Bumped dependency to @pipecat-ai/client-js@~0.4.0

## [0.3.10]

- Fix an issue where iOS devices have ~500ms of audio cut off after declaring
  that the track state is playable.

## [0.3.9]

DO NOT USE

## [0.3.8]

- Fix issue resulting in the camera starting despite enableCam setting.

## [0.3.7]

- Added support for disconnecting the client if the Daily call errors out.

## [0.3.6]

### Fixed

- Fixed an issue where the transport could call `clientReady()` multiple times,
  once for each `track-started` event. Now, `clientReady()` is called for the
  first track only.

- Added support for buffering audio until the bot is ready using the
  `bufferLocalAudioUntilBotReady` property. Once the bot is ready, the buffered
  audio will be sent, allowing the user to begin speaking before the bot has
  joined the call.

## [0.3.4] - 2024-12-16

### Added

- Screen sharing support
  - Added `startScreenShare` and `stopScreenShare` methods
  - Added `isSharingScreen` getter property

## [0.3.3] - 2024-12-11

- Fixed READMEs

## [0.3.2] - 2024-12-11

- Added new abstract `RealtimeWebsocketTransport` class for direct
  voice-to-voice transports

- Added new `GeminiLiveWebsocketTransport`

- Added [basic example](./examples/geminiMultiModalLive) for using
  `GeminiLiveWebsocketTransport`

## [0.2.3] - 2024-12-06

### Fixed

- Added missing event support for managing audio speakers

## [0.2.2] - 2024-11-12

### Added

- Implemented log levels as part of `realtime-ai` package.

## [0.2.1] - 2024-10-28

- Version bump to align with core `realtime-ai` package.
