#!/usr/bin/env python3
"""Микрофонный рекордер для voice-input плагина (PyAudio -> WAV 16 кГц моно).

Управление — строками в stdin:
  start   — начать запись в фоне (callback-режим PyAudio), по первому чанку "ready"
  stop    — остановить, сохранить WAV в out_dir, напечатать "saved <path>"
  cancel  — остановить и выбросить запись, напечатать "cancelled"
  quit    — выйти

Все блокирующие операции PortAudio (open/start/stop/close) выполняются в
фоновых потоках, поэтому главный цикл никогда не зависает: stop/cancel всегда
отвечают сразу, а если закрытие потока зависло — процесс сам перезапустится
(его поднимет плагин).

Также печатает "route-ready", когда PipeWire переключил гарнитуру в профиль
с микрофоном (событие pactl subscribe; если профиль уже headset — сразу).

Устройство ввода: $VOICE_MIC_MATCH (подстрока имени; по умолчанию пусто —
системный источник по умолчанию). Если задано и не найдено — default.
"""
import json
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
CLOSE_TIMEOUT = 1.5

out_dir = sys.argv[1] if len(sys.argv) > 1 else "/tmp"
os.makedirs(out_dir, exist_ok=True)
mic_match = os.environ.get("VOICE_MIC_MATCH", "")

pa = pyaudio.PyAudio()
dev_index = None
dev_name = "default"
want = mic_match.strip()
if not want:
    # Берём имя текущего системного источника (PipeWire/Pulse) и открываем
    # именно его, а не ALSA-овский "default": при переключении Bluetooth-профиля
    # это надёжнее и не даёт молчаливых нулевых потоков.
    try:
        r = subprocess.run(
            ["pactl", "get-default-source"],
            capture_output=True, text=True, timeout=2,
        )
        if r.returncode == 0:
            want = r.stdout.strip()
    except Exception:
        pass
if want:
    try:
        for i in range(pa.get_device_count()):
            d = pa.get_device_info_by_index(i)
            name = str(d.get("name", ""))
            if d.get("maxInputChannels", 0) > 0 and (
                name == want or want.lower() in name.lower()
            ):
                dev_index = i
                dev_name = name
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

# --- Управление профилем Bluetooth-карты (A2DP <-> HFP) ---
# Автоматическое переключение при открытии микрофона занимает ~1.5 c;
# явный pactl set-card-profile переключает за ~0.15 c.
bluez_card = None
try:
    src_name = want if want else (dev_name or "")
    # dev_name для дефолтного bluez-источника выглядит как
    # "bluez_input.70:99:1C:91:26:78"
    if src_name.startswith("bluez_input."):
        mac = src_name[len("bluez_input."):]
        bluez_card = "bluez_card." + mac.replace(":", "_")
except Exception:
    bluez_card = None

_env_c = dict(os.environ, LC_ALL="C")
_restore_lock = threading.Lock()
_restore_timer = None


def get_card_profile(card):
    try:
        out = subprocess.run(
            ["pactl", "list", "cards"],
            capture_output=True, text=True, timeout=3, env=_env_c,
        ).stdout
    except Exception:
        return None
    in_card = False
    for line in out.splitlines():
        if "Name: bluez_card" in line and card in line:
            in_card = True
        elif in_card and "Active Profile:" in line:
            return line.split(":", 1)[1].strip()
    return None


def set_card_profile(card, profile):
    try:
        subprocess.run(
            ["pactl", "set-card-profile", card, profile],
            capture_output=True, text=True, timeout=3, env=_env_c,
        )
    except Exception:
        pass


PROFILE_STATE = os.path.join(
    os.environ.get("XDG_STATE_HOME", os.path.expanduser("~/.local/state")),
    "voice-input", "recorder-profile.json",
)


def load_saved_profile(card):
    try:
        with open(PROFILE_STATE, encoding="utf-8") as fh:
            data = json.load(fh)
        if data.get("card") == card and data.get("profile"):
            return str(data["profile"])
    except Exception:
        pass
    return None


def save_saved_profile(card, profile):
    try:
        os.makedirs(os.path.dirname(PROFILE_STATE), exist_ok=True)
        tmp = PROFILE_STATE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"card": card, "profile": profile}, fh)
        os.replace(tmp, PROFILE_STATE)
    except Exception:
        pass


def clear_saved_profile():
    try:
        os.unlink(PROFILE_STATE)
    except Exception:
        pass


def cancel_pending_restore():
    global _restore_timer
    with _restore_lock:
        if _restore_timer is not None:
            _restore_timer.cancel()
            _restore_timer = None


def schedule_restore(prev_profile, delay=0.6):
    global _restore_timer
    if not bluez_card or not prev_profile:
        return

    def do_restore():
        set_card_profile(bluez_card, prev_profile)
        clear_saved_profile()

    with _restore_lock:
        if _restore_timer is not None:
            _restore_timer.cancel()
        t = threading.Timer(delay, do_restore)
        t.daemon = True
        _restore_timer = t
        t.start()


def recover_saved_profile():
    """Вернуть A2DP, если прошлый процесс был убит до восстановления профиля."""
    if not bluez_card:
        return
    saved = load_saved_profile(bluez_card)
    if not saved:
        return
    cur = get_card_profile(bluez_card)
    if cur and "headset" in cur.lower():
        set_card_profile(bluez_card, saved)
    clear_saved_profile()


recover_saved_profile()


class Session:
    def __init__(self, gen=0):
        self.gen = gen
        self.frames = []
        self.lock = threading.Lock()
        self.state_lock = threading.Lock()
        self.restore_lock = threading.Lock()
        self.stop_ev = threading.Event()
        self.cancel = False
        self.error = None
        self.ready = False
        self.stream = None
        self.route_thread_started = False
        self.open_done = threading.Event()
        self.prev_profile = None

    def _restore_profile(self):
        # Возвращаем A2DP только когда поток уже закрыт и не начата новая
        # сессия (иначе можно переключить профиль посреди новой записи).
        if self.gen != cur_gen:
            return
        with self.restore_lock:
            prof = self.prev_profile
            self.prev_profile = None
        if prof:
            schedule_restore(prof)

    def watch_route(self):
        """Дождаться, пока PipeWire переключит Bluetooth-гарнитуру в профиль
        с микрофоном (событие pactl subscribe + проверка активного профиля),
        и послать "route-ready"."""
        env = dict(os.environ, LC_ALL="C")

        def active_bluez_profile():
            # None — Bluetooth-карты нет (проводной/встроенный микрофон):
            # переключать ничего не нужно.
            try:
                cur = subprocess.run(
                    ["pactl", "list", "cards"],
                    capture_output=True, text=True, timeout=3, env=env,
                ).stdout
            except Exception:
                return None
            active = None
            in_card = False
            for line in cur.splitlines():
                if "Name: bluez_card" in line:
                    in_card = True
                elif in_card and "Active Profile:" in line:
                    active = line.split(":", 1)[1].strip().lower()
                    break
            if not in_card:
                return None
            return active or ""

        try:
            prof = active_bluez_profile()
            if prof is None or "headset" in prof:
                emit("route-ready")
                return
            sub = subprocess.Popen(
                ["pactl", "subscribe"],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                bufsize=1,
                env=env,
            )
            deadline = time.time() + 2.0
            next_poll = 0.0
            try:
                while time.time() < deadline and not self.stop_ev.is_set():
                    r, _, _ = select.select([sub.stdout], [], [], 0.1)
                    if r:
                        line = sub.stdout.readline()
                        if line and ("on sink" in line or "on card" in line):
                            # Проверяем, что профиль действительно стал headset
                            if "headset" in (active_bluez_profile() or ""):
                                break
                    now = time.time()
                    if now >= next_poll:
                        next_poll = now + 0.15
                        if "headset" in (active_bluez_profile() or ""):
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

    def _open_worker(self):
        try:
            if bluez_card:
                cur = get_card_profile(bluez_card)
                if cur and "headset" not in cur.lower():
                    self.prev_profile = cur
                    save_saved_profile(bluez_card, cur)
                    set_card_profile(bluez_card, "headset-head-unit-cvsd")
                    time.sleep(0.05)
                else:
                    # Предыдущая сессия могла не успеть вернуть профиль
                    # (отменённый таймер / перезапуск рекордера) — сохраняем,
                    # куда возвращаться после окончания этой записи.
                    saved = load_saved_profile(bluez_card)
                    if saved:
                        self.prev_profile = saved
            st = pa.open(
                format=pyaudio.paInt16,
                channels=CHANNELS,
                rate=RATE,
                input=True,
                input_device_index=dev_index,
                frames_per_buffer=CHUNK,
                stream_callback=self._cb,
            )
            st.start_stream()
            with self.state_lock:
                self.stream = st
                self.open_done.set()
                taken = self.stop_ev.is_set()
                if taken:
                    self.stream = None
            if taken:
                # stop/cancel пришёл, пока открывался поток: закрываем поток и
                # только после этого возвращаем профиль A2DP.
                self._close_async(st, on_closed=self._restore_profile)
        except Exception as e:
            self.error = str(e)
            with self.state_lock:
                self.open_done.set()
            if not self.stop_ev.is_set():
                emit("error " + str(e).replace("\n", " "))
            self._restore_profile()

    def start(self):
        cancel_pending_restore()
        threading.Thread(target=self._open_worker, daemon=True).start()

    @staticmethod
    def _close_async(stream, on_closed=None):
        closed = threading.Event()

        def closer():
            # Ждём, пока callback вернёт paComplete и поток станет неактивным;
            # только после этого stop_stream()/close() не блокируются.
            deadline = time.time() + 0.3
            while time.time() < deadline:
                try:
                    if not stream.is_active():
                        break
                except Exception:
                    break
                time.sleep(0.02)
            try:
                stream.stop_stream()
            except Exception:
                pass
            try:
                stream.close()
            except Exception:
                pass
            closed.set()
            if on_closed is not None:
                try:
                    on_closed()
                except Exception:
                    pass

        threading.Thread(target=closer, daemon=True).start()

        def reap():
            if not closed.wait(timeout=CLOSE_TIMEOUT):
                emit("warning close-timeout restarting")
                os._exit(1)

        threading.Thread(target=reap, daemon=True).start()

    def stop(self, cancel=False):
        self.cancel = cancel
        self.stop_ev.set()
        with self.state_lock:
            stream = self.stream
            self.stream = None
        # stop_ev заставляет callback вернуть paComplete — PortAudio сам
        # останавливает поток. Не зовём stop_stream(), пока он ещё активен
        # (это может заблокироваться). Если открытие ещё в процессе —
        # дожидаемся его (в т.ч. при cancel), чтобы не переключить профиль
        # Bluetooth посреди открытия/закрытия потока.
        if stream is None and not self.open_done.is_set():
            self.open_done.wait(timeout=0.5)
            with self.state_lock:
                stream = self.stream
                self.stream = None
        if cancel:
            emit("cancelled")
        elif self.error:
            emit("error-saved " + self.error.replace("\n", " "))
        elif not self.ready:
            emit("error microphone-not-ready")
        else:
            try:
                with self.lock:
                    data = b"".join(self.frames)
                path = os.path.join(out_dir, f"rec-{int(time.time() * 1000)}.wav")
                with wave.open(path, "wb") as w:
                    w.setnchannels(CHANNELS)
                    w.setsampwidth(2)
                    w.setframerate(RATE)
                    w.writeframes(data)
                if not data or not any(data):
                    emit("silent " + path)
                else:
                    emit("saved " + path)
            except Exception as e:
                emit("error " + str(e).replace("\n", " "))
        if stream is not None:
            self._close_async(stream, on_closed=self._restore_profile)


session = None
cur_gen = 0
for raw in sys.stdin:
    cmd = raw.strip()
    if cmd == "start":
        if session is not None:
            # Прошлая сессия почему-то не была закрыта — отменяем и начинаем новую,
            # чтобы рекордер не залипал в состоянии already-recording.
            try:
                session.stop(cancel=True)
            except Exception:
                pass
            session = None
        cur_gen += 1
        session = Session(cur_gen)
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
        prev = None
        if session is not None:
            prev = session.prev_profile
            session.prev_profile = None
            session.stop(cancel=True)
            session = None
        cancel_pending_restore()
        if prev and bluez_card:
            set_card_profile(bluez_card, prev)
        clear_saved_profile()
        break

try:
    pa.terminate()
except Exception:
    pass
os._exit(0)
