# OpenCode Voice Input

[English version](README.en.md)

Офлайн голосовой ввод для **OpenCode Desktop (Rune)** без Handy и облачных сервисов.

- **Push-to-talk:** удерживай **левый Ctrl + правый Ctrl**, дождись сигнала «низкая → высокая», говори, отпусти любую из клавиш — сигнал «высокая → низкая», текст распознаётся и вставляется в композер. По умолчанию (`submitMode: "confirm"`) отправка происходит через 1 секунду; **Esc** отменяет отправку, оставляя текст в композере.
- **Индикатор:** плашка над композером всегда с микрофоном: `🎤 Голос` → `🎤 запись.` / `..` / `...` → `🎤 распознавание.` / `..` / `...`.
- **Распознавание:** локально на CPU через [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp):
  - **GigaAM v4 E2E-RNN-T Q8_0** (ru+en) — основной, очень быстрый (~0,2–0,5 с на фразу);
  - **Parakeet TDT 0.6B v3 Q8_0** — мультиязычный fallback и модель для принудительного режима (команда в палитре).
- **Озвучка ответов:** если финальный ответ ассистента — одно короткое предложение (≤ 220 символов, без блоков кода и таблиц), он читается через `piper-say` (голос настраивается).
- **Автозагрузка:** при старте плагин сам копирует недостающие бинарники/скрипты/звуки из `gui/assets/` в `~/.local/share/voice-input` и скачивает отсутствующие модели с Hugging Face (с проверкой SHA-256 и прогрессом).

## Требования

- Linux (используется `evdev` для глобального перехвата отпускания клавиш и PipeWire/PulseAudio).
- OpenCode Desktop / Rune с GUI-плагинами (контракт `1.22+`; проверялось на `opencode-rune 2.6.7`).
- Пользователь в группе `input` (`sudo usermod -aG input $USER`, затем перелогиниться).
- Python 3 с модулями `python3-evdev` и `python3-pyaudio`.
- `ydotool` + запущенный `ydotoold` (для отправки Enter после вставки текста).
- `pulseaudio-utils` (`paplay`, `pactl`), `curl`, coreutils (`stat`, `sha256sum`, `test`, `install`).
- Опционально: [piper](https://github.com/rhasspy/piper) и `~/.local/bin/piper-say` для озвучки ответов.

## Установка

```bash
# 1. Клонировать в папку плагинов OpenCode
git clone https://github.com/ALaBarbeRousse/opencode-voice-input.git \
  ~/.config/opencode/plugins/voice-input

# 2. (опционально) проверить зависимости и разложить ассеты
~/.config/opencode/plugins/voice-input/install.sh || true
```

При первом запуске OpenCode Desktop покажет запрос на включение плагина (capability `process`) — подтверди его. Недостающие скрипты/звуки/бинарь и модели скачаются автоматически при старте (GigaAM ~255 МБ + Parakeet ~740 МБ) с проверкой SHA-256 и тостом прогресса для моделей.

Если папка плагина называется иначе, укажи её в `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": ["./plugins/voice-input"]
}
```

или через options (например, чтобы зафиксировать язык интерфейса плагина):

```jsonc
{
  "plugins": [
    {
      "package": "./plugins/voice-input",
      "options": {
        "submitMode": "confirm",
        "confirmDelayMs": 1000,
        "rootDir": "/другой/путь/voice-input",
        "assetsDir": "/другой/путь/voice-input/assets",
        "piperSay": "/путь/piper-say",
        "piperVoice": "/путь/голос.onnx"
      }
    }
  ]
}
```

## Использование

- **Левый Ctrl + правый Ctrl** (удерживать ≥ 0,3 с): сигнал старта, запись, отпустить любую → сигнал окончания → распознавание → отправка.
- Если во время удержания нажать/отпустить что-то ещё (например, `Ctrl+Alt+T`) или быстро отпустить до подтверждения — запись отменяется без отправки.
- **Клик по плашке `🎤 Голос`** — то же самое мышью.
- **Режим отправки (`submitMode`):** `"confirm"` (по умолчанию — вставка, затем отправка через `confirmDelayMs` = 1000 мс, Esc отменяет), `"auto"` (отправка сразу), `"insert"` (только вставка, без отправки). Если за время подтверждения переключиться на другую сессию или окно, отправка отменяется.
- Команда в палитре **«Голосовой ввод: Parakeet (мультиязычный)»** — запись с принудительным Parakeet вместо авто-выбора.
- Работает только когда окно OpenCode в фокусе; при потере фокуса запись отменяется.

## Как это устроено

- `init.js` — GUI-плагин OpenCode: плашка в композере, PTT-логика, выбор модели, вставка/отправка текста, TTS-ответы, загрузка моделей.
- `gui/assets/bin/ptt-listener.py` — слушает клавиатуры через `/dev/input` (без grab) и печатает события `down/start/stop/cancel`.
- `gui/assets/bin/voice-recorder.py` — пишет микрофон через PyAudio в WAV 16 кГц моно; следит за `pactl subscribe` и сообщает `route-ready`, когда гарнитура переключилась в профиль с микрофоном.
- `gui/assets/bin/transcribe-cli` — бинарь, собранный из [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) v0.6.0 (CPU-only).
- `gui/assets/sounds/start.wav`, `stop.wav` — сигналы (две ноты: старт низкая→высокая, стоп высокая→низкая; стоп тише на 6 дБ).

Данные во время работы (`~/.local/share/rune-opencode.stable/plugin-data/voice-input/`):
- `recordings/rec-*.wav` — последние 10 записей;
- `last-run.json`, `last-send.json`, `last-cue-start.json`, `last-cue-stop.json` — диагностика.

Модели и бинарники после установки лежат в `~/.local/share/voice-input/`.

## Ограничения

- Только Linux (evdev-листенер; на macOS/Windows нужен другой способ ловить отпускание клавиш).
- GUI Plugin API OpenCode экспериментальный (контракт 1.22).
- Смешанные фразы «русский + технические английские термины» могут распознаваться с ошибками (GigaAM не поддерживает словарь терминов).
- Bluetooth-гарнитура при старте записи переключается A2DP → HFP: сигнал старта звучит через ~0,45 с после события смены профиля, когда SCO-линк успевает подняться.

## Лицензии

Код плагина — MIT (см. `LICENSE`). Сторонние компоненты перечислены в `THIRD-PARTY-NOTICES.md`.
