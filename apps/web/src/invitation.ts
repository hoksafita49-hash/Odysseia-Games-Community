// 引用只在当前标签临时保存。定位值仅用于首次兑换，不参与身份或房间准入判断。
const key = "odysseia.web.invitation";
export const lifetime = 600000;
type Stage = "return" | "retry" | "sent" | "login";
type Saved = { ref: string; expires: number; stage: Stage };

function read() {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export class Invitation {
  private snapshot = read();
  private saved: Saved | undefined;
  constructor(
    public locator: string | null,
    reset = false,
  ) {
    if (!this.snapshot) return;
    if (!reset && !locator) {
      try {
        const entry = JSON.parse(this.snapshot);
        if (
          typeof entry?.ref === "string" &&
          /^[\w-]{43}$/.test(entry.ref) &&
          Number.isSafeInteger(entry.expires) &&
          entry.expires > Date.now() &&
          entry.expires <= Date.now() + lifetime &&
          (entry.stage === undefined || ["return", "retry", "login"].includes(entry.stage))
        ) {
          this.saved = entry;
          return;
        }
      } catch {
        // 非法记录以及中断时仍在途的恢复请求均不可重放。
      }
    }
    this.persist(null);
  }
  private persist(value: Saved | null) {
    if (read() !== this.snapshot) return;
    try {
      const next = value && JSON.stringify(value);
      if (next) sessionStorage.setItem(key, next);
      else sessionStorage.removeItem(key);
      this.snapshot = next;
    } catch {
      // 配额用尽时移除上一个状态，避免刷新后重放。完全禁用时只在本页使用。
      if (this.snapshot === null) return;
      try {
        if (read() === this.snapshot) sessionStorage.removeItem(key);
        this.snapshot = null;
      } catch {
        this.saved = undefined;
      }
    }
  }
  get reference() {
    if (this.saved && (Date.now() >= this.saved.expires || read() !== this.snapshot)) this.clear();
    return this.saved?.ref;
  }
  get returning() {
    return !!this.reference && this.saved?.stage === "return";
  }
  get manual() {
    return !!this.reference && this.saved?.stage === "retry";
  }
  get login() {
    return !!this.reference && this.saved?.stage === "login";
  }
  remember(ref: string, expires: number) {
    this.locator = null;
    this.saved = { ref, expires, stage: "login" };
    this.persist(this.saved);
  }
  mark(stage: Stage) {
    if (!this.reference || !this.saved) return;
    this.saved.stage = stage;
    this.persist(this.saved);
  }
  clear() {
    this.saved = undefined;
    this.locator = null;
    this.persist(null);
  }
}
