#!/usr/bin/env python3
"""Микрофонный рекордер для voice-input плагина (PyAudio -> WAV 16 кГц моно).

Управление — строками в stdin:
  start   — начать запись (callback-режим PyAudio), по первому чанку печатает "ready"
  stop    — остановить, сохранить WAV в out_dir, напечатать "saved <path>"
  cancel  — остановить и выбросить запись, напечатать "cancelled"
  quit    — выйти

Также печатает "route-ready", когда PipeWire переключил гарнитуру в профиль
с микрофоном (событие pactl subscribe; если профиль уже headset — сразу).

Устройство ввода: $VOICE_MIC_MATCH (подстрока имени; по умолчанию пусто —
системный источник по умолчанию). Если задано и не найдено — default.
"""
import os
import select
import subprocess
import sys
import threading
import time
import wave

import pyaudio

RATE = 16000
CHANNELS = 1
CHUNK = 1024

out_dir = sys.argv[1] if len(sys.argv) > 1 else "/tmp"
os.makedirs(out_dir, exist_ok=True)
mic_match = os.environ.get("VOICE_MIC_MATCH", "")

pa = pyaudio.PyAudio()
dev_index = None
dev_name = "default"
want = mic_match.strip().lower()
if want:
    try:
        for i in range(pa.get_device_count()):
            d = pa.get_device_info_by_index(i)
            if d.get("maxInputChannels", 0) > 0 and want in str(d.get("name", "")).lower():
                dev_index = i
                dev_name = d.get("name")
                break
    except Exception:
        pass

print_lock = threading.Lock()


def emit(line):
    with print_lock:
        try:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()
        except BrokenPipeError:
            os._exit(0)


emit(f"device {dev_index} {dev_name}")


class Session:
    def __init__(self):
        self.frames = []
        self.lock = threading.Lock()
        self.stop_ev = threading.Event()
        self.cancel = False
        self.error = None
        self.ready = False
        self.stream = None
        self.route_thread_started = False

    # --- фоновое ожидание смены профиля гарнитуры ---
    def watch_route(self):
        """Дождаться, пока PipeWire переключит гарнитуру в режим с микрофоном,
        и послать "route-ready"."""
        try:
            env = dict(os.environ, LC_ALL="C")
            cur = subprocess.run(
                ["pactl", "list", "cards"],
                capture_output=True, text=True, timeout=3, env=env,
            ).stdout
            active = ""
            in_card = False
            for line in cur.splitlines():
                if "Name: bluez_card" in line:
                    in_card = True
                elif in_card and "Active Profile:" in line:
                    active = line.split(":", 1)[1].strip().lower()
                    break
            if "headset" in active:
                emit("route-ready")
                return
            sub = subprocess.Popen(
                ["pactl", "subscribe"],
                stdout=subprocess.PIPE,
                text=True,
                bufsize=1,
                env=env,
            )
            deadline = time.time() + 2.0
            try:
                while time.time() < deadline and not self.stop_ev.is_set():
                    r, _, _ = select.select([sub.stdout], [], [], 0.1)
                    if not r:
                        continue
                    line = sub.stdout.readline()
                    if not line:
                        break
                    if "on sink" in line or "on card" in line:
                        break
            finally:
                try:
                    sub.terminate()
                    sub.wait(timeout=1)
                except Exception:
                    pass
        except Exception as e:
            emit("warning route-watch " + str(e).replace("\n", " "))
        emit("route-ready")

    # --- PortAudio callback (не блокируется, поэтому stop/cancel не зависают) ---
    def _cb(self, in_data, frame_count, time_info, status):
        if self.stop_ev.is_set():
            return (None, pyaudio.paComplete)
        if in_data:
            with self.lock:
                self.frames.append(bytes(in_data))
            if not self.ready:
                self.ready = True
                emit("ready")
                if not self.route_thread_started:
                    self.route_thread_started = True
                    threading.Thread(target=self.watch_route, daemon=True).start()
        return (None, pyaudio.paContinue)

    def start(self):
        try:
            self.stream = pa.open(
                format=pyaudio.paInt16,
                channels=CHANNELS,
                rate=RATE,
                input=True,
                input_device_index=dev_index,
                frames_per_buffer=CHUNK,
                stream_callback=self._cb,
            )
            self.stream.start_stream()
        except Exception as e:
            self.error = str(e)
            emit("error " + str(e).replace("\n", " "))

    def stop(self, cancel=False):
        self.cancel = cancel
        self.stop_ev.set()
        stream = self.stream
        self.stream = None
        if stream is not None:
            try:
                stream.stop_stream()
            except Exception as e:
                if not self.error:
                    self.error = str(e)
            try:
                stream.close()
            except Exception:
                pass
        if cancel:
            emit("cancelled")
            return
        if self.error:
            emit("error-saved " + self.error.replace("\n", " "))
            return
        try:
            with self.lock:
                data = b"".join(self.frames)
            path = os.path.join(out_dir, f"rec-{int(time.time() * 1000)}.wav")
            with wave.open(path, "wb") as w:
                w.setnchannels(CHANNELS)
                w.setsampwidth(2)
                w.setframerate(RATE)
                w.writeframes(data)
            emit("saved " + path)
        except Exception as e:
            emit("error " + str(e).replace("\n", " "))


session = None
for raw in sys.stdin:
    cmd = raw.strip()
    if cmd == "start":
        if session is not None:
            emit("error already-recording")
            continue
        session = Session()
        session.start()
    elif cmd == "stop":
        if session is not None:
            session.stop(cancel=False)
            session = None
    elif cmd == "cancel":
        if session is not None:
            session.stop(cancel=True)
            session = None
    elif cmd == "quit":
        if session is not None:
            session.stop(cancel=True)
            session = None
        break

try:
    pa.terminate()
except Exception:
    pass
