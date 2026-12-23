#!/usr/bin/env bash
# Установщик OpenCode Voice Input: копирует плагин в папку плагинов OpenCode
# (если запущен не оттуда) и раскладывает бинарники/скрипты/звуки в
# ~/.local/share/voice-input. Модели плагин скачает сам при первом запуске.
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
PLUGIN_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode/plugins/voice-input"
DATA_DIR="${VOICE_INPUT_DATA_DIR:-$HOME/.local/share/voice-input}"

if [ "$SRC_DIR" != "$PLUGIN_DIR" ]; then
  echo "Копирую плагин в $PLUGIN_DIR"
  mkdir -p "$(dirname "$PLUGIN_DIR")"
  rm -rf "$PLUGIN_DIR"
  cp -a "$SRC_DIR" "$PLUGIN_DIR"
fi

mkdir -p "$DATA_DIR/bin" "$DATA_DIR/models" "$DATA_DIR/sounds"
install -m 755 "$PLUGIN_DIR/gui/assets/bin/transcribe-cli" "$DATA_DIR/bin/transcribe-cli"
install -m 644 "$PLUGIN_DIR/gui/assets/bin/ptt-listener.py" "$DATA_DIR/bin/ptt-listener.py"
install -m 644 "$PLUGIN_DIR/gui/assets/bin/voice-recorder.py" "$DATA_DIR/bin/voice-recorder.py"
install -m 644 "$PLUGIN_DIR/gui/assets/sounds/start.wav" "$DATA_DIR/sounds/start.wav"
install -m 644 "$PLUGIN_DIR/gui/assets/sounds/stop.wav" "$DATA_DIR/sounds/stop.wav"

echo
echo "Проверка зависимостей:"
check() { if "$@" >/dev/null 2>&1; then echo "  OK: $*"; else echo "  НЕТ: $*"; fi; }
check python3 -c "import evdev"
check python3 -c "import pyaudio"
check ydotool
check paplay
check pactl
check curl
if id -nG "$USER" | grep -qw input; then echo "  OK: пользователь в группе input"; else echo "  ВНИМАНИЕ: пользователь $USER не в группе input (sudo usermod -aG input $USER, затем перелогиньтесь)"; fi
if [ ! -S "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/.ydotool_socket" ]; then echo "  ВНИМАНИЕ: ydotoold не запущен (systemctl --user enable --now ydotool.service или запустите ydotoold)"; fi

echo
echo "Готово. Перезапустите/подтвердите плагин в OpenCode Desktop."
echo "Данные: $DATA_DIR"
echo "Модели будут скачаны при первом запуске плагина (GigaAM ~255 МБ, Parakeet ~740 МБ)."
