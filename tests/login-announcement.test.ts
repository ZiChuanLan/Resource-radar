import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { Hono } from "hono";

/**
 * 每次登录弹一次入站公告（仅公开站）。
 *
 * 纯逻辑在 lib/loginAnnouncement.ts（游客不弹、开关关闭不弹、同用户刷新不重弹、退出后再登录重弹）；
 * 服务端字段在 access.ts 的 onboarding settings；前端触发条件与后台勾选做静态断言。
 */

process.env.DATABASE_PATH = ":memory:";
process.env.SITE_MODE = "public";
delete process.env.LOGIN_REQUIRED;
process.env.ADMIN_TOKEN = "test-admin";
process.env.NODE_ENV = "test";
process.env.AI_BASE_URL = "";
process.env.PUSH_CHANNEL = "none";
process.env.ENABLE_SCHEDULER = "false";

const repoRoot = resolve(import.meta.dirname, "..");
const readWeb = (rel: string) => readFileSync(join(repoRoot, "src/web/src", rel), "utf8");

const db = await import("../src/server/db.ts");
const access = await import("../src/server/access.ts");
const auth = await import("../src/server/auth.ts");
const { LOGIN_ANNOUNCED_USER_KEY, nextLoginAnnouncement, readLoginAnnouncedUserId, writeLoginAnnouncedUserId } = await import(
  "../src/web/src/lib/loginAnnouncement.ts"
);

const app = new Hono();
before(() => {
  db.migrate();
  auth.registerAuthRoutes(app);
});
after(() => db.closeDb());

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

test("服务端开关默认 false，saveOnboarding 持久化 true，非法值回落 false", async () => {
  assert.equal(access.getOnboarding().showOnEveryLogin, false, "出厂默认关闭");

  const saved = access.saveOnboarding({ showOnEveryLogin: true });
  assert.equal(saved.showOnEveryLogin, true);
  assert.equal(access.getOnboarding().showOnEveryLogin, true, "写入 settings 后可读回");

  // 只改别的字段不会把开关冲掉
  assert.equal(access.saveOnboarding({ title: "新标题" }).showOnEveryLogin, true);

  const bad = access.saveOnboarding({ showOnEveryLogin: "yes" as never });
  assert.equal(bad.showOnEveryLogin, true, "非法类型不覆盖已有布尔值");

  const off = access.saveOnboarding({ showOnEveryLogin: false });
  assert.equal(off.showOnEveryLogin, false);
});

test("/api/site/bootstrap 下发 onboarding.showOnEveryLogin", async () => {
  access.saveOnboarding({ showOnEveryLogin: false });
  const offRes = await app.request("/api/site/bootstrap");
  assert.equal(offRes.status, 200);
  const offBody = (await offRes.json()) as { onboarding: { showOnEveryLogin?: boolean } };
  assert.equal(offBody.onboarding.showOnEveryLogin, false);

  access.saveOnboarding({ showOnEveryLogin: true });
  const onRes = await app.request("/api/site/bootstrap");
  const onBody = (await onRes.json()) as { onboarding: { showOnEveryLogin?: boolean } };
  assert.equal(onBody.onboarding.showOnEveryLogin, true);
  access.saveOnboarding({ showOnEveryLogin: false });
});

test("纯逻辑：游客不弹，开关关闭（含 selfhost）不弹", () => {
  assert.deepEqual(nextLoginAnnouncement({ enabled: true, userId: null, lastAnnouncedUserId: null }), {
    show: false,
    lastAnnouncedUserId: null,
  });
  // selfhost 前端传 enabled=false，即便已登录且没弹过也不弹
  assert.deepEqual(nextLoginAnnouncement({ enabled: false, userId: 7, lastAnnouncedUserId: null }), {
    show: false,
    lastAnnouncedUserId: null,
  });
});

test("纯逻辑：开关开启时登录弹一次，同用户刷新不重弹，退出后再登录重弹", () => {
  const first = nextLoginAnnouncement({ enabled: true, userId: 7, lastAnnouncedUserId: null });
  assert.deepEqual(first, { show: true, lastAnnouncedUserId: 7 });

  const refresh = nextLoginAnnouncement({ enabled: true, userId: 7, lastAnnouncedUserId: first.lastAnnouncedUserId });
  assert.deepEqual(refresh, { show: false, lastAnnouncedUserId: 7 });

  const logout = nextLoginAnnouncement({ enabled: true, userId: null, lastAnnouncedUserId: 7 });
  assert.deepEqual(logout, { show: false, lastAnnouncedUserId: null });

  const again = nextLoginAnnouncement({ enabled: true, userId: 7, lastAnnouncedUserId: logout.lastAnnouncedUserId });
  assert.equal(again.show, true, "退出后再次登录应重新弹");

  // 换一个账号登录也弹
  const other = nextLoginAnnouncement({ enabled: true, userId: 8, lastAnnouncedUserId: 7 });
  assert.equal(other.show, true);
});

test("纯逻辑：开关关闭时不写已弹标记，站长之后打开开关当前登录用户仍会收到一次", () => {
  const disabled = nextLoginAnnouncement({ enabled: false, userId: 7, lastAnnouncedUserId: null });
  assert.equal(disabled.show, false);
  assert.equal(disabled.lastAnnouncedUserId, null, "关闭时不能把用户记成已弹");
  assert.equal(nextLoginAnnouncement({ enabled: true, userId: 7, lastAnnouncedUserId: disabled.lastAnnouncedUserId }).show, true);
});

test("localStorage 读写：按用户 id 记录，null 清除，损坏值当没记过", () => {
  const s = memoryStorage();
  assert.equal(readLoginAnnouncedUserId(s), null);
  writeLoginAnnouncedUserId(s, 42);
  assert.equal(s.getItem(LOGIN_ANNOUNCED_USER_KEY), "42");
  assert.equal(readLoginAnnouncedUserId(s), 42);
  writeLoginAnnouncedUserId(s, null);
  assert.equal(s.getItem(LOGIN_ANNOUNCED_USER_KEY), null);
  s.setItem(LOGIN_ANNOUNCED_USER_KEY, "abc");
  assert.equal(readLoginAnnouncedUserId(s), null);
  assert.equal(readLoginAnnouncedUserId(null), null);
});

test("前端触发条件：仅公开站 + 开关打开 + 登录态出现时弹，不依赖 ONBOARDING_SEEN_PREFIX", () => {
  const controller = readWeb("hooks/useFeedController.ts");
  assert.ok(controller.includes("isPublicSite && bootData.onboarding?.enabled !== false && bootData.onboarding?.showOnEveryLogin === true"), "触发条件同时要求公开站与开关");
  assert.ok(controller.includes("if (next.show) setLoginAnnounceOpen(true)"), "复用 WelcomeModal，登录公告用独立 state 避免被身份切换的 closeOverlays 关掉");
  assert.ok(controller.includes("welcomeOpen: welcomeOpen || loginAnnounceOpen"), "对外仍通过 welcomeOpen 驱动 WelcomeModal");
  assert.ok(!controller.includes("radar_onboarding_seen"), "不复用版本号已读标记，刷新不重弹靠用户 id 记录");
  assert.ok(!controller.includes("ONBOARDING_SEEN_PREFIX"), "不绕过也不依赖旧已读键");

  const tab = readWeb("components/site/SiteAnnouncementsTab.tsx");
  assert.ok(tab.includes('t("每次登录时弹出公告")'), "管理端有勾选开关");
  assert.ok(tab.includes("showOnEveryLogin: draft.showOnEveryLogin === true"), "沿用 DraftSaveBar 保存流程");
  assert.ok(tab.includes("(draft.showOnEveryLogin === true) !== (onboarding.showOnEveryLogin === true)"), "勾选变化进入 dirty 判定");
  assert.ok(tab.includes("<DraftSaveBar"), "复用既有保存条");

  const enAdmin = readWeb("lib/i18n/en/admin.ts");
  assert.ok(enAdmin.includes('"每次登录时弹出公告"'), "英文词条齐全");
});
