# Changelog

All notable changes to **Pipecat MoqTransport** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.3.6...moq-transport-v0.4.0) (2026-12-09)

### Changed

* ⚠️ **Behavior change:** `enableCam()` now throws `UnsupportedFeatureError` instead of doing nothing, since MoQ carries no video. ([c43c88f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c43c88fe28edc4cd1169f60f05d6faca0274a274))
* `@pipecat-ai/moq-transport` now requires `@pipecat-ai/client-js` `~1.19.0` as a peer dependency. Upgrade your client to `1.19.x` alongside this release. ([72b50b2](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/72b50b2e9869fe4e2ae1ad1ac62482d1aff0944c))

### Bug Fixes

* leave the mic off after a pre-join enableCam() on a transport without a cam ([72168e0](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/72168e0ccdbb4da4f67d0eec15679ebe8b3e665b))
* **moq-transport:** match the device contract ([0782f2f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/0782f2fcd3ea355138c7836c7f44442aee4f74b9))
* report whether the device is on from isMicEnabled / isCamEnabled ([988a49e](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/988a49e86df2f98c591a44fd460fa07a7ca97ebc))
* The mic follows the `enableMic` client option instead of always starting on. `initDevices()` leaves an existing mic alone, `connect()` keeps the mic as it is, and `disconnect()` turns it off and reports the track as stopped. ([c43c88f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c43c88fe28edc4cd1169f60f05d6faca0274a274))
* The local mic track, selected mic and available mics are now reported through `onTrackStarted` / `onTrackStopped`, `onMicUpdated` and `onAvailableMicsUpdated`, and mic capture failures through `onDeviceError`. `enableMic(true)` retries a mic whose capture failed, and `isMicEnabled` reports `false` while capture is failing. ([c43c88f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c43c88fe28edc4cd1169f60f05d6faca0274a274), [33ae781](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/33ae781b4249223c1a25c8c5cf3073df309248b9))
* `getAllMics()` works before any device call and never prompts for permission. ([c43c88f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c43c88fe28edc4cd1169f60f05d6faca0274a274))

## [0.3.6](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.3.5...moq-transport-v0.3.6) (2026-11-26)

### Other

* `@pipecat-ai/moq-transport` now requires `@pipecat-ai/client-js` `~1.18.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.18.x alongside this release. ([856af9f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/856af9f9eb692dc1d1f3fa28ee126445776778f0))

## [0.3.5](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.3.4...moq-transport-v0.3.5) (2026-11-23)

### Other

* `@pipecat-ai/moq-transport` now requires `@pipecat-ai/client-js` `~1.17.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.17.x alongside this release. ([9ac2741](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/9ac274142da27428c897e2a4e210412a2922257e))

## [0.3.4](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.3.3...moq-transport-v0.3.4) (2026-11-16)

### Changed

* Raised the minimum versions of the Media-over-QUIC client libraries to their latest patch releases to pick up upstream bug fixes: `@moq/hang` `^0.5.4`, `@moq/net` `^0.4.7`, `@moq/publish` `^0.5.6`, and `@moq/watch` `^0.6.6`. ([98b7f73](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/98b7f732f8da96695d0d3dce951f220355bc741f))

## [0.3.3](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.3.2...moq-transport-v0.3.3) (2026-11-04)

### Bug Fixes

* A relay reconnect no longer stalls for over a minute when a redial gets no answer. Each attempt to reach the relay now has a deadline, 5 seconds and doubling up to 20, after which it is dialed again. `relayRetryTimeoutMs` (60 seconds by default) still bounds the whole outage, and as before it starts afresh when a page comes back from the back/forward cache. ([#244](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/244))
* `disconnect()` before the session is ready now stops a connection that is between attempts, instead of leaving it dialing. ([#244](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/244))
* When the relay stays unreachable for the whole window, the error now says how many attempts got no answer, for example `still unreachable after 60 s; 3 attempts got no answer`. ([#244](https://github.com/pipecat-ai/pipecat-client-web-transports/pull/244))

## [0.3.2](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.3.1...moq-transport-v0.3.2) (2026-10-29)

### Other

* `@pipecat-ai/moq-transport` now requires `@pipecat-ai/client-js` `~1.16.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.16.x alongside this release. ([c5465cd](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c5465cddb143693cc1cac445b47c64e13af59ca4))

## [0.3.1](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.3.0...moq-transport-v0.3.1) (2026-10-25)

### Changed

* `@pipecat-ai/moq-transport` now requires `@pipecat-ai/client-js` `~1.15.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.15.x alongside this release. ([d2a5122](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/d2a51222639c6013e1202d74a6abea17204b41df))

## [0.3.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.2.1...moq-transport-v0.3.0) (2026-10-17)

### Features

* `MoqTransport` now implements the `mediaSupport` getter, reporting that it carries the user's microphone and the bot's audio only; the camera, screen share, and bot video are reported as unsupported. Requires `@pipecat-ai/client-js` 1.14.0 or later. ([4fd131a](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/4fd131a658b1ffc2acedbe8cbc1504347f9e0c0c))

### Other

* Bumped the `@pipecat-ai/client-js` peer dependency to `~1.14.0`. Projects using `@pipecat-ai/moq-transport` should upgrade `@pipecat-ai/client-js` to 1.14.x. ([6f1bf1a](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/6f1bf1a37e7077e54e27a92b810c1e146be781fe))

## [0.2.1](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.2.0...moq-transport-v0.2.1) (2026-10-02)


### Bug Fixes

* **moq-transport:** keep trying to reach the relay for 60 seconds ([43b6060](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/43b6060b051510000e73ea26bd7d8ffade96d568))

## [0.2.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.1.1...moq-transport-v0.2.0) (2026-09-30)


### Features

* **moq-transport:** upgrade to @moq-dev 0.4 ([242dd8c](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/242dd8cb29cfc6087964bf6c00d9807a908b92e0))
* **moq-transport:** number transcript records and drop replays on resubscribe ([91476a3](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/91476a36324c357928affcac84fa3091125bdab5))
* **moq-transport:** send session-ending on disconnect and redial when the bot's tracks end without it ([f2ff607](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/f2ff6077a3cf27ca611925a45d8fc18e573e0c4a))


### Bug Fixes

* **moq-transport:** add _wasReady flag to handle moq-relay reconnects ([ba308e1](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/ba308e1424114142abf8130db22dd527f54407c2))
* **moq-transport:** hold client-ready until the bot audio subscription is live ([dc56c47](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/dc56c4700950ec55697705f3fb9f3f86f314eeb8))
* **moq-transport:** hold ready through relay reconnects ([f25ebc1](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/f25ebc159bd887e6023bff43d1ff0705243f5458))

## [0.1.1](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.1.0...moq-transport-v0.1.1) (2026-08-13)


### Bug Fixes

* moq transport ([61c4d97](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/61c4d97e9a062ee9cb2f6e6e6160243ad80124cd))
* wait for the bot's broadcast before subscribing to the transcript ([9ff8594](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/9ff8594ae6596f591d1f2507634b85acc108b84b))

## [0.1.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/moq-transport-v0.0.1...moq-transport-v0.1.0) (2026-07-16)

- Initial release of `@pipecat-ai/moq-transport`.
- Media-over-QUIC transport built on `@moq/net`, `@moq/publish`, `@moq/watch`, `@moq/json`, and `@moq/signals`.
- Microphone capture and Opus publish under `<namespace>/<clientId>`.
- Catalog-driven subscription to the bot broadcast at `<namespace>/<botId>`, with bounded-latency audio playback via `@moq/watch` (`Watch.Broadcast` + `Watch.Audio.Source`/`Decoder`/`Emitter`).
- Bidirectional RTVI message delivery over dedicated transcript tracks (`@moq/json` lossless append-log streams): bot→client events/transcripts, and client→bot messages including `client-ready`.
- WebTransport connection with WebSocket fallback (raced by `@moq/net`), and `serverCertificateHashes` support for self-signed dev relays.
