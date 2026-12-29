import type { HttpClient } from "./http.ts";

/**
 * GitHub 登录 Star 门禁（仅公开站可启用，自部署默认关闭）。
 *
 * 只约束 GitHub OAuth 渠道：拿到 accessToken 后、finishLogin 前查一次
 * GET /user/starred/{repo}（登录 token 可读自己的 star 状态，不额外申请 scope，不缓存）。
 * 204=已 star 放行，404=未 star 拒绝，其余状态码/网络异常一律 fail-close 当检测失败。
 */
export type GithubStarVerdict = "ok" | "required" | "error" | "skipped";

export type GithubStarGateOptions = {
  isPublicSite: boolean;
  required: boolean;
  repo: string;
};

/** 只有公开站且站长显式打开开关时才请求 GitHub */
export function shouldCheckGithubStar(opts: Pick<GithubStarGateOptions, "isPublicSite" | "required">): boolean {
  return opts.isPublicSite && opts.required;
}

export async function checkGithubStar(
  http: Pick<HttpClient, "raw">,
  accessToken: string,
  opts: GithubStarGateOptions,
): Promise<GithubStarVerdict> {
  if (!shouldCheckGithubStar(opts)) return "skipped";
  const repo = opts.repo.trim().replace(/^\/+|\/+$/g, "");
  if (!repo) return "error";
  try {
    const res = await http.raw(`https://api.github.com/user/starred/${repo}`, {
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/vnd.github+json",
        "user-agent": "freebie-radar",
      },
    });
    if (res.status === 204) return "ok";
    if (res.status === 404) return "required";
    return "error";
  } catch {
    return "error";
  }
}
