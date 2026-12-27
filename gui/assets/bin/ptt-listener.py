#!/usr/bin/env python3
"""Push-to-talk листенер для voice-input плагина (Linux / evdev).

Слушает клавиатуры (через /dev/input, без grab) и печатает в stdout:
  down   — нажаты левый Ctrl и правый Ctrl без других клавиш (начало захвата микрофона)
  start  — оба Ctrl удерживаются >= HOLD_DELAY без других клавиш (подтверждение)
  stop   — отпущен любой из двух Ctrl после подтверждения (отправка)
  cancel — отпущено раньше HOLD_DELAY или нажата другая клавиша (отмена без отправки)

Требует: пользователь в группе input, python3-evdev.
"""
import os
import select
import sys
import time

import evdev
from evdev import ecodes

HOLD_DELAY = float(os.environ.get("PTT_HOLD_DELAY", "0.3"))
LEFT_CTRL = ecodes.KEY_LEFTCTRL
RIGHT_CTRL = ecodes.KEY_RIGHTCTRL
MODS = {LEFT_CTRL, RIGHT_CTRL, ecodes.KEY_LEFTALT, ecodes.KEY_RIGHTALT} | {
    ecodes.KEY_LEFTSHIFT,
    ecodes.KEY_RIGHTSHIFT,
    ecodes.KEY_LEFTMETA,
    ecodes.KEY_RIGHTMETA,
    ecodes.KEY_CAPSLOCK,
}


def emit(line: str) -> None:
    try:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()
    except BrokenPipeError:
        raise SystemExit(0)


def is_keyboard(dev) -> bool:
    try:
        caps = dev.capabilities(absinfo=False)
        keys = set(caps.get(ecodes.EV_KEY, []))
    except Exception:
        return False
    return ecodes.KEY_A in keys and LEFT_CTRL in keys and RIGHT_CTRL in keys


def main() -> None:
    devices = {}
    pressed = set()

    # idle -> pending (down отправлен) -> active (start отправлен) -> idle
    state = "idle"
    since = None
    blocked = False
    last_rescan = 0.0

    def rescan():
        now = time.monotonic()
        for path in evdev.util.list_devices():
            if path in devices:
                continue
            try:
                dev = evdev.InputDevice(path)
                if is_keyboard(dev):
                    devices[path] = dev
            except Exception:
                pass
        for path, dev in list(devices.items()):
            try:
                dev.capabilities(absinfo=False)
            except Exception:
                try:
                    dev.close()
                except Exception:
                    pass
                devices.pop(path, None)
        return now

    def chord_state():
        chord = LEFT_CTRL in pressed and RIGHT_CTRL in pressed
        other = any(k not in MODS for k in pressed)
        return chord, other

    last_rescan = rescan()
    emit("ready")

    while True:
        now = time.monotonic()
        if now - last_rescan > 3.0:
            try:
                last_rescan = rescan()
            except Exception:
                last_rescan = now

        timeout = 0.1
        if state == "pending" and since is not None:
            timeout = max(0.0, min(timeout, HOLD_DELAY - (now - since)))
        try:
            readable, _, _ = select.select(list(devices.values()), [], [], timeout)
        except (OSError, ValueError):
            for dev in list(devices.values()):
                try:
                    dev.close()
                except Exception:
                    pass
            devices.clear()
            pressed.clear()
            state = "idle"
            since = None
            blocked = False
            last_rescan = 0.0
            continue

        for dev in readable:
            try:
                events = list(dev.read())
            except Exception:
                continue
            for ev in events:
                if ev.type != ecodes.EV_KEY or ev.value == 2:
                    continue
                code = ev.code
                if ev.value == 1:  # press
                    pressed.add(code)
                    if code == ecodes.KEY_ESC:
                        emit("escape")
                    chord, other = chord_state()
                    if code not in MODS and chord:
                        if state in ("pending", "active"):
                            state = "idle"
                            since = None
                            emit("cancel")
                        blocked = True
                    elif state == "idle" and not blocked and chord and not other:
                        state = "pending"
                        since = time.monotonic()
                        emit("down")
                elif ev.value == 0:  # release
                    pressed.discard(code)
                    if code == ecodes.KEY_LEFTCTRL:
                        emit("ctrl-left-up")
                    elif code == ecodes.KEY_RIGHTCTRL:
                        emit("ctrl-right-up")
                    chord, other = chord_state()
                    if not chord:
                        if state == "pending":
                            state = "idle"
                            since = None
                            emit("cancel")
                        elif state == "active":
                            state = "idle"
                            since = None
                            # stop-r: отпущена правая, левая ещё удерживается
                            # stop-l: отпущена левая, правая ещё удерживается
                            if ecodes.KEY_LEFTCTRL in pressed and ecodes.KEY_RIGHTCTRL not in pressed:
                                emit("stop-r")
                            elif ecodes.KEY_RIGHTCTRL in pressed and ecodes.KEY_LEFTCTRL not in pressed:
                                emit("stop-l")
                            else:
                                emit("stop")
                        blocked = False

        chord, other = chord_state()
        now = time.monotonic()
        if state == "pending":
            if not chord or other or blocked:
                state = "idle"
                since = None
                emit("cancel")
            elif since is not None and now - since >= HOLD_DELAY:
                state = "active"
                since = None
                emit("start")
        elif state == "idle" and not blocked and chord and not other:
            state = "pending"
            since = now
            emit("down")
        elif state == "active" and not chord:
            state = "idle"
            if ecodes.KEY_LEFTCTRL in pressed and ecodes.KEY_RIGHTCTRL not in pressed:
                emit("stop-r")
            elif ecodes.KEY_RIGHTCTRL in pressed and ecodes.KEY_LEFTCTRL not in pressed:
                emit("stop-l")
            else:
                emit("stop")
        elif not chord:
            blocked = False


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
