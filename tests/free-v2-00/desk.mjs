// 合成登录试桌共用同一套窗口、退出与键盘信号处理。
import { createInterface } from "node:readline";

export function deskControls() {
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  const lines = createInterface({ input: process.stdin, terminal: false });
  lines.on("line", (line) => {
    if (line.trim() === "STOP") stop();
  });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return {
    signal,
    close() {
      lines.close();
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    },
  };
}

// 邀请会整页跳转。只标记本次临时试桌，跳走时停止观察。
export async function labelWindows(pages, name, signal) {
  for (const [i, page] of pages.entries()) {
    signal.throwIfAborted();
    await page.evaluate(
      (label) => {
        document.title = label;
        const observer = new MutationObserver(() => {
          if (document.title !== label) document.title = label;
        });
        observer.observe(document.querySelector("title"), {
          childList: true,
          characterData: true,
          subtree: true,
        });
        window.addEventListener("pagehide", () => observer.disconnect(), { once: true });
      },
      `第 ${i + 1} 窗 · ${name}`,
    );
  }
}

// 留在 withFour 的生存期内。交还后没有轮询、棋盘操作、代按再开或试走脚本。
export async function waitForPlayers(pages, signal) {
  const { promise, resolve } = Promise.withResolvers();
  function closed() {
    if (pages.every((p) => p.isClosed())) resolve();
  }
  for (const p of pages) p.on("close", closed);
  signal.addEventListener("abort", resolve, { once: true });
  try {
    closed();
    if (!signal.aborted) await promise;
  } finally {
    signal.removeEventListener("abort", resolve);
    for (const p of pages) p.off("close", closed);
  }
}
