# OpenCode Voice Input

Offline push-to-talk voice input for **OpenCode Desktop (Rune)** — no Handy, no cloud services.

- **Push-to-talk:** hold **left Ctrl + right Ctrl**, wait for the "low → high" cue, speak, release either key — "high → low" cue, the text is recognized and inserted into the composer. By default (`submitMode: "confirm"`) it is submitted after 1 second; **Esc** cancels the submit and leaves the text in the composer.
- **Indicator:** the composer pill always has a microphone: `🎤 Voice` → `🎤 recording.` / `..` / `...` → `🎤 recognizing.` / `..` / `...`.
- **Recognition:** local CPU inference via [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp):
  - **GigaAM v4 E2E-RNN-T Q8_0** (ru+en) — primary model, very fast (~0.2–0.5 s per phrase);
  - **Parakeet TDT 0.6B v3 Q8_0** — multilingual fallback and the model used by the forced multilingual command in the palette.
- **Spoken replies:** if the assistant's final reply is a single short sentence (≤ 220 characters, no code blocks or tables), it is read aloud via `piper-say` (voice is configurable).
- **Auto-bootstrap:** on startup the plugin copies missing binaries/scripts/sounds from `gui/assets/` into `~/.local/share/voice-input` and downloads missing models from Hugging Face with SHA-256 verification and a progress toast.

## Requirements

- Linux (`evdev` is used to catch key release globally; PipeWire/PulseAudio for audio).
- OpenCode Desktop / Rune with GUI plugins (contract `1.22+`; tested on `opencode-rune 2.6.7`).
- Your user in the `input` group (`sudo usermod -aG input $USER`, then re-login).
- Python 3 with `python3-evdev` and `python3-pyaudio`.
- `ydotool` plus a running `ydotoold` (sends Enter after inserting the text).
- `pulseaudio-utils` (`paplay`, `pactl`), `curl`, coreutils (`stat`, `sha256sum`, `test`, `install`).
- Optional: [piper](https://github.com/rhasspy/piper) and `~/.local/bin/piper-say` for spoken replies.

## Installation

Via the OpenCode CLI (recommended):

```bash
opencode plugin add github:ALaBarbeRousse/opencode-voice-input
```

Or manually:

```bash
# 1. Clone into OpenCode's plugins directory
git clone https://github.com/ALaBarbeRousse/opencode-voice-input.git \
  ~/.config/opencode/plugins/voice-input

# 2. (optional) check dependencies and install assets
~/.config/opencode/plugins/voice-input/install.sh
```

On first launch OpenCode Desktop asks you to enable the plugin (capability `process`) — confirm it. Missing scripts/sounds/binary and models are downloaded automatically on startup (GigaAM ~255 MB + Parakeet ~740 MB) with SHA-256 verification and a progress toast for models.

If the plugin folder has a different name, reference it in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": ["./plugins/voice-input"]
}
```

Or pass options:

```jsonc
{
  "plugins": [
    {
      "package": "./plugins/voice-input",
      "options": {
        "lang": "en",
        "submitMode": "confirm",
        "confirmDelayMs": 1000,
        "rootDir": "/custom/path/voice-input",
        "assetsDir": "/custom/path/voice-input/gui/assets",
        "piperSay": "/path/to/piper-say",
        "piperVoice": "/path/to/voice.onnx"
      }
    }
  ]
}
```

`lang` can be `"ru"`, `"en"` or `"auto"` (default: follows the OpenCode interface language).

## Custom dictionary and corrections

File `~/.local/share/voice-input/dictionary.json` (created on startup, re-read on every dictation — no plugin reload needed):

```json
{
  "terms": ["Безье", "OpenCode"],
  "replace": {
    "Безе": "Безье",
    "Безья": "Безье",
    "Бедья": "Безье",
    "Bezya": "Безье",
    "Bizya": "Безье"
  }
}
```

- `terms` are passed to `transcribe-cli --vocabulary` for **Parakeet** (the model with vocabulary support). **GigaAM** in transcribe.cpp does not support hotwords or context prompts — use `replace` for it.
- `replace` is a post-processing step for any model: whole words, case-insensitive (keys are tried longest-first), each match is replaced with the given value. Handy for surnames, names, titles and terms.
- The same can be set in the plugin `options` in `opencode.jsonc`: `"vocabulary": ["Безье"]` and `"replacements": { "Безе": "Безье" }`.

## Usage

- **Left Ctrl + right Ctrl** (hold ≥ 0.3 s): start cue, recording, release either key → stop cue → recognition → submit.
- Pressing/releasing another key while holding (e.g. `Ctrl+Alt+T`), or releasing before confirmation, cancels the recording without sending.
- **Click the `🎤 Voice` pill** — same as the hotkey, by mouse.
- **Hold scenarios:**
  - release **right Ctrl** (left held) → recognition; if left is still held — **hold** mode: pressing right Ctrl records the next phrase and appends it as a **new sentence**; releasing left Ctrl during recognition (or while holding) **keeps the accumulated draft in the composer** without automatic submit (send it manually);
  - release **left Ctrl** (right held) → recognition; if right is still held — **hold** mode: pressing left Ctrl records the next phrase and appends it as a **new paragraph**; releasing right Ctrl (during recognition or while holding) **sends** the message (normal Enter);
  - pressing both Ctrl again when the composer already has text appends the recognized phrase as a **new paragraph**;
  - with `submitMode: "confirm"` the hold-right send also goes through the 1 s confirmation window with Esc cancel.
  - if no audio arrives from the microphone within 4 s (e.g. a wedged Bluetooth SCO transport), the plugin restarts the recorder and, for `bluez_input.*`, reconnects the headset via `bluetoothctl` before continuing.
- **Submit mode (`submitMode`):** `"confirm"` (default — insert, then submit after `confirmDelayMs` = 1000 ms, Esc cancels), `"auto"` (submit immediately), `"insert"` (insert only, no submit). If you switch to another session or window during confirmation, the submit is cancelled.
- Palette command **"Voice input: Parakeet (multilingual)"** — records and recognizes with Parakeet instead of auto-selection.
- Works only while the OpenCode window is focused; losing focus cancels the recording.

- If you switch to another session while recording or recognizing, the text is not inserted (a warning is shown) — repeat the dictation in the intended session.

## How it works

- `init.js` — OpenCode GUI plugin: composer pill, PTT state machine, model selection, text insertion/submission, TTS replies, model downloads, localization.
- `gui/assets/bin/ptt-listener.py` — reads keyboards via `/dev/input` (without grabbing) and prints `down/start/stop/cancel` events.
- `gui/assets/bin/voice-recorder.py` — records the microphone via PyAudio into 16 kHz mono WAV; watches `pactl subscribe` and reports `route-ready` when the headset has switched to the microphone (HFP) profile.
- `gui/assets/bin/transcribe-cli` — binary built from [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) v0.6.0 (CPU-only).
- `gui/assets/sounds/start.wav`, `stop.wav` — cues (two notes: start low→high, stop high→low; stop is 6 dB quieter).

Runtime data (`~/.local/share/rune-opencode.stable/plugin-data/voice-input/`):
- `recordings/rec-*.wav` — last 10 recordings;
- `last-run.json`, `last-send.json`, `last-cue-start.json`, `last-cue-stop.json` — diagnostics.

Models and binaries installed at runtime live in `~/.local/share/voice-input/`.

## Limitations

- Linux only (evdev listener; macOS/Windows need another way to catch key release).
- OpenCode GUI Plugin API is experimental (contract 1.22).
- Mixed "Russian + technical English terms" phrases may be misrecognized (GigaAM has no vocabulary biasing).
- A Bluetooth headset switches A2DP → HFP on recording start; the start cue plays ~0.45 s after the profile-change event so the SCO link has time to come up.

## License

Plugin code — MIT (see `LICENSE`). Third-party components are listed in `THIRD-PARTY-NOTICES.md`.
