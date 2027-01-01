import { record } from "./discord-rest.js";

export type State = "connecting" | "ready" | "retrying" | "blocked" | "stopped";
type Session = { id: string; address: string; seq: number };

const initial = "wss://gateway.discord.gg";
const terminal = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

// 单个 Gateway 会话。仅进程内恢复，重启重新识别，绝不落盘令牌或原始帧。
export function connectGateway(
  applicationId: string,
  token: string,
  receive: (event: unknown) => void,
  report: (state: State) => void,
  stop: AbortSignal,
  track?: (task: Promise<void>) => void,
) {
  let session: Session | undefined;
  let socket: WebSocket | undefined;
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let identifyAfter = 0;

  function clear() {
    clearTimeout(heartbeat);
    clearTimeout(deadline);
    clearTimeout(retry);
    const old = socket;
    socket = undefined;
    if (old && old.readyState < 2) old.close(stop.aborted ? 1000 : 4000);
  }
  function reconnect(code = 0, minimum = 0) {
    clear();
    if (stop.aborted) return;
    if (terminal.has(code)) {
      session = undefined;
      report("blocked");
      return;
    }
    if (code === 4007 || code === 4009 || code === 1000) session = undefined;
    const delay = Math.min(120000, 1000 * 2 ** Math.min(7, attempts++)) + Math.random() * 1000;
    retry = setTimeout(
      open,
      Math.max(delay, minimum, session ? 0 : identifyAfter - performance.now()),
    );
    report("retrying");
  }
  function open() {
    if (stop.aborted) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${session?.address ?? initial}/?v=10&encoding=json`);
    } catch {
      reconnect();
      return;
    }
    socket = ws;
    let interval = 0;
    let awaitingAck = false;
    deadline = setTimeout(reconnect, 30000);
    function send(op: number, d: unknown) {
      if (socket !== ws) return;
      try {
        if (ws.readyState !== 1) throw Error();
        ws.send(JSON.stringify({ op, d }));
      } catch {
        reconnect();
      }
    }
    function beat() {
      if (socket !== ws) return;
      if (awaitingAck) return reconnect();
      awaitingAck = true;
      heartbeat = setTimeout(beat, interval);
      send(1, session?.seq ?? null);
    }
    // 切换连接后旧套接字可能还在关闭。每一条都要等到各自的关闭事件。
    const closed = new Promise<void>((resolve) => {
      ws.onclose = (event) => {
        resolve();
        if (socket === ws) reconnect(event.code, event.code === 4008 ? 60000 : 0);
      };
    });
    track?.(closed);
    ws.onerror = () => {
      if (socket === ws && ws.readyState < 2) reconnect();
    };
    ws.onmessage = ({ data }) => {
      if (socket !== ws) return;
      let packet: unknown;
      try {
        packet = JSON.parse(data);
      } catch {
        return reconnect();
      }
      if (!record(packet)) return reconnect();
      const { op, t, d, s } = packet;
      switch (op) {
        case 10: {
          if (
            interval ||
            !record(d) ||
            typeof d.heartbeat_interval !== "number" ||
            !Number.isSafeInteger(d.heartbeat_interval) ||
            d.heartbeat_interval < 1000
          )
            return reconnect();
          interval = d.heartbeat_interval;
          heartbeat = setTimeout(beat, Math.random() * interval);
          if (session) send(6, { token, session_id: session.id, seq: session.seq });
          else {
            identifyAfter = performance.now() + 5500;
            send(2, {
              token,
              intents: 0,
              properties: {
                os: process.platform,
                browser: "Odysseia Games",
                device: "Odysseia Games",
              },
            });
          }
          break;
        }
        case 1:
          if (interval) {
            awaitingAck = true;
            send(1, session?.seq ?? null);
          }
          break;
        case 11:
          awaitingAck = false;
          break;
        case 7:
          reconnect();
          break;
        case 9:
          if (d !== true) session = undefined;
          reconnect(0, 1000 + Math.random() * 4000);
          break;
        case 0: {
          if (!interval || typeof s !== "number" || !Number.isSafeInteger(s) || s < 0)
            return reconnect();
          if (t === "READY") {
            if (
              !record(d) ||
              !record(d.application) ||
              d.application.id !== applicationId ||
              !record(d.user) ||
              d.user.id !== applicationId ||
              d.user.bot !== true ||
              typeof d.session_id !== "string" ||
              !d.session_id ||
              typeof d.resume_gateway_url !== "string" ||
              !/^wss:\/\/gateway(?:-[a-z0-9-]+)?\.discord\.gg\/?$/.test(d.resume_gateway_url)
            )
              return reconnect(4004);
            session = {
              id: d.session_id,
              address: d.resume_gateway_url.replace(/\/$/, ""),
              seq: s,
            };
          }
          if (!session) return reconnect();
          session.seq = s;
          if (t === "READY" || t === "RESUMED") {
            attempts = 0;
            clearTimeout(deadline);
            report("ready");
          }
          // 恢复期间 Discord 可能先回放事件，最后才发 RESUMED。
          if (t === "INTERACTION_CREATE") receive(d);
          break;
        }
      }
    };
    report("connecting");
  }
  stop.addEventListener(
    "abort",
    () => {
      clear();
      session = undefined;
    },
    { once: true },
  );
  open();
}
