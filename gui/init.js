// Голосовой ввод для OpenCode Desktop (Rune) без Handy.
//
// Push-to-talk: удерживаем левый Ctrl + правый Ctrl >= 0.3 c, говорим,
// отпускаем любой из них — текст распознаётся, вставляется в композер и отправляется.
// Короткие ответы ассистента (одно предложение) озвучиваются piper.
//
// Распознавание:
//   GigaAM v4 E2E-RNN-T Q8_0 (ru+en, очень быстрый) — основной,
//   Parakeet TDT 0.6B v3 Q8_0 — для английского/прочих языков и как fallback.
const plugin = require("@opencode/plugin")

const PYTHON = "/usr/bin/python3"
const PTT_HOLD_DELAY = "0.3"
const TTS_MAX_CHARS = 220
const KEEP_RECORDINGS = 10

module.exports = plugin.defineWindow((ctx) => {
  const Audio = ctx.GetService("Audio")
  const Process = ctx.GetService("Process")
  const Composer = ctx.GetService("Composer")
  const Toast = ctx.GetService("Toast")
  const App = ctx.GetService("App")
  const Console = ctx.GetService("Console")
  const Commands = ctx.GetService("Commands")
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Store = ctx.GetService("Store")

  // Пути: по умолчанию ~/.local/share/voice-input и папка плагина в
  // ~/.config/opencode/plugins/voice-input; можно переопределить через options.
  const HOME = (() => {
    const o = ctx.options || {}
    if (o.home) return String(o.home)
    try {
      const d = App.PluginDataDir() || ""
      const i = d.indexOf("/.local/share/")
      if (i > 0) return d.slice(0, i)
    } catch {}
    return "/home/roux"
  })()
  const opt = ctx.options || {}
  const ROOT = opt.rootDir ? String(opt.rootDir) : `${HOME}/.local/share/voice-input`
  const ASSETS = opt.assetsDir ? String(opt.assetsDir) : `${HOME}/.config/opencode/plugins/voice-input/gui/assets`
  const CLI = `${ROOT}/bin/transcribe-cli`
  const LISTENER = `${ROOT}/bin/ptt-listener.py`
  const RECORDER = `${ROOT}/bin/voice-recorder.py`
  const DICT_PATH = `${ROOT}/dictionary.json`
  const MODEL_DEFS = {
    gigaam: {
      label: "GigaAM v4",
      path: `${ROOT}/models/gigaam-v4-e2e-rnnt-Q8_0.gguf`,
      url: "https://huggingface.co/handy-computer/gigaam-v4-e2e-rnnt-gguf/resolve/442d9ac7b0e71f6db48ad8021600a51bf48509c8/gigaam-v4-e2e-rnnt-Q8_0.gguf",
      sha: "debd6179b9948beba5c60c0944285e577f732610dd50dee1233884e4b46e3e29",
      size: 255076352,
    },
    parakeet: {
      label: "Parakeet TDT 0.6B v3",
      path: `${ROOT}/models/parakeet-tdt-0.6b-v3-Q8_0.gguf`,
      url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/85ac09ea12fc4b1112fa76810059364bc6adc9de/parakeet-tdt-0.6b-v3-Q8_0.gguf",
      sha: "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7",
      size: 739508576,
    },
  }
  const PIPER_SAY = opt.piperSay || `${HOME}/.local/bin/piper-say`
  const PIPER_VOICE = opt.piperVoice || `${HOME}/.local/share/piper/voices/ru_RU-irina-medium.onnx`

  // Локализация: options.lang = "ru" | "en" | "auto" (по App.Locale()).
  const LOCALE = (() => {
    const lang = opt.lang ? String(opt.lang).toLowerCase() : ""
    if (lang === "ru" || lang === "en") return lang
    try {
      const l = String(App.Locale() || "").toLowerCase()
      if (l.startsWith("ru")) return "ru"
    } catch {}
    return "en"
  })()
  const I18N = {
    ru: {
      appTitle: "Голосовой ввод",
      toastRec: "● Запись…",
      toastRelease: "Отпустите любой из двух Ctrl — текст отправится",
      toastClickStop: "Нажмите ещё раз — текст распознается и отправится",
      modelDownloading: "Загрузка модели {0}…",
      mb: "МБ",
      modelLoaded: "Модель загружена",
      modelLoadFailed: "Не удалось загрузить модель",
      noModelsDownloading: "Модели ещё загружаются, подождите",
      noModels: "Нет моделей распознавания",
      saveFailed: "Запись не сохранилась",
      parakeetDownloading: "Модель Parakeet ещё загружается",
      noParakeet: "Нет модели Parakeet",
      noComposer: "Нет активного поля ввода (откройте сессию или черновик)",
      insertedEnter: "Текст вставлен — нажмите Enter",
      submitPending: "Отправка через {0} с — Esc отменяет",
      submitPendingQueue: "В очередь через {0} с — Esc отменяет",
      submitCancelled: "Отправка отменена — текст остался в композере",
      sessionChanged: "Сессия изменилась во время записи/распознавания — текст не вставлен, повторите диктовку",
      silentRecording: "Микрофон не дал звук (тишина) — повторите запись",
      nothingRecognized: "Ничего не распознано",
      recordFailed: "Запись не удалась: {0}",
      recorderNotStarted: "Рекордер не запущен",
      recorderUnavailable: "Рекордер недоступен",
      micNotResponding: "Микрофон не отвечает — перезапускаю рекордер",
      micRecoverBt: "Микрофон не отвечает — переподключаю Bluetooth-гарнитуру",
      openSession: "Откройте сессию или черновик",
      pillRecording: "🎤 запись{0}",
      pillTranscribing: "🎤 распознавание{0}",
      pillHold: "🎤 удержание",
      titleHold: "Удержание: нажмите отпущенный Ctrl для продолжения или отпустите удерживаемый Ctrl для завершения",
      holdLeftHint: "Удержание: правый Ctrl — новое предложение; отпустите левый Ctrl — текст останется в композере",
      holdRightHint: "Удержание: левый Ctrl — новый абзац; отпустите правый Ctrl — отправить",
      titleRecording: "Идёт запись (левый Ctrl + правый Ctrl); отпустите клавишу или нажмите",
      titleTranscribing: "Распознавание текста",
      pillIdle: "🎤 Голос",
      titleIdle: "Удерживайте левый Ctrl и правый Ctrl и говорите; отпустите — отправится",
      cmdToggleTitle: "Голосовой ввод: начать / остановить",
      cmdToggleDesc: "Push-to-talk: левый Ctrl + правый Ctrl (удерживать), GigaAM v4 + Parakeet",
      cmdToggleKeywords: "voice dictation microphone микрофон диктовка голос",
      cmdGroup: "Голосовой ввод",
      cmdMultiTitle: "Голосовой ввод: Parakeet (мультиязычный)",
      cmdMultiDesc: "Запись с распознаванием Parakeet TDT 0.6B v3 (любой язык)",
      cmdMultiKeywords: "voice dictation microphone parakeet мультиязычный",
    },
    en: {
      appTitle: "Voice input",
      toastRec: "● Recording…",
      toastRelease: "Release either Ctrl key to send",
      toastClickStop: "Click again — text will be recognized and sent",
      modelDownloading: "Downloading {0} model…",
      mb: "MB",
      modelLoaded: "Model downloaded",
      modelLoadFailed: "Model download failed",
      noModelsDownloading: "Models are still downloading, please wait",
      noModels: "No recognition models available",
      saveFailed: "Recording was not saved",
      parakeetDownloading: "Parakeet model is still downloading",
      noParakeet: "Parakeet model not available",
      noComposer: "No active composer (open a session or draft)",
      insertedEnter: "Text inserted — press Enter",
      submitPending: "Sending in {0} s — Esc cancels",
      submitPendingQueue: "Queueing in {0} s — Esc cancels",
      submitCancelled: "Send cancelled — text stays in the composer",
      sessionChanged: "Session changed during recording/recognition — text not inserted, please dictate again",
      silentRecording: "Microphone captured silence — please record again",
      nothingRecognized: "Nothing recognized",
      recordFailed: "Recording failed: {0}",
      recorderNotStarted: "Recorder is not running",
      recorderUnavailable: "Recorder unavailable",
      micNotResponding: "Microphone is not responding — restarting recorder",
      micRecoverBt: "Microphone is not responding — reconnecting Bluetooth headset",
      openSession: "Open a session or draft",
      pillRecording: "🎤 recording{0}",
      pillTranscribing: "🎤 recognizing{0}",
      pillHold: "🎤 hold",
      titleHold: "Hold: press the released Ctrl to continue, or release the held Ctrl to finish",
      holdLeftHint: "Hold: press right Ctrl for a new sentence; release left Ctrl to keep text in the composer",
      holdRightHint: "Hold: press left Ctrl for a new paragraph; release right Ctrl to send",
      titleRecording: "Recording (left Ctrl + right Ctrl); release a key or click",
      titleTranscribing: "Speech recognition",
      pillIdle: "🎤 Voice",
      titleIdle: "Hold left Ctrl + right Ctrl and speak; release to send",
      cmdToggleTitle: "Voice input: start / stop",
      cmdToggleDesc: "Push-to-talk: hold left Ctrl + right Ctrl, GigaAM v4 + Parakeet",
      cmdToggleKeywords: "voice dictation microphone speech recognition",
      cmdGroup: "Voice input",
      cmdMultiTitle: "Voice input: Parakeet (multilingual)",
      cmdMultiDesc: "Record and recognize with Parakeet TDT 0.6B v3 (any language)",
      cmdMultiKeywords: "voice dictation microphone parakeet multilingual",
    },
  }
  const submitMode = (() => {
    const v = String(opt.submitMode || "").toLowerCase()
    return v === "auto" || v === "insert" || v === "confirm" ? v : "confirm"
  })()
  const confirmDelayMs = Math.max(200, Number(opt.confirmDelayMs == null ? 1000 : opt.confirmDelayMs) || 1000)

  function T(key, ...args) {
    let str = (I18N[LOCALE] && I18N[LOCALE][key]) || I18N.en[key] || key
    for (let i = 0; i < args.length; i++) str = str.replace(`{${i}}`, String(args[i]))
    return str
  }

  // idle | arming (клавиши нажаты, ждём подтверждения удержания) |
  // recording | transcribing | finishing
  let mode = "idle"
  let armToken = 0
  let forceMulti = false
  let windowFocused = true
  let disposed = false
  let speechProc = null
  let lastSpokenID = ""
  let lastReplyText = ""
  let recToast = null
  let announced = false
  let captureReady = false
  let routeReady = false
  let finishingMulti = false
  let finishingSide = null // "right" | "left" | null: какая Ctrl была отпущена первой
  let pendingFinal = null // "leave" | "send" | null: вторая Ctrl отпущена во время распознавания
  let segmentKind = "normal" // "normal" | "sentence" | "paragraph"
  let holdSessionId = ""
  let holdMulti = false
  let recProc = null
  let recBuf = ""
  let recSuppressRespawn = false
  let recoveringMic = false
  let captureGen = 0
  let captureSessionId = ""
  let pendingSubmit = null
  const recDir = `${App.PluginDataDir()}/recordings`
  const modelPaths = { gigaam: null, parakeet: null }
  let modelsDownloading = false
  let dots = 1
  let animRunning = false
  const uiState = Store.Memory("ui", { mode: "idle", dots: 1 })
  const changed = ctx.CreateSignal()

  // Диагностический журнал событий плагина (пишется в plugin-data/voice-input/debug-log.json).
  let debugBuf = []
  let debugSeq = 0
  let debugFlushScheduled = false

  function logEvent(kind, extra) {
    try {
      const rec = {
        seq: ++debugSeq,
        t: new Date().toISOString(),
        kind,
        mode,
        flags: { cap: captureReady, route: routeReady, announced, multi: finishingMulti },
        rec: !!(recProc && recProc.Running && recProc.Running()),
        ptt: !!(ptt && ptt.Running && ptt.Running()),
      }
      if (extra && typeof extra === "object") Object.assign(rec, extra)
      debugBuf.push(rec)
      if (debugBuf.length > 400) debugBuf.shift()
      if (!debugFlushScheduled) {
        debugFlushScheduled = true
        task.delay(0.3, async () => {
          debugFlushScheduled = false
          try {
            await App.WriteDataFileAsync("debug-log.json", JSON.stringify(debugBuf, null, 1))
          } catch {}
        })
      }
    } catch {}
  }

  function setMode(m) {
    const prevMode = mode
    mode = m
    dots = 1
    try {
      uiState.Set({ mode: m, dots })
    } catch {}
    try {
      changed.Fire()
    } catch {}
    logEvent("mode", { from: prevMode, to: m })
    if (m === "recording" || m === "transcribing") startAnim()
  }

  function startAnim() {
    if (animRunning) return
    animRunning = true
    const step = () => {
      if (disposed || (mode !== "recording" && mode !== "transcribing")) {
        animRunning = false
        return
      }
      dots = (dots % 3) + 1
      try {
        uiState.Set({ mode, dots })
      } catch {}
      try {
        changed.Fire()
      } catch {}
      task.delay(0.32, step)
    }
    task.delay(0.32, step)
  }

  function hideRecToast() {
    try {
      if (recToast) {
        recToast.Dismiss()
        recToast = null
      }
    } catch {}
  }

  function showRecToast(description) {
    try {
      hideRecToast()
      recToast = Toast.Show({
        title: T("toastRec"),
        description,
        duration: TOAST_SECONDS,
      })
    } catch {}
  }

  async function fileReady(path) {
    try {
      const r = await Process.RunAsync({ program: "/usr/bin/test", args: ["-s", path], timeout: 5 })
      return r.ok
    } catch {
      return false
    }
  }

  async function ensureBaseAssets() {
    const RAW = "https://raw.githubusercontent.com/ALaBarbeRousse/opencode-voice-input/v1.9.1/gui/assets"
    const items = [
      { dest: `${ROOT}/bin/transcribe-cli`, src: `${ASSETS}/bin/transcribe-cli`, url: `${RAW}/bin/transcribe-cli`, sha: "9abe5a2eb1ef63612c407194345183527677bba6f69bf2274db9e47c49751076", mode: "755" },
      { dest: `${ROOT}/bin/ptt-listener.py`, src: `${ASSETS}/bin/ptt-listener.py`, url: `${RAW}/bin/ptt-listener.py`, sha: "eb1cf5bc9f8fc6d4b98b4d1df1717e3bcc931e0c2e98b144417b2c740b96e056", mode: "644" },
      { dest: `${ROOT}/bin/voice-recorder.py`, src: `${ASSETS}/bin/voice-recorder.py`, url: `${RAW}/bin/voice-recorder.py`, sha: "eee53127cc524ae71356b18a6e4272d027f9d09765a6d03d4f3cfacc9ea63ceb", mode: "644" },
      { dest: `${ROOT}/sounds/start.wav`, src: `${ASSETS}/sounds/start.wav`, url: `${RAW}/sounds/start.wav`, sha: "f36048517cbb40f172f17469c9d1482c4b83be44944a41938d82ba204e4c446a", mode: "644" },
      { dest: `${ROOT}/sounds/stop.wav`, src: `${ASSETS}/sounds/stop.wav`, url: `${RAW}/sounds/stop.wav`, sha: "c7bd15f61f273a24eb0501e724342704248ee3dbd70149fc0ad21d8a34276f87", mode: "644" },
    ]
    for (const it of items) {
      if (await fileReady(it.dest)) continue
      let installed = false
      try {
        const r = await Process.RunAsync({ program: "/usr/bin/install", args: ["-D", "-m", it.mode, it.src, it.dest], timeout: 15 })
        installed = !!(r && r.ok)
      } catch {}
      if (installed) continue
      try {
        const dir = it.dest.slice(0, it.dest.lastIndexOf("/"))
        await Process.RunAsync({ program: "/usr/bin/mkdir", args: ["-p", dir], timeout: 5 })
        const part = `${it.dest}.part`
        const dl = await Process.RunAsync({ program: "/usr/bin/curl", args: ["-sSL", "--fail", "--retry", "3", "-o", part, it.url], timeout: 120 })
        if (!dl.ok) throw new Error(`curl exit ${dl.code}`)
        const sum = await Process.RunAsync({ program: "/usr/bin/sha256sum", args: [part], timeout: 30 })
        const got = ((sum.stdout || "").trim().split(/\s+/)[0] || "").toLowerCase()
        if (got !== it.sha) throw new Error("sha256 mismatch")
        await Process.RunAsync({ program: "/bin/mv", args: ["-f", part, it.dest], timeout: 10 })
        await Process.RunAsync({ program: "/bin/chmod", args: [it.mode, it.dest], timeout: 5 })
        log("asset downloaded:", it.dest)
      } catch (e) {
        log("asset install/download failed:", it.dest, String(e && e.message ? e.message : e))
      }
    }
  }

  async function downloadModel(key) {
    const d = MODEL_DEFS[key]
    if (await fileReady(d.path)) {
      modelPaths[key] = d.path
      return
    }
    modelsDownloading = true
    const part = `${d.path}.part`
    let toast = null
    try {
      await Process.RunAsync({ program: "/usr/bin/mkdir", args: ["-p", `${ROOT}/models`], timeout: 5 })
      try {
        toast = Toast.Show({
          title: T("modelDownloading", d.label),
          description: "0%",
          persistent: true,
        })
      } catch {}
      const proc = Process.Spawn({
        program: "/usr/bin/curl",
        args: ["-L", "--fail", "--retry", "3", "-C", "-", "-o", part, d.url],
      })
      let lastPct = -1
      while (proc.Running()) {
        await task.wait(0.8)
        try {
          const st = await Process.RunAsync({ program: "/usr/bin/stat", args: ["-c", "%s", part], timeout: 5 })
          const bytes = parseInt((st.stdout || "0").trim(), 10) || 0
          const pct = Math.min(100, Math.round((bytes / d.size) * 100))
          if (pct !== lastPct) {
            lastPct = pct
            try {
              if (toast) {
                toast.Update({
                  title: T("modelDownloading", d.label),
                  description: `${pct}% (${(bytes / 1048576).toFixed(0)} / ${(d.size / 1048576).toFixed(0)} ${T("mb")})`,
                  persistent: true,
                })
              }
            } catch {}
          }
        } catch {}
      }
      const exit = await proc.WaitAsync()
      if (!exit || exit.code !== 0) throw new Error(`curl exited ${exit ? exit.code : "?"}`)
      const sum = await Process.RunAsync({ program: "/usr/bin/sha256sum", args: [part], timeout: 30 })
      const got = ((sum.stdout || "").trim().split(/\s+/)[0] || "").toLowerCase()
      if (got !== d.sha) throw new Error("sha256 mismatch")
      const mv = await Process.RunAsync({ program: "/bin/mv", args: ["-f", part, d.path], timeout: 10 })
      if (!mv.ok) throw new Error("mv failed")
      modelPaths[key] = d.path
      try {
        if (toast) toast.Dismiss()
      } catch {}
      showTimedToast("success", T("modelLoaded"), d.label)
      log("model downloaded:", key)
    } catch (e) {
      try {
        if (toast) toast.Dismiss()
      } catch {}
      try {
        await Process.RunAsync({ program: "/bin/rm", args: ["-f", part], timeout: 5 })
      } catch {}
      log("model download failed:", key, String(e && e.message ? e.message : e))
      showTimedToast("error", T("modelLoadFailed"), `${d.label}: ${String(e && e.message ? e.message : e)}`)
    }
  }

  async function ensureModels() {
    for (const key of ["gigaam", "parakeet"]) {
      try {
        await downloadModel(key)
      } catch (e) {
        log("ensureModels error:", String(e && e.message ? e.message : e))
      }
    }
    modelsDownloading = false
    log("models ready:", JSON.stringify(Object.keys(modelPaths).filter((k) => !!modelPaths[k])))
  }

  function playCue(name) {
    logEvent("cue", { name })
    try {
      void (async () => {
        let info = { ts: new Date().toISOString(), name }
        try {
          const r = await Process.RunAsync({
            program: "/usr/bin/paplay",
            args: ["--volume=65536", `${ROOT}/sounds/${name}.wav`],
            timeout: 5,
          })
          info.ok = r.ok
          info.code = r.code
          info.err = (r.stderr || "").slice(0, 200)
          info.error = r.error
        } catch (e) {
          info.error = String(e && e.message ? e.message : e)
        }
        logEvent("cue-done", { name, ok: info.ok, code: info.code, error: info.error })
        try {
          await App.WriteDataFileAsync(`last-cue-${name}.json`, JSON.stringify(info, null, 2))
          await App.WriteDataFileAsync("last-cue.json", JSON.stringify(info, null, 2))
        } catch {}
      })()
    } catch {}
  }

  function announceRecording() {
    if (announced || mode !== "recording" || !captureReady || !routeReady) return
    announced = true
    logEvent("announce-start")
    // Событие route-ready приходит в момент смены профиля карты; сам SCO-линк
    // Bluetooth (HFP) поднимается ещё ~0.4-0.5 c, и звук, отданный раньше,
    // гарнитура не проигрывает. Даём линку дозреть.
    task.delay(0.45, () => playCue("start"))
    showRecToast(T("toastRelease"))
  }

  function log(...args) {
    try {
      Console.Log("[voice-input]", ...args)
    } catch {}
  }

  const TOAST_SECONDS = 15

  // Все информационные/ошибочные всплывашки плагина живут 15 секунд и
  // растворяются сами (Toast.Show с duration; Toast.Info/Error могут
  // висеть дольше/до клика).
  function showTimedToast(variant, title, description) {
    try {
      const spec = { title, description, duration: TOAST_SECONDS }
      if (variant === "error" || variant === "success") spec.variant = variant
      return Toast.Show(spec)
    } catch {
      return null
    }
  }

  function toastError(description) {
    showTimedToast("error", T("appTitle"), description)
  }

  // ---------- Речь ассистента (TTS) ----------

  function stopSpeech() {
    try {
      if (speechProc && speechProc.Running()) speechProc.Kill()
    } catch {}
    speechProc = null
  }

  function speak(text) {
    stopSpeech()
    try {
      speechProc = Process.Spawn({
        program: PIPER_SAY,
        args: [text],
        env: { PIPER_MODEL: PIPER_VOICE, PIPER_SPEED: "0.9" },
      })
    } catch (e) {
      log("speak failed:", String(e && e.message ? e.message : e))
    }
  }

  function toSpeakable(raw) {
    if (!raw) return ""
    let t = String(raw).trim()
    if (!t) return ""
    // Код, таблицы и длинные перечисления не читаем
    if (t.includes("```")) return ""
    t = t
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/[*_~#>|]+/g, " ")
      .replace(/^\s*[-•]\s+/gm, " ")
      .replace(/\s+/g, " ")
      .trim()
    if (!t) return ""
    if (t.length > TTS_MAX_CHARS) return ""
    const sentences = t.split(/(?<=[.!?…])\s+/).filter((s) => s.trim().length > 0)
    if (sentences.length > 1) return ""
    return t
  }

  function sessionIDFromEvent(ev) {
    const d = ev && ev.data
    if (!d || typeof d !== "object") return undefined
    if (typeof d.sessionID === "string") return d.sessionID
    if (typeof d.sessionId === "string") return d.sessionId
    const p = d.properties
    if (p && typeof p === "object") {
      if (typeof p.sessionID === "string") return p.sessionID
      if (typeof p.sessionId === "string") return p.sessionId
    }
    return undefined
  }

  async function maybeSpeak(ev) {
    const sessionID = sessionIDFromEvent(ev)
    if (!sessionID) return
    const routed = Sessions.Routed()
    if (!routed || routed.id !== sessionID) return

    const res = await Server.RequestAsync(
      "GET",
      `/api/session/${Server.EncodeUri(sessionID)}/message`,
    )
    if (!res || !res.ok || !res.json) return
    const payload = res.json
    const list = payload && Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload)
        ? payload
        : []
    const assistants = list
      .filter((m) => m && m.type === "assistant")
      .sort((a, b) => ((b.time && b.time.created) || 0) - ((a.time && a.time.created) || 0))

    let msg = null
    let text = ""
    for (const m of assistants) {
      const parts = Array.isArray(m.content) ? m.content : []
      const t = parts
        .filter((p) => p && p.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
        .join("\n\n")
        .trim()
      if (t) {
        msg = m
        text = t
        break
      }
    }
    if (!msg || !text) return
    if (msg.id && msg.id === lastSpokenID) return
    lastSpokenID = msg.id || String(Date.now())
    lastReplyText = text

    const speakable = toSpeakable(text)
    if (speakable) {
      log("speak:", speakable)
      speak(speakable)
    }
  }

  Server.OnEvent("session.execution.succeeded", { allServers: false }).Connect((ev) => {
    void maybeSpeak(ev).catch((e) => log("tts error:", String(e && e.message ? e.message : e)))
  })
  Composer.Submitted.Connect(() => stopSpeech())

  // ---------- Распознавание ----------

  function counts(text) {
    const cyr = (text.match(/[\u0400-\u04FF]/g) || []).length
    const lat = (text.match(/[A-Za-z]/g) || []).length
    return { cyr, lat }
  }

  // Пользовательский словарь: ~/.local/share/voice-input/dictionary.json
  // { "terms": ["Безье"], "replace": { "Безе": "Безье" } }
  // terms передаются в transcribe-cli как --vocabulary для моделей, которые
  // это умеют (Parakeet); replace применяется пост-обработкой к результату
  // любой модели (GigaAM в transcribe.cpp не поддерживает hotwords/prompt).
  async function ensureDictionary() {
    try {
      const code =
        "import json,os,sys\n" +
        "p=sys.argv[1]\n" +
        "if not os.path.exists(p):\n" +
        " os.makedirs(os.path.dirname(p),exist_ok=True)\n" +
        " with open(p,'w',encoding='utf-8') as f:\n" +
        "  json.dump({'terms':[],'replace':{}},f,ensure_ascii=False,indent=2)\n" +
        "  f.write('\\n')\n"
      await Process.RunAsync({ program: PYTHON, args: ["-c", code, DICT_PATH], timeout: 5 })
    } catch (e) {
      log("dictionary init error:", String(e && e.message ? e.message : e))
    }
  }

  async function loadDictionary() {
    const out = { terms: [], replace: {} }
    try {
      const r = await Process.RunAsync({ program: "/usr/bin/cat", args: [DICT_PATH], timeout: 3 })
      if (r.ok && r.stdout) {
        const j = JSON.parse(r.stdout)
        if (j && Array.isArray(j.terms)) {
          for (const x of j.terms) if (typeof x === "string" && x.trim()) out.terms.push(x.trim())
        }
        if (j && j.replace && typeof j.replace === "object" && !Array.isArray(j.replace)) {
          for (const [k, v] of Object.entries(j.replace)) {
            if (typeof k === "string" && k.trim() && typeof v === "string") out.replace[k.trim()] = v
          }
        }
      }
    } catch {}
    try {
      const voc = opt.vocabulary
      if (Array.isArray(voc)) out.terms.push(...voc.map((x) => String(x).trim()).filter(Boolean))
      else if (typeof voc === "string") out.terms.push(...voc.split(",").map((x) => x.trim()).filter(Boolean))
      if (opt.replacements && typeof opt.replacements === "object" && !Array.isArray(opt.replacements)) {
        for (const [k, v] of Object.entries(opt.replacements)) {
          if (typeof k === "string" && k.trim() && typeof v === "string") out.replace[k.trim()] = v
        }
      }
    } catch {}
    out.terms = Array.from(new Set(out.terms))
    return out
  }

  function isWordChar(ch) {
    return !!ch && /[A-Za-zА-Яа-яЁё0-9_]/.test(ch)
  }

  function applyReplacements(text, map) {
    if (!text || !map) return text
    let out = text
    const keys = Object.keys(map).filter((k) => k).sort((a, b) => b.length - a.length)
    for (const from of keys) {
      const to = map[from]
      if (typeof to !== "string") continue
      const lowerOut = out.toLowerCase()
      const lowerFrom = from.toLowerCase()
      let i = 0
      let built = ""
      let changed = false
      while (true) {
        const idx = lowerOut.indexOf(lowerFrom, i)
        if (idx < 0) {
          built += out.slice(i)
          break
        }
        const before = idx > 0 ? out[idx - 1] : ""
        const after = idx + from.length < out.length ? out[idx + from.length] : ""
        if (isWordChar(before) || isWordChar(after)) {
          built += out.slice(i, idx + from.length)
          i = idx + from.length
          continue
        }
        let repl = to
        const matched = out.slice(idx, idx + from.length)
        if (/^[A-ZА-ЯЁ]/.test(matched) && /^[a-zа-яё]/.test(repl)) {
          repl = repl[0].toUpperCase() + repl.slice(1)
        }
        built += out.slice(i, idx) + repl
        i = idx + from.length
        changed = true
      }
      if (changed) out = built
    }
    return out
  }

  async function transcribe(wavPath, model, lang, tag, dict) {
    const outName = `voice-out-${Date.now()}-${tag || "x"}.txt`
    logEvent("transcribe-begin", { tag, model: String(model).split("/").pop(), lang: lang || null })
    const outPath = `${App.TempDir()}/${outName}`
    const args = ["-q", "-m", model, "-o", outPath]
    if (lang) args.push("-l", lang)
    const vocab = tag === "p" && dict && Array.isArray(dict.terms) ? dict.terms : []
    if (vocab.length) {
      logEvent("transcribe-vocab", { tag, count: vocab.length })
      for (const term of vocab) args.push("--vocabulary", term)
    }
    args.push(wavPath)
    const started = Date.now()
    const res = await Process.RunAsync({ program: CLI, args, timeout: 120 })
    const ms = Date.now() - started
    logEvent("transcribe-end", { tag, ok: res.ok, code: res.code, ms, timedOut: res.timedOut })
    if (!res.ok) {
      const detail = res.error || res.timedOut
        ? (res.error || "timeout")
        : ((res.stderr || "").slice(-400) || `exit ${res.code}`)
      throw new Error(`transcribe-cli: ${detail}`)
    }
    const text = await App.ReadDataFileAsync(outName, { temp: true })
    await App.DeleteDataFileAsync(outName, { temp: true }).catch(() => {})
    let clean = (text || "")
      .replace(/^text:\s*/i, "")
      .replace(/\(empty\)/gi, "")
      .trim()
    if (dict && dict.replace) {
      const fixed = applyReplacements(clean, dict.replace)
      if (fixed !== clean) {
        logEvent("dict-fixed", { tag, fromLen: clean.length, toLen: fixed.length })
        clean = fixed
      }
    }
    return { text: clean, ms }
  }

  async function writeDebug(obj) {
    try {
      await App.WriteDataFileAsync("last-run.json", JSON.stringify(obj, null, 2))
    } catch {}
  }

  async function recognizeAuto(wavPath, debug, dict) {
    if (!modelPaths.gigaam && !modelPaths.parakeet) {
      throw new Error(modelsDownloading ? T("noModelsDownloading") : T("noModels"))
    }
    if (!modelPaths.gigaam) {
      const paraOnly = await transcribe(wavPath, modelPaths.parakeet, undefined, "p", dict)
      debug.parakeet = paraOnly.text
      debug.ms.parakeet = paraOnly.ms
      debug.chosen = "parakeet"
      return paraOnly.text
    }
    const giga = await transcribe(wavPath, modelPaths.gigaam, "ru", "g", dict)
    debug.gigaam = giga.text
    debug.ms.gigaam = giga.ms
    const c = counts(giga.text)
    if (giga.text && c.cyr > c.lat) {
      debug.chosen = "gigaam"
      return giga.text
    }

    if (!modelPaths.parakeet) {
      debug.chosen = "gigaam"
      return giga.text
    }
    try {
      const para = await transcribe(wavPath, modelPaths.parakeet, undefined, "p", dict)
      debug.parakeet = para.text
      debug.ms.parakeet = para.ms
      if (para.text) {
        debug.chosen = "parakeet"
        return para.text
      }
    } catch (e) {
      log("parakeet failed, using gigaam:", String(e && e.message ? e.message : e))
      debug.parakeet_error = String(e && e.message ? e.message : e)
    }
    debug.chosen = "gigaam"
    return giga.text
  }

  // ---------- Запись и отправка ----------

  async function pruneRecordings() {
    try {
      const entries = await App.ListDataDirAsync("recordings")
      if (!entries) return
      const files = entries
        .filter((e) => !e.isDir)
        .sort((a, b) => (b.modified || 0) - (a.modified || 0))
      for (const e of files.slice(KEEP_RECORDINGS)) {
        await App.DeleteDataFileAsync(`recordings/${e.name}`).catch(() => {})
      }
    } catch {}
  }

  function sendRec(cmd) {
    try {
      if (recProc && recProc.Write) {
        const ok = recProc.Write(cmd + "\n")
        logEvent("rec-cmd", { cmd, ok })
        return true
      }
    } catch (e) {
      logEvent("rec-cmd-error", { cmd, error: String(e && e.message ? e.message : e) })
    }
    logEvent("rec-cmd", { cmd, ok: false })
    return false
  }

  function resetCaptureFlags() {
    announced = false
    captureReady = false
    routeReady = false
    finishingMulti = false
    finishingSide = null
    pendingFinal = null
    segmentKind = "normal"
    captureSessionId = ""
  }

  function cancelCapture() {
    logEvent("cancel-capture", { from: mode })
    armToken++
    captureGen++
    resetCaptureFlags()
    hideRecToast()
    if (mode === "arming" || mode === "recording") sendRec("cancel")
    setMode("idle")
  }

  async function onSaved(path) {
    const myGen = captureGen
    logEvent("saved", { path, gen: myGen })
    if (myGen !== captureGen || (mode !== "finishing" && mode !== "transcribing")) {
      log("unexpected saved event while mode =", mode, path)
      logEvent("saved-unexpected", { mode, path, myGen, captureGen })
      return
    }
    setMode("transcribing")
    const multi = finishingMulti
    const side = finishingSide
    const kind = segmentKind
    armTranscribeWatchdog(myGen)
    try {
      const readyOk = await fileReady(path)
      logEvent("file-ready", { readyOk, gen: myGen })
      if (myGen !== captureGen) {
        logEvent("stale-recognition", { stage: "file-ready", myGen, captureGen })
        return
      }
      if (!readyOk) throw new Error(T("saveFailed"))
      const ts = Date.now()
      const debug = {
        ts: new Date(ts).toISOString(),
        mode: multi ? "parakeet" : "auto",
        wav: path.split("/").pop(),
        chosen: null,
        gigaam: null,
        parakeet: null,
        ms: {},
      }

      const dict = await loadDictionary()
      debug.dictionary = { terms: dict.terms.length, replace: Object.keys(dict.replace).length }
      let text = ""
      if (multi) {
        try {
          if (!modelPaths.parakeet) throw new Error(modelsDownloading ? T("parakeetDownloading") : T("noParakeet"))
          const p = await transcribe(path, modelPaths.parakeet, undefined, "p", dict)
          debug.parakeet = p.text
          debug.ms.parakeet = p.ms
          debug.chosen = "parakeet"
          text = p.text
        } catch (e) {
          debug.parakeet_error = String(e && e.message ? e.message : e)
        }
      } else {
        text = await recognizeAuto(path, debug, dict)
      }
      await writeDebug(debug)
      const overrideAction = pendingFinal
      logEvent("recognized", { chosen: debug.chosen, len: text.length, ms: debug.ms, gen: myGen, side, overrideAction })
      if (myGen !== captureGen) {
        logEvent("stale-recognition", { stage: "after-transcribe", myGen, captureGen })
        return
      }

      const nowSession = currentSessionId()
      logEvent("insert-check", { captureSessionId, current: nowSession, gen: myGen })
      if (captureSessionId && nowSession !== captureSessionId) {
        logEvent("insert-aborted-session-changed", { captureSessionId, current: nowSession })
        toastError(T("sessionChanged"))
        return
      }
      if (!Composer.Active()) {
        logEvent("no-composer")
        toastError(T("noComposer"))
        return
      }
      if (text) {
        log("insert:", text)
        logEvent("insert-begin", { len: text.length, submitMode, gen: myGen, segKind: kind, side, overrideAction })
        let existing = ""
        try {
          existing = Composer.Text() || ""
        } catch {}
        const prevText = existing
        const targetSession = currentSessionId()
        logEvent("insert-target", { targetSession, submitMode, segKind: kind })
        let sep = ""
        if (existing.length > 0) {
          if (kind === "sentence") sep = /\s$/.test(existing) ? "" : " "
          else if (kind === "paragraph") sep = existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n"
          else sep = existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n"
        }
        const full = existing + sep + text
        Composer.SetText(full)
        try {
          Composer.SetSelection(full.length, full.length)
        } catch {}
        Composer.Focus()
        await task.wait(0.12)
        if (myGen !== captureGen) {
          logEvent("stale-recognition", { stage: "after-insert", myGen, captureGen })
          return
        }
        // Перечитываем pendingFinal после вставки: вторая Ctrl могла быть
        // отпущена уже во время ожидания вставки (0.12 c).
        const finalAction = pendingFinal || overrideAction
        logEvent("insert-action", { finalAction, side, segKind: kind })
        if (finalAction === "leave") {
          logEvent("leave-in-composer", { targetSession, side })
          showTimedToast("info", T("appTitle"), T("insertedEnter"))
        } else if (finalAction === "queue" || finalAction === "send") {
          await finalizeExplicit(text, targetSession, finalAction)
        } else if (side === "right") {
          enterHold("left", targetSession, multi)
        } else if (side === "left") {
          enterHold("right", targetSession, multi)
        } else if (submitMode === "insert") {
          logEvent("submit-mode-insert")
          showTimedToast("info", T("appTitle"), T("insertedEnter"))
        } else if (submitMode === "confirm") {
          scheduleConfirmSubmit(text, prevText, targetSession, false)
        } else {
          await doSubmit(text, "auto", targetSession, false)
        }
      } else {
        logEvent("nothing-recognized", { side, overrideAction })
        showTimedToast("info", T("appTitle"), T("nothingRecognized"))
      }
    } catch (e) {
      logEvent("saved-error", { error: String(e && e.message ? e.message : e), gen: myGen })
      log("error:", String(e && e.message ? e.message : e))
      toastError(String(e && e.message ? e.message : e))
    } finally {
      if (myGen === captureGen) {
        logEvent("saved-finish", { gen: myGen, mode })
        resetCaptureFlags()
        if (mode === "finishing" || mode === "transcribing") setMode("idle")
        void pruneRecordings()
      } else {
        logEvent("saved-stale-finish", { myGen, captureGen })
      }
    }
  }

  async function finalizeExplicit(text, targetSession, action) {
    const queue = action === "queue"
    logEvent("finalize-explicit", { action, targetSession })
    if (submitMode === "confirm") {
      scheduleConfirmSubmit(text, "", targetSession, queue)
    } else {
      await doSubmit(text, queue ? "queue" : "send", targetSession, queue)
    }
  }

  function enterHold(side, targetSession, multi) {
    holdSessionId = targetSession
    holdMulti = !!multi
    logEvent("enter-hold", { side, targetSession })
    setMode(side === "left" ? "hold-left" : "hold-right")
    showTimedToast("info", T("appTitle"), T(side === "left" ? "holdLeftHint" : "holdRightHint"))
  }

  function cancelHold(reason) {
    if (mode === "hold-left" || mode === "hold-right") {
      logEvent("hold-cancel", { reason, side: mode })
      holdSessionId = ""
      holdMulti = false
      hideRecToast()
      setMode("idle")
    }
  }

  function finalizeDraft(action) {
    const targetSession = holdSessionId || currentSessionId()
    logEvent("hold-finalize", { action, targetSession, current: currentSessionId() })
    if (holdSessionId && currentSessionId() !== holdSessionId) {
      cancelHold("session-changed")
      toastError(T("sessionChanged"))
      return
    }
    if (!windowFocused || !Composer.Active()) {
      cancelHold("lost-focus-or-composer")
      return
    }
    let txt = ""
    try {
      txt = Composer.Text() || ""
    } catch {}
    holdSessionId = ""
    holdMulti = false
    setMode("idle")
    if (!txt.trim()) return
    if (action === "leave") {
      logEvent("hold-leave-composer", { len: txt.length, targetSession })
      showTimedToast("info", T("appTitle"), T("insertedEnter"))
      return
    }
    if (submitMode === "confirm") {
      scheduleConfirmSubmit(txt, "", targetSession, action === "queue")
    } else {
      void doSubmit(txt, action === "queue" ? "queue" : "send", targetSession, action === "queue")
    }
  }

  function handleCtrlUp(side) {
    logEvent("ctrl-up", { side, from: mode, finishingSide, pendingFinal })
    if (mode === "hold-left" && side === "left") {
      finalizeDraft("leave")
      return
    }
    if (mode === "hold-right" && side === "right") {
      finalizeDraft("send")
      return
    }
    if (mode === "finishing" || mode === "transcribing") {
      if (finishingSide === "right" && side === "left") {
        pendingFinal = "leave"
        logEvent("pending-final", { action: "leave" })
      } else if (finishingSide === "left" && side === "right") {
        pendingFinal = "send"
        logEvent("pending-final", { action: "send" })
      }
    }
  }

  function currentSessionId() {
    try {
      const r = Sessions.Routed()
      return r && r.id ? String(r.id) : ""
    } catch {
      return ""
    }
  }

  function dismissPendingToast(p) {
    try {
      if (p && p.toast) p.toast.Dismiss()
    } catch {}
  }

  function cancelPendingSubmit(reason, showToast) {
    const p = pendingSubmit
    if (!p) return
    pendingSubmit = null
    try {
      if (p.timer) task.cancel(p.timer)
    } catch {}
    dismissPendingToast(p)
    logEvent("submit-cancelled", { reason })
    if (showToast !== false) {
      try {
        showTimedToast("info", T("appTitle"), T("submitCancelled"))
      } catch {}
    }
    try {
      Composer.Focus()
    } catch {}
  }

  function scheduleConfirmSubmit(text, prevText, targetSession, queue) {
    cancelPendingSubmit("superseded", false)
    const seconds = (confirmDelayMs / 1000).toFixed(1).replace(/\.0$/, "")
    const p = { prevText, text, toast: null, timer: null, targetSession, queue: !!queue }
    pendingSubmit = p
    logEvent("submit-pending", { delayMs: confirmDelayMs, targetSession, queue: !!queue })
    try {
      p.toast = Toast.Show({
        title: T("appTitle"),
        description: T(queue ? "submitPendingQueue" : "submitPending", seconds),
        duration: TOAST_SECONDS,
      })
    } catch {}
    p.timer = task.delay(confirmDelayMs / 1000, () => {
      if (pendingSubmit !== p) return
      pendingSubmit = null
      dismissPendingToast(p)
      if (!windowFocused || !Composer.Active()) {
        logEvent("submit-cancelled", { reason: "lost-focus" })
        return
      }
      if (p.targetSession && currentSessionId() !== p.targetSession) {
        logEvent("submit-cancelled", { reason: "session-changed", targetSession: p.targetSession, current: currentSessionId() })
        try {
          showTimedToast("info", T("appTitle"), T("submitCancelled"))
        } catch {}
        return
      }
      void doSubmit(text, p.queue ? "confirm-queue" : "confirm", p.targetSession, p.queue)
    })
  }

  async function doSubmit(text, source, targetSession, queue) {
    let after = ""
    try {
      after = Composer.Text() || ""
    } catch {}
    if (!windowFocused || !Composer.Active()) {
      logEvent("submit-skipped", { source, reason: "no-focus-or-composer" })
      return
    }
    if (targetSession && currentSessionId() !== targetSession) {
      logEvent("submit-skipped", { source, reason: "session-changed", targetSession, current: currentSessionId() })
      try {
        showTimedToast("info", T("appTitle"), T("submitCancelled"))
      } catch {}
      return
    }
    // Возвращаем фокус в композер именно текущей сессии и ещё раз проверяем,
    // что сессия не сменилась, прежде чем нажимать глобальный Enter.
    try {
      Composer.Focus()
    } catch {}
    await task.wait(0.06)
    if (!windowFocused || !Composer.Active() || (targetSession && currentSessionId() !== targetSession)) {
      logEvent("submit-skipped", { source, reason: "focus-or-session-changed-before-enter", targetSession, current: currentSessionId() })
      return
    }
    try {
      const isQueue = !!queue
      logEvent("ydotool-begin", { source, targetSession, queue: isQueue, focused: (() => { try { return Composer.Focused() } catch { return null } })() })
      // В OpenCode Desktop «в очередь» — это Alt+Enter (prompt.submit.first /
      // SubmitMode::QueueFirst), а Ctrl+Enter (SubmitAlternate) лишь
      // переключает обычный способ доставки.
      const r = await Process.RunAsync({
        program: "/usr/bin/ydotool",
        args: isQueue ? ["key", "56:1", "28:1", "28:0", "56:0"] : ["key", "28:1", "28:0"],
        timeout: 5,
      })
      await task.wait(0.2)
      try {
        after = Composer.Text() || ""
      } catch {}
      logEvent("ydotool-end", { ok: r.ok, code: r.code, afterLen: after.length, queue: isQueue })
      try {
        await App.WriteDataFileAsync(
          "last-send.json",
          JSON.stringify(
            {
              ts: new Date().toISOString(),
              textLen: text.length,
              submitMode: source,
              queue: isQueue,
              send: { ok: r.ok, code: r.code, stderr: (r.stderr || "").slice(0, 200), error: r.error },
              afterLen: after.length,
              after: after.slice(0, 200),
            },
            null,
            2,
          ),
        )
      } catch {}
    } catch (e) {
      log("ydotool send failed:", String(e && e.message ? e.message : e))
      logEvent("ydotool-error", { error: String(e && e.message ? e.message : e) })
    }
    if (after.trim().length > 0) {
      log("not submitted; left in composer")
      showTimedToast("info", T("appTitle"), T("insertedEnter"))
    }
  }

  function handleRecorderLine(raw) {
    const line = raw.trim()
    if (!line) return
    logEvent("rec-line", { line: line.slice(0, 200) })
    if (line.startsWith("device ")) {
      log("recorder:", line)
      return
    }
    if (line === "ready") {
      captureReady = true
      if (mode === "recording") announceRecording()
      return
    }
    if (line === "route-ready") {
      routeReady = true
      if (mode === "recording") announceRecording()
      return
    }
    if (line.startsWith("warning ")) {
      log("recorder:", line)
      return
    }
    if (line.startsWith("saved ")) {
      const path = line.slice(6).trim()
      void onSaved(path)
      return
    }
    if (line === "cancelled") {
      return
    }
    if (line.startsWith("silent")) {
      logEvent("rec-silent", { line })
      log("recorder: silent audio")
      if (mode === "finishing" || mode === "transcribing" || mode === "recording" || mode === "arming") {
        hideRecToast()
        captureGen++
        resetCaptureFlags()
        setMode("idle")
        toastError(T("silentRecording"))
      }
      return
    }
    if (line.startsWith("error")) {
      logEvent("rec-error", { line })
      log("recorder error:", line)
      if (mode === "arming" || mode === "recording" || mode === "finishing") {
        hideRecToast()
        captureGen++
        if (mode === "arming" || mode === "recording") sendRec("cancel")
        resetCaptureFlags()
        setMode("idle")
        toastError(T("recordFailed", line.replace(/^error[- ]?/, "").slice(0, 140)))
      }
    }
  }

  function startRecorder() {
    if (disposed) return
    try {
      recProc = Process.Spawn({
        program: PYTHON,
        args: ["-u", RECORDER, recDir],
        env: { VOICE_MIC_MATCH: "" },
        keepStdin: true,
      })
      logEvent("recorder-spawned")
      recBuf = ""
      recProc.Output.Connect((stream, text) => {
        if (stream !== "stdout") {
          if (stream === "stderr" && text) {
            log("recorder stderr:", text.trim().slice(0, 300))
            logEvent("rec-stderr", { text: text.trim().slice(0, 300) })
          }
          return
        }
        recBuf += text
        let idx
        while ((idx = recBuf.indexOf("\n")) >= 0) {
          const line = recBuf.slice(0, idx)
          recBuf = recBuf.slice(idx + 1)
          handleRecorderLine(line)
        }
      })
      recProc.Exited.Connect((exit) => {
        if (disposed) return
        logEvent("recorder-exited", { exit })
        log("recorder exited:", JSON.stringify(exit))
        recProc = null
        if (recSuppressRespawn) return
        task.delay(2, () => startRecorder())
      })
      log("recorder started")
    } catch (e) {
      logEvent("recorder-spawn-error", { error: String(e && e.message ? e.message : e) })
      log("recorder start failed:", String(e && e.message ? e.message : e))
    }
  }

  async function recoverMicAfterSilence() {
    if (recoveringMic || disposed) return
    recoveringMic = true
    let mac = ""
    try {
      const r = await Process.RunAsync({
        program: "/usr/bin/pactl",
        args: ["get-default-source"],
        timeout: 3,
      })
      const src = ((r && r.stdout) || "").trim()
      const m = /^bluez_input\.([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})/.exec(src)
      if (m) mac = m[1].toUpperCase()
    } catch {}
    logEvent("mic-recover-begin", { mac })
    recSuppressRespawn = true
    try {
      if (recProc && recProc.Running()) recProc.Kill()
    } catch {}
    // Даём процессу завершиться, чтобы новый рекордер открыл уже
    // переподключённое устройство.
    await task.wait(0.3)
    if (mac) {
      if (!disposed) toastError(T("micRecoverBt"))
      try {
        const d = await Process.RunAsync({
          program: "/usr/bin/bluetoothctl",
          args: ["disconnect", mac],
          timeout: 5,
        })
        logEvent("mic-recover-disconnect", { ok: !!(d && d.ok), code: d && d.code })
      } catch (e) {
        logEvent("mic-recover-error", { stage: "disconnect", error: String(e && e.message ? e.message : e) })
      }
      await task.wait(0.6)
      try {
        const c = await Process.RunAsync({
          program: "/usr/bin/bluetoothctl",
          args: ["connect", mac],
          timeout: 8,
        })
        logEvent("mic-recover-connect", { ok: !!(c && c.ok), code: c && c.code })
      } catch (e) {
        logEvent("mic-recover-error", { stage: "connect", error: String(e && e.message ? e.message : e) })
      }
      await task.wait(0.7)
    }
    recSuppressRespawn = false
    recoveringMic = false
    logEvent("mic-recover-end", { mac })
    if (!disposed && !recProc) startRecorder()
  }

  function armFinishWatchdog(gen) {
    logEvent("watchdog-arm", { gen, stage: "finishing" })
    task.delay(6, () => {
      if (disposed || captureGen !== gen) return
      if (mode === "finishing") {
        logEvent("watchdog-fire", { gen, stage: "finishing" })
        log("watchdog: recorder did not save in time, resetting")
        captureGen++
        toastError(T("micNotResponding"))
        resetCaptureFlags()
        setMode("idle")
        try {
          if (recProc && recProc.Running()) recProc.Kill()
        } catch {}
      }
    })
  }

  function armTranscribeWatchdog(gen) {
    logEvent("watchdog-arm", { gen, stage: "transcribing" })
    task.delay(75, () => {
      if (disposed || captureGen !== gen) return
      if (mode === "transcribing") {
        logEvent("watchdog-fire", { gen, stage: "transcribing" })
        log("watchdog: recognition stuck, resetting")
        captureGen++
        toastError("Распознавание зависло — сбрасываю")
        resetCaptureFlags()
        setMode("idle")
      }
    })
  }

  // --- Push-to-talk (события evdev-листенера) ---

  async function onPttDown() {
    const fromHold = mode === "hold-left" || mode === "hold-right"
    if (mode !== "idle" && !fromHold) {
      logEvent("ptt-down-ignored", { reason: "mode", reasonMode: mode })
      return
    }
    if (!windowFocused) {
      logEvent("ptt-down-ignored", { reason: "window-not-focused" })
      return
    }
    if (!Composer.Active()) {
      logEvent("ptt-down-ignored", { reason: "no-composer" })
      return
    }
    if (!recProc) {
      logEvent("ptt-down-ignored", { reason: "no-recorder" })
      toastError(T("recorderNotStarted"))
      return
    }
    if (fromHold && holdSessionId && currentSessionId() !== holdSessionId) {
      logEvent("ptt-down-ignored", { reason: "hold-session-changed" })
      toastError(T("sessionChanged"))
      cancelHold("session-changed")
      return
    }
    logEvent(fromHold ? "ptt-down-hold" : "ptt-down", { from: mode })
    if (pendingSubmit) cancelPendingSubmit("new-recording", false)
    stopSpeech()
    let existing = ""
    try {
      existing = Composer.Text() || ""
    } catch {}
    const kind = mode === "hold-left" ? "sentence" : mode === "hold-right" ? "paragraph" : existing.trim().length > 0 ? "paragraph" : "normal"
    const prevMode = mode
    armToken++
    captureGen++
    resetCaptureFlags()
    segmentKind = kind
    if (fromHold) {
      forceMulti = holdMulti
      captureSessionId = holdSessionId
    } else {
      forceMulti = false
      captureSessionId = currentSessionId()
    }
    logEvent("capture-session", { captureSessionId, gen: captureGen, segmentKind, from: prevMode })
    hideRecToast()
    setMode("arming")
    if (!sendRec("start")) {
      setMode("idle")
      toastError(T("recorderUnavailable"))
      return
    }
    const tok = armToken
    task.delay(4, () => {
      if (disposed || armToken !== tok) return
      if (mode === "arming" || (mode === "recording" && !announced)) {
        logEvent("start-watchdog-fire", { mode, announced, cap: captureReady, route: routeReady })
        const noAudio = !captureReady
        toastError(T("micNotResponding"))
        cancelCapture()
        if (noAudio) {
          // Звук так и не пошёл: часто это залипший SCO-транспорт Bluetooth
          // (в WirePlumber "Failure in Bluetooth audio transport"). Простого
          // перезапуска рекордера недостаточно — переподключаем гарнитуру.
          void recoverMicAfterSilence()
        } else {
          try {
            if (recProc && recProc.Running()) recProc.Kill()
          } catch {}
        }
      }
    })
  }

  function onPttStart() {
    logEvent("ptt-start", { from: mode })
    if (mode === "arming") {
      setMode("recording")
      announceRecording()
    }
  }

  async function onPttStop(side) {
    logEvent("ptt-stop", { from: mode, side: side || null })
    if (mode === "arming") {
      cancelCapture()
      return
    }
    if (mode !== "recording") return
    playCue("stop")
    hideRecToast()
    finishingMulti = forceMulti
    finishingSide = side || null
    pendingFinal = null
    setMode("finishing")
    sendRec("stop")
    armFinishWatchdog(captureGen)
  }

  function onPttCancel() {
    logEvent("ptt-cancel", { from: mode })
    if (mode === "arming" || mode === "recording") cancelCapture()
  }

  // --- Клик по плашке: старт/стоп (тоже с отправкой) ---

  async function toggleByClick(multi) {
    logEvent("click", { multi: !!multi, from: mode })
    if (mode === "arming" || mode === "recording") {
      if (mode === "recording") {
        playCue("stop")
        hideRecToast()
        finishingMulti = forceMulti
        finishingSide = null
        pendingFinal = null
        setMode("finishing")
        sendRec("stop")
        armFinishWatchdog(captureGen)
      } else {
        cancelCapture()
      }
      return
    }
    if (mode !== "idle") {
      logEvent("click-ignored", { reason: "mode", reasonMode: mode })
      return
    }
    if (!Composer.Active()) {
      logEvent("click-ignored", { reason: "no-composer" })
      toastError(T("openSession"))
      return
    }
    if (!recProc) {
      logEvent("click-ignored", { reason: "no-recorder" })
      toastError(T("recorderNotStarted"))
      return
    }
    if (pendingSubmit) cancelPendingSubmit("new-recording", false)
    stopSpeech()
    let existing = ""
    try {
      existing = Composer.Text() || ""
    } catch {}
    const kind = existing.trim().length > 0 ? "paragraph" : "normal"
    armToken++
    captureGen++
    resetCaptureFlags()
    segmentKind = kind
    captureSessionId = currentSessionId()
    logEvent("capture-session", { captureSessionId, gen: captureGen, segmentKind })
    forceMulti = !!multi
    setMode("recording")
    if (!sendRec("start")) {
      setMode("idle")
      toastError(T("recorderUnavailable"))
    }
  }

  // ---------- UI ----------

  ctx.AddComposerPill({
    id: "mic",
    order: 50,
    show: () => {
      let m = mode
      let d = dots
      try {
        const st = uiState.Get()
        if (st && st.mode) m = st.mode
        if (st && st.dots) d = st.dots
      } catch {}
      changed.Version()
      const ell = ".".repeat(Math.max(1, Math.min(3, d)))
      if (m === "recording") {
        return {
          label: T("pillRecording", ell),
          tone: "danger",
          title: T("titleRecording"),
        }
      }
      if (m === "transcribing" || m === "finishing") {
        return { label: T("pillTranscribing", ell), tone: "accent", title: T("titleTranscribing") }
      }
      if (m === "hold-left" || m === "hold-right") {
        return { label: T("pillHold"), tone: "accent", title: T("titleHold") }
      }
      return { label: T("pillIdle"), title: T("titleIdle") }
    },
    run: () => {
      void toggleByClick(false)
    },
  })

  ctx.AddCommand({
    id: "toggle",
    title: T("cmdToggleTitle"),
    description: T("cmdToggleDesc"),
    keywords: T("cmdToggleKeywords"),
    group: T("cmdGroup"),
    run: async () => {
      await toggleByClick(false)
    },
  })

  ctx.AddCommand({
    id: "toggle-multi",
    title: T("cmdMultiTitle"),
    description: T("cmdMultiDesc"),
    keywords: T("cmdMultiKeywords"),
    group: T("cmdGroup"),
    run: async () => {
      await toggleByClick(true)
    },
  })

  // ---------- Жизненный цикл ----------

  ctx.FocusChanged.Connect((focused) => {
    windowFocused = !!focused
    logEvent("focus", { focused: windowFocused })
    if (!windowFocused && pendingSubmit) cancelPendingSubmit("lost-focus", true)
    if (!windowFocused && (mode === "hold-left" || mode === "hold-right")) cancelHold("lost-focus")
    if (!windowFocused && (mode === "arming" || mode === "recording")) cancelCapture()
  })

  let ptt = null
  let pttBuf = ""

  function handlePttLine(line) {
    if (!line) return
    logEvent("ptt-line", { line })
    if (line === "escape") {
      if (pendingSubmit) cancelPendingSubmit("escape", true)
      if (mode === "hold-left" || mode === "hold-right") cancelHold("escape")
      return
    }
    if (line === "down") void onPttDown()
    else if (line === "start") onPttStart()
    else if (line === "stop") void onPttStop(null)
    else if (line === "stop-r") void onPttStop("right")
    else if (line === "stop-l") void onPttStop("left")
    else if (line === "ctrl-left-up") handleCtrlUp("left")
    else if (line === "ctrl-right-up") handleCtrlUp("right")
    else if (line === "cancel") onPttCancel()
  }

  function startListener() {
    if (disposed) return
    try {
      ptt = Process.Spawn({
        program: PYTHON,
        args: ["-u", LISTENER],
        env: { PTT_HOLD_DELAY },
      })
      logEvent("ptt-spawned")
      pttBuf = ""
      ptt.Output.Connect((stream, text) => {
        if (stream !== "stdout") {
          if (stream === "stderr" && text) {
            log("ptt stderr:", text.trim().slice(0, 300))
            logEvent("ptt-stderr", { text: text.trim().slice(0, 300) })
          }
          return
        }
        pttBuf += text
        let idx
        while ((idx = pttBuf.indexOf("\n")) >= 0) {
          const line = pttBuf.slice(0, idx).trim()
          pttBuf = pttBuf.slice(idx + 1)
          handlePttLine(line)
        }
      })
      ptt.Exited.Connect((exit) => {
        if (disposed) return
        logEvent("ptt-exited", { exit })
        log("ptt listener exited:", JSON.stringify(exit))
        ptt = null
        task.delay(2, () => startListener())
      })
      log("ptt listener started")
    } catch (e) {
      logEvent("ptt-spawn-error", { error: String(e && e.message ? e.message : e) })
      log("ptt listener start failed:", String(e && e.message ? e.message : e))
    }
  }

  logEvent("plugin-start", { contract: ctx.contract, locale: LOCALE, root: ROOT })
  void (async () => {
    try {
      await ensureBaseAssets()
    } catch (e) {
      log("ensureBaseAssets error:", String(e && e.message ? e.message : e))
    }
    try {
      await ensureDictionary()
    } catch (e) {
      log("ensureDictionary error:", String(e && e.message ? e.message : e))
    }
    if (!disposed) {
      startListener()
      startRecorder()
    }
    try {
      await ensureModels()
    } catch (e) {
      log("ensureModels error:", String(e && e.message ? e.message : e))
    }
  })()
  log(`loaded: contract=${ctx.contract}`)

  return () => {
    disposed = true
    if (pendingSubmit) cancelPendingSubmit("dispose", false)
    hideRecToast()
    sendRec("quit")
    stopSpeech()
  }
})
