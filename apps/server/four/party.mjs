import * as fog from "@odysseia/bluff-deck/fog-harbor";
import * as fuse from "@odysseia/bomb-party";
import { fogPort } from "./fog-port.mjs";
import { fusePort } from "./fuse-port.mjs";

export function partyRoutes() {
  if (fuse.roundVersion !== "fuse-round-1" || fog.FOG_VERSION_2 !== "fog-harbor-draft-2")
    throw Error("派对游戏规则版本不匹配");
  return [
    { plan: { game: "fuse", count: 5 }, port: fusePort(fuse) },
    { plan: { game: "fog", count: 4 }, port: fogPort(fog) },
  ];
}
