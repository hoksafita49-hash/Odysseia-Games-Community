import { fourWeb } from "./four-web.mjs";
import base from "./vite.config.ts";

export default async ({ mode, command }) => {
  if ((mode === "six" || mode === "seven" || mode === "seven-live") && command !== "build")
    throw Error("六款和七款入口仅用于构建");
  const entry = fourWeb(
    mode === "six" || mode === "seven" || mode === "seven-live" ? mode : "four",
  );
  const { ODYSSEIA_ORIGIN, ODYSSEIA_SOURCE_URL, ODYSSEIA_REVISION } = process.env;
  if (
    mode === "seven-live" ||
    (mode === "six" &&
      process.env.NODE_ENV !== "test" &&
      [ODYSSEIA_ORIGIN, ODYSSEIA_SOURCE_URL, ODYSSEIA_REVISION].some((v) => v !== undefined))
  ) {
    const { publicSource } = await import("./packages/core/dist/deployment.js");
    const binding = publicSource(ODYSSEIA_ORIGIN, ODYSSEIA_SOURCE_URL, ODYSSEIA_REVISION);
    Object.assign(entry.define, {
      "import.meta.env.ODYSSEIA_ORIGIN": JSON.stringify(binding.origin),
      "import.meta.env.ODYSSEIA_SOURCE_URL": JSON.stringify(binding.sourceUrl),
      "import.meta.env.ODYSSEIA_REVISION": JSON.stringify(binding.revision),
    });
  }
  return { ...base, ...entry, plugins: [...base.plugins, ...entry.plugins] };
};
