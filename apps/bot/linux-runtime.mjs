import { Console } from "node:console";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { Writable } from "node:stream";

function need(ok) {
  if (!ok) throw Error("服务启动条件未确认");
}

function credentials(directory, service) {
  // 仅使用当前用户的私有服务凭据目录。身份取进程本身，不接受环境指定的 UID 或备用目录。
  const uid = process.getuid();
  need(uid > 0 && uid === process.geteuid());
  need(directory === `/run/user/${uid}/credentials/${service}.service`);
  need(realpathSync(directory) === directory);
  const root = lstatSync(directory);
  need(root.isDirectory() && root.uid === uid && [0o500, 0o700].includes(root.mode & 0o7777));
  let budget = 65536;
  function read(name) {
    const fd = openSync(
      `${directory}/${name}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    let bytes;
    try {
      const file = fstatSync(fd);
      need(
        file.isFile() &&
          file.uid === uid &&
          file.nlink === 1 &&
          [0o400, 0o600].includes(file.mode & 0o7777),
      );
      need(file.size > 0 && file.size <= budget);
      budget -= file.size;
      bytes = Buffer.alloc(file.size + 1);
      need(readSync(fd, bytes, 0, bytes.length, null) === file.size);
      const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes.subarray(0, file.size),
      );
      const value = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
      need(value.length && !/[\p{Cc}\ufeff]/u.test(value));
      return value;
    } finally {
      bytes?.fill(0);
      closeSync(fd);
    }
  }

  return read;
}

// 仅由专用 systemd 用户单元加载。进程各自只取得本单元的输入，不支持从命令行传入凭据。
export async function run(service, task) {
  process.exitCode = 1;
  const directory = process.env.CREDENTIALS_DIRECTORY;
  process.env = {};
  const sink = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  Object.defineProperty(process, "stdout", { value: sink });
  Object.defineProperty(process, "stderr", { value: sink });
  globalThis.console = new Console(sink, sink);
  const abort = new AbortController();
  const stop = () => abort.abort();
  let failed = false;
  const fail = () => {
    failed = true;
    stop();
  };
  process.on("SIGTERM", stop);
  const errors = ["SIGINT", "SIGHUP", "uncaughtException", "unhandledRejection"];
  for (const event of errors) process.on(event, fail);
  try {
    need(process.platform === "linux" && process.versions.node.split(".")[0] === "24");
    need(!process.channel && process.execArgv.every((a) => a === "--no-global-search-paths"));
    const read = credentials(directory, service);
    const { installDeployment } = await import("@odysseia/core/deployment");
    installDeployment(read("deployment"));
    const stopped = new Promise((resolve) =>
      abort.signal.addEventListener("abort", resolve, { once: true }),
    );
    await task(read, abort.signal, stopped);
    need(!failed);
    writeSync(1, service === "odysseia-bot-register-production" ? "REGISTERED\n" : "STOPPED\n");
    process.exitCode = 0;
  } catch (error) {
    // 第三方异常可能携带敏感信息，运行日志仅保留固定状态。
    if (service === "odysseia-bot" && error?.code === "BOT_CONFIG") {
      process.exitCode = 78;
      writeSync(1, "CONFIG_REQUIRED\n");
    } else writeSync(1, "FAILED\n");
  } finally {
    process.off("SIGTERM", stop);
    for (const event of errors) process.off(event, fail);
  }
}
