"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { Mic, MicOff } from "lucide-react";

type Rec = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
};
type RecCtor = new () => Rec;

function getCtor(): RecCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor };
  return w.SpeechRecognition || w.webkitSpeechRecognition;
}

/** Dictation with the browser's Web Speech API. Indian English (en-IN) by default, Hindi (hi-IN) on tap. */
type Lang = "hi-IN" | "en-IN";
const noop = () => () => {};
function readLang(): Lang {
  try {
    return localStorage.getItem("voice-lang-v2") === "hi-IN" ? "hi-IN" : "en-IN";
  } catch {
    return "en-IN";
  }
}

export function VoiceButton({ onText }: { onText: (text: string) => void }) {
  const supported = useSyncExternalStore(noop, () => !!getCtor(), () => false);
  const savedLang = useSyncExternalStore(noop, readLang, () => "en-IN" as Lang);
  const [langChoice, setLang] = useState<Lang | null>(null);
  const lang = langChoice ?? savedLang;
  const [listening, setListening] = useState(false);
  const rec = useRef<Rec | null>(null);

  function toggle() {
    if (listening) return rec.current?.stop();
    const Ctor = getCtor();
    if (!Ctor) return;
    const r = new Ctor();
    r.lang = lang;
    r.interimResults = false;
    r.continuous = true;
    r.onresult = (e) => {
      let t = "";
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) t += e.results[i][0].transcript;
      if (t.trim()) onText(t.trim());
    };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    r.start();
    setListening(true);
  }

  function switchLang() {
    const next = lang === "hi-IN" ? "en-IN" : "hi-IN";
    setLang(next);
    try {
      localStorage.setItem("voice-lang-v2", next);
    } catch {}
  }

  if (!supported) return null;
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={toggle}
        aria-pressed={listening}
        aria-label={listening ? "Stop dictation" : "Speak the instruction"}
        className={`inline-flex size-10 items-center justify-center rounded-xl transition active:scale-95 ${
          listening ? "animate-pulse bg-danger-fill text-white" : "bg-surface-2 text-muted hover:text-fg"
        }`}
      >
        {listening ? <MicOff className="size-5" /> : <Mic className="size-5" />}
      </button>
      <button
        type="button"
        onClick={switchLang}
        title="Dictation language"
        className="inline-flex h-10 items-center gap-0.5 rounded-xl px-2 text-xs font-semibold text-muted hover:bg-surface-2"
        aria-label={`Dictation language: ${lang === "hi-IN" ? "Hindi" : "English"}. Tap to switch.`}
      >
        <span className={lang === "hi-IN" ? "text-accent" : "opacity-60"}>हिं</span>
        <span className="opacity-40">/</span>
        <span className={lang === "en-IN" ? "text-accent" : "opacity-60"}>EN</span>
      </button>
    </span>
  );
}
