# Changelog

All notable user-facing changes to Usage Auto Resume are documented in this file.

## Unreleased

### Added

- A **Time format** setting (Auto, 12-hour or 24-hour) that applies to every clock time the plugin shows; Auto follows the device locale
- Live OMP usage, quota warnings and composer pills, saved reset confirmation and an explicit fallback model switch with a return shortcut
- An **Automatically use saved resets** setting, off by default. When on, a waiting resume that is at least five minutes from its normal reset, outside snooze and quiet hours, spends one saved reset and continues; each reservation time is tried once and a failure leaves the normal resume in place
- Usage cards show each account's email instead of a hash tag. The email appears only on the plugin's own screens and is never logged
- Session diagnostics, per-upstream switches, adjustable retry and reset times, quiet hours and snooze
- Schedule and activity filters, delivery statistics, notifications and automatic checks for missed stops every ten minutes
- Oh My Pi resumes after the upstream provider's usage windows reset, checked with `omp usage`, or following the limit message where Oh My Pi has no usage report for that provider. A bare model id without a provider prefix is resolved through Oh My Pi's model catalog

### Changed

- Rebuilt every surface — Auto Resume dashboard, settings (now with section navigation), composer panel, inline editors, fallback picker and pills — around a new layout and visual system with stronger hierarchy, softer surfaces, clearer actions and updated quota meters
- Improved missed-stop recovery: structured provider errors up to 4,000 characters can carry a limit stop, and the startup scan now also reads the timeline when a saved generic error hides the closing notice

### Removed

- Removed non-OMP providers; the plugin is OMP-only. Codex, Claude, Antigravity, OpenCode, Pi and GitHub Copilot CLI agents are no longer resumed, and the plugin no longer reads their logins, keychains or databases. ChatGPT, Claude and OpenCode Go remain as upstream routes inside Oh My Pi
- Removed the account email and CLI type from the provider list, and the `test:native` script

## 1.4.5 - 2026-12-13

### Changed

- Changed the plugin to build against the Paseo 0.21 SDK; Paseo `>=0.16.0` hosts are still supported (#54)

### Fixed

- Fixed a limit stop missed while the plugin was not running being lost when Paseo 0.21 had closed the agent before the plugin started again; the startup scan now also recovers a closed agent from its saved limit error (#54)
- Fixed the **Auto Resume** screen and the conversation's **Auto Resume** button showing an outdated schedule after Paseo 0.21 reconnected to the same host, until the next change or the two-minute refresh (#54)

## 1.4.4 - 2026-12-08

### Fixed

- Fixed the extra instructions **Save** button in a conversation's **Auto Resume** panel being cut off and unreachable on short windows in Paseo 0.20 (#52)

## 1.4.3 - 2026-12-07

### Changed

- Changed the plugin to build against the Paseo 0.19 SDK; Paseo `>=0.16.0` hosts are still supported (#50)

### Fixed

- Fixed a second continue being sent to a conversation after a Paseo 0.19 daemon crash, when the prompt sent before the crash was recorded only in the conversation's timeline (#50)
- Fixed a conversation that switched provider on Paseo 0.19 getting a reservation from a late limit of the provider it left, or carrying over that provider's reservation, retry count or session (#50)

## 1.4.2 - 2026-11-28

### Added

- Added OpenCode Go usage checks with the OpenCode Console API key, falling back to the `opencode-go` key or `auth.json` only when the Console key is rejected (#46)

### Changed

- Changed Antigravity resumes to follow the limit notice and its bounded 15/30/60-minute retries instead of running `agy -p /usage` before sending (#46)
- Changed the plugin to Paseo's current hook and UI APIs, replacing the ones Paseo 0.18 deprecates (#46)

### Fixed

- Fixed Paseo-managed subagents being resumed on their own after a usage limit; their earlier reservations are canceled as `subagent managed by parent` (#45)
