import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

/**
 * GitHub 登录 Star 门禁（仅 SITE_MODE=public 且 GITHUB_STAR_REQUIRED=true）。
 *
 * 纯逻辑在 src/server/github-star.ts（204 放行 / 404 拒绝 / 其他状态码与网络异常 fail-close / 开关关闭与 selfhost 不请求），
 * 接线与前端提示做静态断言。
 */

const { checkGithubStar, shouldCheckGithubStar } = await import("../src/server/github-star.ts");
const { config } = await import("../src/server/config.ts");

const repoRoot = resolve(import.meta.dirname, "..");
const readFile = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");

type RawCall = { url: string; headers: Record<string, string> };

function fakeHttp(status: number | Error, calls: RawCall[] = []) {
  return {
    calls,
    async raw(url: string, opts?: { headers?: Record<string, string> }) {
      calls.push({ url, headers: opts?.headers ?? {} });
      if (status instanceof Error) throw status;
      return { status, url, headers: new Headers(), bytes: Buffer.alloc(0), body: "", contentType: "" };
    },
  };
}

const ON = { isPublicSite: true, required: true, repo: "ZiChuanLan/Resource-radar" };

test("配置默认值：门禁默认关闭，仓库指向改名后的 Resource-radar", () => {
  assert.equal(config.githubStarRequired, false, "自部署/默认不检查");
  assert.equal(config.githubStarRepo, "ZiChuanLan/Resource-radar");
});

test("开关判定：只有公开站 + 显式开启才检查", () => {
  assert.equal(shouldCheckGithubStar({ isPublicSite: true, required: true }), true);
  assert.equal(shouldCheckGithubStar({ isPublicSite: true, required: false }), false);
  assert.equal(shouldCheckGithubStar({ isPublicSite: false, required: true }), false, "selfhost 恒不检查");
  assert.equal(shouldCheckGithubStar({ isPublicSite: false, required: false }), false);
});

test("204 = 已 Star 放行，请求带登录 token 与 GitHub API 头", async () => {
  const http = fakeHttp(204);
  const verdict = await checkGithubStar(http, "gho_token", ON);
  assert.equal(verdict, "ok");
  assert.equal(http.calls.length, 1);
  assert.equal(http.calls[0]!.url, "https://api.github.com/user/starred/ZiChuanLan/Resource-radar");
  assert.equal(http.calls[0]!.headers.authorization, "Bearer gho_token");
  assert.equal(http.calls[0]!.headers.accept, "application/vnd.github+json");
  assert.ok(http.calls[0]!.headers["user-agent"], "必须带 User-Agent");
});

test("404 = 未 Star 拒绝", async () => {
  assert.equal(await checkGithubStar(fakeHttp(404), "gho_token", ON), "required");
});

test("其他状态码（500 / 403 / 301）一律 fail-close 当检测失败", async () => {
  for (const status of [500, 403, 401, 301, 200]) {
    assert.equal(await checkGithubStar(fakeHttp(status), "gho_token", ON), "error", `HTTP ${status}`);
  }
});

test("网络异常 fail-close，不抛到回调外层", async () => {
  assert.equal(await checkGithubStar(fakeHttp(new Error("ECONNRESET")), "gho_token", ON), "error");
});

test("开关关闭或 selfhost 时不发请求", async () => {
  const off = fakeHttp(204);
  assert.equal(await checkGithubStar(off, "gho_token", { ...ON, required: false }), "skipped");
  assert.equal(off.calls.length, 0, "开关关闭不能请求 GitHub");

  const selfhost = fakeHttp(204);
  assert.equal(await checkGithubStar(selfhost, "gho_token", { ...ON, isPublicSite: false }), "skipped");
  assert.equal(selfhost.calls.length, 0, "selfhost 恒不请求 GitHub");
});

test("仓库为空时 fail-close 不请求", async () => {
  const http = fakeHttp(204);
  assert.equal(await checkGithubStar(http, "gho_token", { ...ON, repo: "  " }), "error");
  assert.equal(http.calls.length, 0);
});

test("接线：GitHub 回调在 finishLogin 前检查，未 Star 走 login-github-star-required，不改 OAuth scope", () => {
  const auth = readFile("src/server/auth.ts");
  const cbStart = auth.indexOf('app.get("/api/auth/github/callback"');
  const cbEnd = auth.indexOf('app.post("/api/auth/app/exchange"');
  assert.ok(cbStart > 0 && cbEnd > cbStart, "能定位 GitHub 回调段");
  const cb = auth.slice(cbStart, cbEnd);

  const starIdx = cb.indexOf("checkGithubStar(http, accessToken");
  const finishIdx = cb.indexOf("return finishLogin(c, profile");
  assert.ok(starIdx > 0, "回调里调用 checkGithubStar");
  assert.ok(finishIdx > starIdx, "检查必须在 finishLogin 之前");
  assert.ok(cb.includes('loginFailure(c, app, "login-github-star-required")'), "未 Star 的失败锚点");
  assert.ok(cb.includes('loginFailure(c, app, "login-github-star-check-failed")'), "检测失败的失败锚点");
  assert.ok(cb.includes("isPublicSite"), "传入站点形态");
  assert.ok(cb.includes("required: config.githubStarRequired"), "传入开关");
  assert.ok(cb.includes("repo: config.githubStarRepo"), "传入仓库");
  assert.ok(auth.includes('url.searchParams.set("scope", "read:user user:email")'), "不额外申请 OAuth scope");

  const linuxdoStart = auth.indexOf('app.get("/api/auth/linuxdo/callback"');
  assert.ok(linuxdoStart > 0);
  assert.ok(!auth.slice(linuxdoStart, cbStart).includes("checkGithubStar"), "LINUX DO 渠道不受 Star 门禁影响");
  assert.ok(!auth.slice(cbEnd).includes("checkGithubStar"), "App 交接码等其它渠道不受影响");
});

test("前端：两种失败锚点有中英文提示和「去 Star 项目」链接", () => {
  const modal = readFile("src/web/src/components/AuthModal.tsx");
  assert.ok(modal.includes('"login-github-star-required"'), "AuthModal 认识未 Star 锚点");
  assert.ok(modal.includes('"login-github-star-check-failed"'), "AuthModal 认识检测失败锚点");
  assert.ok(modal.includes('t("去 Star 项目")'), "错误条给出去 Star 链接");
  assert.ok(modal.includes("<a href={REPO_URL}"), "链接指向项目仓库");
  assert.ok(modal.includes("REPO_URL"), "复用 shellConstants 的仓库地址");

  const wall = readFile("src/web/src/components/LoginWall.tsx");
  assert.ok(wall.includes('t("去 Star 项目")'), "登录墙同样给出提示与链接");

  const en = readFile("src/web/src/lib/i18n/en/misc.ts");
  for (const key of ["请先给项目点个 Star 再登录", "暂时无法确认 GitHub Star 状态，请稍后重试", "去 Star 项目"]) {
    assert.ok(en.includes(`"${key}"`), `英文词条：${key}`);
  }

  const controller = readFile("src/web/src/hooks/useFeedController.ts");
  assert.ok(controller.includes('h.startsWith("login-")'), "回跳 #login-github-star-* 会自动打开登录弹窗");
  assert.ok(controller.includes("authHashRef.current = h"), "回跳 hash 记进 ref，首屏 closeOverlays 不会把错误弹窗关掉");
  assert.ok(controller.includes("if (!authHashRef.current) setAuthOpen(false)"), "closeOverlays 跳过带错误 hash 的登录弹窗");
});
