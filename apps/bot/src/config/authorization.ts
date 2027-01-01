import { deployment } from "@odysseia/core/deployment";

export type Authorization = Readonly<{
  developerId: string;
  guildId: string;
  playerRoleIds: readonly string[];
  managerRoleIds: readonly string[];
}>;

// 由部署者通过受保护的配置文件维护。空配置既不接受登录也不授予管理权。
const config = deployment();
export const botApplicationId = config?.applicationId ?? "10001";
export const authorization: Authorization = Object.freeze({
  developerId: config?.developerId ?? "",
  guildId: config?.guildId ?? "10002",
  playerRoleIds: config?.playerRoleIds ?? Object.freeze([]),
  managerRoleIds: config?.managerRoleIds ?? Object.freeze([]),
});
