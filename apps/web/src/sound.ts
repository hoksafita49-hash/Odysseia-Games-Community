import { onUnmounted, ref } from "vue";

const key = "odysseia.d.audio.v1";

export function useSound() {
  let audio: AudioContext | undefined;
  const saved = ref(true);
  const muted = ref(false);
  let volume = 0.65 * 0.45;
  function read() {
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? "{}");
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch {
      saved.value = false;
    }
    return {};
  }
  function sync() {
    const prefs = read();
    muted.value = prefs.muted === true;
    const level = (x: unknown, fallback: number) =>
      typeof x === "number" && x >= 0 && x <= 100 ? x : fallback;
    volume = (level(prefs.master, 65) * level(prefs.ui, 45)) / 10000;
  }
  sync();
  function toggle() {
    muted.value = !muted.value;
    try {
      localStorage.setItem(key, JSON.stringify({ ...read(), muted: muted.value }));
      saved.value = true;
    } catch {
      saved.value = false;
    }
    if (muted.value) {
      void audio?.suspend().catch(() => {});
      return;
    }
    tone();
  }
  let lastTone = -Infinity;
  function tone(frequency = 659) {
    if (muted.value || !volume || document.hidden || !window.AudioContext) return;
    const now = performance.now();
    if (now - lastTone < 90) return;
    lastTone = now;
    try {
      audio ??= new AudioContext();
      const ctx = audio;
      void ctx
        .resume()
        .then(() => {
          if (
            performance.now() - now > 350 ||
            document.hidden ||
            muted.value ||
            ctx.state !== "running"
          )
            return;
          const note = ctx.createOscillator();
          const gain = ctx.createGain();
          note.frequency.value = frequency;
          gain.gain.setValueAtTime(0, ctx.currentTime);
          gain.gain.linearRampToValueAtTime(volume * 0.12, ctx.currentTime + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.14);
          note.connect(gain).connect(ctx.destination);
          note.start();
          note.stop(ctx.currentTime + 0.15);
        })
        .catch(() => {});
    } catch {
      /* 音频不可用不影响登录。 */
    }
  }
  function suspend() {
    if (document.hidden) void audio?.suspend().catch(() => {});
  }
  function storage(event: StorageEvent) {
    if (event.key === key) sync();
  }
  window.addEventListener("storage", storage);
  document.addEventListener("visibilitychange", suspend);
  onUnmounted(() => {
    window.removeEventListener("storage", storage);
    document.removeEventListener("visibilitychange", suspend);
    void audio?.close().catch(() => {});
  });
  return { saved, muted, toggle, tone };
}
