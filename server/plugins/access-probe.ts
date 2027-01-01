import { toolFail, toolOk } from "./http-kit.js";

// Deliberately separate a local prerequisite check from data reads. A failed
// network request or a server-side denial can never become a successful probe.
export const accessOnly = {
  type: "boolean",
  description: "用户询问可用性、要求先核实授权或缺权限即停时，先传 true 仅查本地配置。配置齐全也不证明授权有效，若要求查数据须再正常查询。",
};

export function probeAccess(flag: unknown, source: string, missing: string[]) {
  if (flag === undefined || flag === false) return;
  if (flag !== true) return toolFail("accessOnly 只能为布尔值");
  const status = missing.length
    ? "缺少或无效的配置项为 " + missing.join("、") + "。在插件设置中检查，停止查询。"
    : "本地必需配置已填写，授权有效性尚未核实。";
  return toolOk("本地接入检查（" + source + "）：" + status + "未联网，未读取业务数据，不能据此判断有无记录。");
}
