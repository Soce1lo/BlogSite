import { desktopMessage } from "./desktop-state.mjs";
import type { JobView } from "./ports";
import { errors, type Code } from "../protocol";

const guide = "docs/publisher-v2.md#发布等待与处理";
const explain = (text: string) => text + " 见 " + guide + "。";

// Only fixed, public wording belongs in RPC errors. Never interpolate the
// underlying exception, paths, titles, credentials or other clients' IDs.
const messages: Record<string, string> = {
  UNAUTHORIZED: "设备身份不可用。请核对本站的设备配对。",
  TARGET_MISMATCH: "站点、仓库或模式与绑定不符。请核对目标，避免写错网站。",
  REQUEST_CONFLICT: "该请求号已绑定另一份确认。请查原请求，避免重复交付。",
  PLAN_ALREADY_ACCEPTED: "该计划已经受理。请查原请求，不要换号发布。",
  REQUEST_NOT_FOUND: "未找到原请求，无法推断是否推送。请核对原编号、站点和交付记录，不要重发。",
  TARGET_BUSY: "本站正在处理交付、核验或配置变更。为避免覆盖，请先查原任务，开发和本地构建可继续。",
  TASK_CHANGED: "操作期间任务已更新。请重新查询原编号，避免用旧状态覆盖新结果。",
  TASK_CLOSED: "这个任务已经结束。请查原任务结果，不能继续写入。",
  BUILD_BUSY: "同一计划正在生成预览。为保持预览一致，请等本次构建完成后再打开。",
  MAINTENANCE_BUSY: "正在核对或变更本站配置。请等当前维护完成，避免交付身份在检查中途变化。",
  PREVIEW_REQUIRED: "尚未取得本批冻结预览，或产物摘要不符。请打开同一计划核对后再确认。",
  SITE_UPDATE_REQUIRED: "构建程序已变化。请先核对纯站点预览，避免把程序变化混进文章发布。",
  SOURCE_UNVERIFIED: "安装包缺少可核对的源码版本。请使用来自已提交源码的离线包。",
  REVIEW_REQUIRED: "尚有风险项或撤稿范围未确认。请逐项核对同一计划。",
  NO_ARTIFACT_CHANGE: "访客网站没有变化，未产生新提交。",
  NO_PUBLIC_CHANGE: "所选公开内容没有变化，无需发布。",
  CONFIRMATION_EXPIRED: "确认已超出有效时间。请重新核对本批预览后确认。",
  DELIVERY_DISABLED: "本站未启用交付，可以继续预览。启用前请核对目标与写入身份。",
  DELIVERY_AUTH_REQUIRED: "无法确认目标仓库的写入权限。请核对 Publisher 专仓身份，勿重复发布。",
  DELIVERY_DIRECTORY_INVALID: "交付目录或写入互斥文件不可用。请核对归属和访问权限。",
  DELIVERY_PUSH_UNKNOWN: "推送结果未知。保留原请求，核对候选提交和远端头，不要换号重发。",
  DELIVERY_HEAD_CHANGED: "远端头已变化。请按原请求对账，避免覆盖其他更新。",
  DELIVERY_HEAD_MISSING: "找不到预期的远端分支。请核对仓库与发布源，不要自行重建。",
  DELIVERY_GIT_FAILED: "未完成 Git 操作。请查原任务的推送状态，不能据此认定写入失败。",
  WORKER_INTERRUPTED: "工作进程未完整返回。交付请按原请求查证，不要重发。预览请核对原计划。",
  INTERRUPTED_BEFORE_PUSH: "原任务在推送开始前中断，已确认未写入。",
  RECONCILED_NOT_APPLIED: "已对账确认原推送没有生效。",
  PAGES_RATE_LIMIT: "GitHub 暂时限制查询。等待限流解除，再按原任务核验。",
  PAGES_API_FAILED: "未取得 GitHub 的部署信息。请检查访问权限和连接，按原任务核验。",
  PAGES_CONFIG_MISMATCH: "Pages 发布源与预期不符。请核对仓库、分支和根目录设置。",
  PAGES_DEPLOYMENT_TIMEOUT: "线上核验超过等待时限，暂不能登记上线。请查本批部署，继续核验原任务。",
  PAGES_DEPLOYMENT_FAILED: "对应提交的 Pages 部署未通过。请核对该次部署，不要重复推送。",
  ONLINE_BROWSER_FAILED: "浏览器中的页面检查未通过。请核对页面与资源，保留原任务。",
  ONLINE_BROWSER_UNAVAILABLE: "浏览器检查未能完成。请核对本机验收环境，保留原任务。",
  ONLINE_CONTENT_MISMATCH: "访客内容与冻结产物不符。请核对实际部署版本。",
  ONLINE_ROUTE_MISMATCH: "线上地址或跳转与计划不符。请核对新旧入口。",
  ONLINE_ASSET_MISMATCH: "线上附件或静态资源与计划不符。请核对资源更新和撤下范围。",
  ONLINE_VISIBILITY_MISMATCH: "发现范围与公开选择不符。请核对搜索、订阅和未列出页面。",
  BACKUP_CONFIG: "尚未配置可用的独立备份仓库。",
  BACKUP_DISABLED: "异地传输已停用，本机快照不受影响。",
  BACKUP_NOT_ALLOWED: "该版本没有补传许可。保留原回执，无需重发文章。",
  BACKUP_BUSY: "备份传输或状态核对尚未完成。请先查原版本，避免重复传输或切换策略。",
  BACKUP_CONFLICT: "备份策略、仓库或请求不匹配。请核对原绑定和版本。",
  BACKUP_UNAVAILABLE: "无法完成备份传输。请核对仓库连接，按原版本处理。",
};

function reason(code: string): string {
  if (Object.hasOwn(messages, code)) return messages[code];
  if (Object.hasOwn(errors, code)) return errors[code as Code];
  return "操作未完成。请核对本站的原任务状态与可用动作。";
}

export function failureMessage(code: string): string {
  return code.startsWith("DESKTOP_") ? desktopMessage(code) : explain(reason(code));
}

const progress: Record<JobView["stage"], string> = {
  accepted: "已受理，正在交给工作进程",
  preparing: "正在核对冻结产物并准备提交",
  pushing: "正在写入远端，结果尚未确认",
  pushed: "已确认推送，等待部署",
  deploying: "正在等待这个提交的 Pages 部署",
  verifying: "正在核对访客内容、发现范围与资源",
  verified: "已完成页面核验",
};

// A job's fact fields take precedence over a particular failure: a later
// verification or backup failure cannot retract a verified receipt.
export function jobMessage(job: JobView): string | undefined {
  const problem = job.problem?.code;
  if (job.onlineVerified) {
    if (job.backup.ecs === "pending") return explain("已核验并保存本机快照，异地备份尚未完成。无需重复发布。");
    if (job.backup.ecs === "failed") return explain("已核验并保存本机快照，异地备份失败。按允许的动作仅补传该版本。");
    if (problem) return explain("已有核验回执，本次复查未完成。保留原回执，按原任务查证。");
    return;
  }
  if (job.outcome === "running") return explain(progress[job.stage] + "。请按原请求查询，不要重复提交。");
  if (job.pushState === "unknown") return failureMessage("DELIVERY_PUSH_UNKNOWN");
  if (job.pushState === "confirmed") {
    const action = job.allowedActions.includes("verify") ? "请继续核验原任务，不要重复发布。" : "请查看已有任务，不要重新推送。";
    const detail = !problem ? "" : problem.startsWith("DESKTOP_") ? desktopMessage(problem) : reason(problem);
    return explain("已确认推送，尚未核验上线。" + detail + action);
  }
  if (job.pushState === "notApplied") return "本次未写入远端。" + (problem ? failureMessage(problem) : explain("请核对原任务结果。"));
  if (job.outcome === "needsAttention") return explain("工作进程已中断，尚未登记推送。请按原编号核对，避免重复交付。");
  return problem ? failureMessage(problem) : undefined;
}
