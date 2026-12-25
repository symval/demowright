# Getting Started

## What is demowright?

Playwright plugin that overlays a visible cursor, keystroke badges, click ripples, and auto-slowdown into test video recordings. Makes videos readable by humans and AI.

## Installation

```bash
npm install demowright
```

## Four Integration Methods

### Method 1: Config helper (recommended)

Zero test file changes. Wrap your config with `withDemowright`:

```ts
import { defineConfig } from "@playwright/test";
import { withDemowright } from "demowright/config";

export default withDemowright(defineConfig({ use: { video: "on" } }));
```

### Method 2: CLI flag

Zero code changes at all:

```bash
NODE_OPTIONS="--require demowright/register" npx playwright test
```

### Method 3: Import replacement

```ts
import { test, expect } from "demowright"; // instead of @playwright/test
```

### Method 4: Programmatic

```ts
import { applyHud } from "demowright";

await applyHud(context, { cursor: true, keyboard: true, actionDelay: 150 });
```

## Configuration Options

All fields on `QaHudOptions` are optional — sensible defaults are built in.

| Option         | Type                                       | Default     | Description                        |
| -------------- | ------------------------------------------ | ----------- | ---------------------------------- |
| `cursor`       | `boolean`                                  | `true`      | Show cursor overlay                |
| `keyboard`     | `boolean`                                  | `true`      | Show keystroke display             |
| `cursorStyle`  | `'default' \| 'dot' \| 'crosshair'`       | `'default'` | Cursor appearance                  |
| `keyFadeMs`    | `number`                                   | `1500`      | Key badge fade time (ms)           |
| `actionDelay`  | `number`                                   | `120`       | Delay after each action (ms)       |
| `audio`        | `false \| string`                          | `false`     | Path to save WAV file              |
| `tts`          | `TtsProvider`                              | `false`     | TTS provider for `narrate()`       |
| `videoPreset`  | `string`                                   | `'veryfast'` | x264 preset for rendered MP4s     |
| `videoCrf`     | `number`                                   | `25`        | x264 CRF (lower = better, larger)  |

## Environment Variables

When using [Method 2](#method-2-cli-flag) or [Method 1](#method-1-config-helper-recommended), options are forwarded as environment variables:

| Variable              | Effect                                      |
| --------------------- | ------------------------------------------- |
| `QA_HUD`              | Set to `0` to disable the HUD entirely      |
| `QA_HUD_CURSOR`       | Set to `0` to hide the cursor overlay        |
| `QA_HUD_KEYBOARD`     | Set to `0` to hide the keystroke display     |
| `QA_HUD_DELAY`        | Override `actionDelay` (e.g. `200`)          |
| `QA_HUD_CURSOR_STYLE` | Override `cursorStyle` (`dot`, `crosshair`)  |
| `QA_HUD_KEY_FADE`     | Override `keyFadeMs` (e.g. `2000`)           |
| `QA_HUD_TTS`          | TTS URL template (`%s` is replaced by text)  |
| `QA_HUD_TTS_CACHE`    | Set to `0` to not keep TTS audio on disk     |
| `QA_HUD_VIDEO_PRESET` | Override `videoPreset` (e.g. `fast`)         |
| `QA_HUD_VIDEO_CRF`    | Override `videoCrf` (e.g. `28`)              |

## When MP4s Are Ready

With Methods 1 and 2, the MP4 of a finished test is encoded in the background while
the next test runs. The run waits for the remaining videos before it ends, unless you
interrupt it. To read one earlier, for example in `test.afterAll()`, wait for it:

```ts
import { flushRenders } from "demowright";

test.afterAll(async () => {
  await flushRenders();
  // MP4s of the tests in this file exist now
});
```

If a test closes a context itself, or with Methods 3 and 4, `context.close()` waits for
the MP4. When a context recorded several pages, the first is saved as `<name>.mp4` and
the others as `<name>-2.mp4`, `<name>-3.mp4`, and so on. A later page without any
sound while it was open gets no MP4.

## How It Works

1. **`addInitScript` listeners** — mouse, keyboard, and click event listeners are registered via `context.addInitScript()`. No DOM mutation, so they survive navigations and run before any page code.
2. **DOM injection after navigation** — on each page load, `page.evaluate()` creates the overlay elements (cursor SVG, key badge container, ripple canvas) and wires them to the listener state.
3. **`pointer-events: none` overlay** — all HUD elements sit in an absolutely-positioned layer with `pointer-events: none`, so they never interfere with the page under test.
4. **Action method wrapping for delays** — Playwright action methods (`click`, `fill`, `type`, etc.) are wrapped to insert a configurable delay after each call, giving the video encoder time to capture each step.

## What's Next?

- [Helpers API](./helpers.md) — `clickEl`, `typeKeys`, `moveTo`, and recording-only delays
- [Narration & Subtitles](./narration.md) — `narrate()`, `subtitle()`, `annotate()`
- [TTS Setup](./tts.md) — configuring text-to-speech providers
- [Audio Capture](./audio.md) — recording browser audio to WAV
- [Cursor & Keyboard](./cursor-keyboard.md) — cursor styles, key badges, click ripples
- [Wrapper Strategies](./wrapper.md) — making native Playwright calls show the HUD
- [Examples](../examples/) — 6 runnable demo scenarios
