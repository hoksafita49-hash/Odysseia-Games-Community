// 仅供隔离预览。由测试方持有 Chromium 页面、场景断言和证据，不启动服务或浏览器。
// 在同一文档预热一次并回到起点，再调用
//   const report = await measureVisualPerf(page, cycle, { rounds: 5 })
// cycle(page, index) 每轮操作真实控件、等待目标动画与断言完成，再返回同一基准场景。
// 例如 TableDemo 从首出经红方行棋、大众打牌、换三张、定缺回首出。不要导航或截图。
// 调用方另列检出版本、设备和场景，模拟触控与真机分列。不要写入账号、牌或原始帧。

// 在页面内采集相邻 rAF 时间戳。首帧就绪后才允许执行操作，结束时再收两帧。
// 包含自动化交互和等待期间的帧间隔，不能据此推断 GPU 绘制时间或实际呈现帧数。
function startFrames() {
  return new Promise((resolve, reject) => {
    const intervals = [];
    let previous;
    let frame = 0;
    let remaining = 0;
    let complete;
    let invalid = false;
    const timer = setTimeout(abort, 30000);

    function stop() {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", abort);
    }

    function abort() {
      invalid = true;
      stop();
      if (complete) complete(null);
      else reject(new Error("帧采样中断"));
    }

    function finish() {
      if (invalid) return null;
      remaining = 2;
      return new Promise((done) => {
        complete = done;
      });
    }

    function tick(time) {
      if (previous === undefined) resolve({ finish, stop });
      else intervals.push(time - previous);
      previous = time;
      if (complete) remaining--;
      if (complete && remaining === 0) {
        stop();
        complete(intervals);
        return;
      }
      frame = requestAnimationFrame(tick);
    }

    if (document.visibilityState !== "visible") {
      abort();
      return;
    }
    document.addEventListener("visibilitychange", abort);
    frame = requestAnimationFrame(tick);
  });
}

async function sample(page, cycle, index) {
  const probe = await page.evaluateHandle(startFrames);
  try {
    await cycle(page, index);
    const values = await probe.evaluate((p) => p.finish());
    if (!values?.length || values.some((ms) => !Number.isFinite(ms) || ms <= 0)) {
      throw new Error("无有效帧样本");
    }
    return values;
  } finally {
    try {
      await probe.evaluate((p) => p.stop());
    } finally {
      await probe.dispose();
    }
  }
}

// 只取聚合计数。两次均在计时区间外请求 GC，减少未回收临时对象对比较的干扰。
// CDP 的堆和节点计数可能含同一渲染进程的其他文档，单次差值不能证明泄漏。
async function snapshot(session) {
  await session.send("HeapProfiler.collectGarbage");
  const { usedSize } = await session.send("Runtime.getHeapUsage");
  const { documents, nodes, jsEventListeners } = await session.send("Memory.getDOMCounters");
  const counts = { heapBytes: usedSize, documents, nodes, listeners: jsEventListeners };
  for (const value of Object.values(counts)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("浏览器计数不可用");
  }
  return counts;
}

// 合并所有轮次，按帧等权。P95 取升序第 ceil(0.95 * n) 项，长帧定义为间隔 >= 50 ms。
function summarize(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const count = sorted.length;
  const durationMs = sorted.reduce((sum, ms) => sum + ms, 0);
  return {
    count,
    durationMs,
    meanMs: durationMs / count,
    p95Ms: sorted[Math.ceil(0.95 * count) - 1],
    maxMs: sorted[count - 1],
    longFrameThresholdMs: 50,
    longFrames: sorted.filter((ms) => ms >= 50).length,
  };
}

async function environment(page) {
  const browser = page.context().browser();
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    browser: browser?.browserType().name() ?? "chromium",
    version: browser?.version() ?? null,
    ...(await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio,
      touchPoints: navigator.maxTouchPoints,
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    }))),
  };
}

export async function measureVisualPerf(page, cycle, { rounds = 5 } = {}) {
  if (typeof cycle !== "function" || !Number.isSafeInteger(rounds) || rounds < 2) {
    throw new TypeError("需要场景往返回调和至少两轮采样");
  }
  const context = page.context();
  if (context.browser() && context.browser().browserType().name() !== "chromium") {
    throw new Error("此项堆与监听器计数需要 Chromium 的 CDP 会话");
  }
  const session = await context.newCDPSession(page);
  let phase = "读取基准";
  try {
    const env = await environment(page);
    const before = await snapshot(session);
    const intervals = [];
    for (let i = 0; i < rounds; i++) {
      phase = `第 ${i + 1} 轮场景往返`;
      intervals.push(...(await sample(page, cycle, i)));
    }
    phase = "读取结束计数";
    const after = await snapshot(session);
    if (JSON.stringify(env) !== JSON.stringify(await environment(page))) {
      throw new Error("采样环境变化");
    }
    const delta = {};
    for (const key of Object.keys(before)) delta[key] = after[key] - before[key];
    return { env, rounds, frames: summarize(intervals), before, after, delta };
  } catch {
    // 原始 Playwright 异常可能包含定位器和页面文字。
    throw new Error(`视觉性能采样失败（${phase}），请核对断言、前台可见性及每轮 30 秒上限`);
  } finally {
    await session.detach();
  }
}
