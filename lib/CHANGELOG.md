# Changelog

## [0.2.5](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/transport-lib-v0.2.4...transport-lib-v0.2.5) (2026-12-09)


### Bug Fixes

* leave the mic off after a pre-join enableCam() on a transport without a cam ([72168e0](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/72168e0ccdbb4da4f67d0eec15679ebe8b3e665b))
* publish a LiveKit device still being acquired when connect() starts ([a9993a2](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/a9993a2263952a47388c3a077142ee48af078af7))
* report a device as granted once it recovers from an error ([942ca0c](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/942ca0c7a94e8bb74eedd99347788a085a96abdb))
* report whether the device is on from isMicEnabled / isCamEnabled ([988a49e](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/988a49e86df2f98c591a44fd460fa07a7ca97ebc))
* **small-webrtc-transport:** end a failed connection with disconnect(), as the other transports do ([c8dbbcf](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c8dbbcf4f4150a090adb9cac542621c5f2c90fb7))
* **small-webrtc-transport:** match the device contract ([44c2f6f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/44c2f6f99858bb98b9590cc118f17a1e50ba816c))
* **transport-lib:** match the device contract in DailyMediaManager ([7b9a391](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/7b9a391d1e26e660cc7d93f3e00ccb96b1707467))
* **transport-lib:** match the device contract in WavMediaManager ([59f54b0](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/59f54b0317c8fb2fb0da64e89ab9103b79164cb9))


### Miscellaneous Chores

* bump client-js dependencies to latest (1.19.0) and resolve vulnerabilities ([897213d](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/897213d6ee5f9699f4d58595cae3dcb895ea9f4f))

## [0.2.4](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/transport-lib-v0.2.3...transport-lib-v0.2.4) (2026-11-26)

### Other

* `@pipecat-ai/transport-lib` now requires `@pipecat-ai/client-js` `~1.18.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.18.x alongside this release. ([856af9f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/856af9f9eb692dc1d1f3fa28ee126445776778f0))

## [0.2.3](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/transport-lib-v0.2.2...transport-lib-v0.2.3) (2026-11-23)

### Bug Fixes

* Fixed bot audio going silent for the rest of the session after the first interruption when using `WavStreamPlayer` with untagged audio, which is how `@pipecat-ai/websocket-transport` plays bot audio. Interrupting now only drops the remaining chunks of an explicitly tagged track (the `trackId` passed to `add16BitPCM()`); untagged audio added after `interrupt()` plays on a new stream. ([eff3569](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/eff356914e81ddb2d23726970639522c88a1e4bf))

### Other

* `@pipecat-ai/transport-lib` now requires `@pipecat-ai/client-js` `~1.17.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.17.x alongside this release. ([9ac2741](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/9ac274142da27428c897e2a4e210412a2922257e))

## [0.2.2](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/transport-lib-v0.2.1...transport-lib-v0.2.2) (2026-10-29)

### Other

* `@pipecat-ai/transport-lib` now requires `@pipecat-ai/client-js` `~1.16.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.16.x alongside this release. ([c5465cd](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/c5465cddb143693cc1cac445b47c64e13af59ca4))

## [0.2.1](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/transport-lib-v0.2.0...transport-lib-v0.2.1) (2026-10-25)

### Changed

* `@pipecat-ai/transport-lib` now requires `@pipecat-ai/client-js` `~1.15.0` as a peer dependency. Upgrade `@pipecat-ai/client-js` to 1.15.x alongside this release. ([d2a5122](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/d2a51222639c6013e1202d74a6abea17204b41df))

## [0.2.0](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/transport-lib-v0.1.1...transport-lib-v0.2.0) (2026-10-16)

### Features

* report media support from each transport ([33dff50](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/33dff50eff8231ecd708e90a10a38104b25b5e0e))
* **transport-lib:** add mediaSupport to media managers ([55412ff](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/55412ffd8990142c20eddbee60146380001f01b6))

### Bug Fixes

* **transport-lib:** credit OpenAI's MIT license in wavtools ([6c2906f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/6c2906f6c4e49dfe11202d4f335e661ae598c850))
* **transport-lib:** credit OpenAI's MIT license in wavtools ([9d5e553](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/9d5e553561536a935c297b5bbbafb6a92e6c2af8))
* **transport-lib:** only claim screen share where the browser supports it ([d69d37b](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/d69d37b38e6b9be66091dc578e43eb11d00ce126))

### Other

* Bumped the `@pipecat-ai/client-js` peer dependency to `~1.14.0`. Projects using `@pipecat-ai/transport-lib` should upgrade `@pipecat-ai/client-js` to 1.14.x. ([6f1bf1a](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/6f1bf1a37e7077e54e27a92b810c1e146be781fe))
* `@pipecat-ai/transport-lib` now depends on `@daily-co/daily-js` `^0.94.0` (previously `^0.90.0`). `DailyMediaManager` uses this version. ([1ffa4f8](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/1ffa4f87edd988bf289768877c16c6d4dd37567d))

## [0.1.1](https://github.com/pipecat-ai/pipecat-client-web-transports/compare/transport-lib-v0.1.0...transport-lib-v0.1.1) (2026-09-15)


### Bug Fixes

* Fix issue where the DailyMediaManager would not resolve in conne… ([9f7a953](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/9f7a95350753dc75985ce2225495b3ca06a3bbcf))
* Fix issue where the DailyMediaManager.connect() would not resolve on second call ([dc935d3](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/dc935d3ad1ce76c401b24fc35ae338e3175fef07))
* Fix param types causing build warnings ([10635bf](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/10635bf0794502b5a2d9c33e7497f892cd1c4bd0))
* Fix param types causing build warnings ([efc3f45](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/efc3f45c46cbf05dfade3e48dc42924c43690460))
* Fixed issue with mute toggle states being delayed ([a4051c8](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/a4051c87d4aae2d1007e56400848d6f1efd34455))
* Fixed issue with mute toggle states being delayed ([51954df](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/51954df18f7f1f23b6965e863ac0425493f9be4d))
* The dailyMediaManager should use daily for speaker selection ([2ef388f](https://github.com/pipecat-ai/pipecat-client-web-transports/commit/2ef388fdbeefb004b330d81071928fbe5aaa7c30))
