/**
 * 每次登录弹一次入站公告（仅公开站，站长在「入站公告与新手引导」里开启）。
 * 记录「上次登录已弹过的用户 id」：同一用户刷新页面不再重复弹，退出后清空。
 */
export const LOGIN_ANNOUNCED_USER_KEY = "radar_login_announced_user";

export type LoginAnnouncementInput = {
  /** 仅公开站且公告开关、总开关都打开时为 true */
  enabled: boolean;
  /** 当前登录用户 id；游客为 null */
  userId: number | null;
  /** 上次登录时已弹过的用户 id */
  lastAnnouncedUserId: number | null;
};

export function nextLoginAnnouncement(input: LoginAnnouncementInput): { show: boolean; lastAnnouncedUserId: number | null } {
  // 游客永不弹；退出（userId 回到 null）时清掉已弹标记，下次登录才会再弹
  if (input.userId === null) return { show: false, lastAnnouncedUserId: null };
  // 开关关闭时不标记已弹：站长之后打开开关，当前登录用户下次进站仍能收到一次
  if (!input.enabled) return { show: false, lastAnnouncedUserId: input.lastAnnouncedUserId };
  if (input.lastAnnouncedUserId === input.userId) return { show: false, lastAnnouncedUserId: input.userId };
  return { show: true, lastAnnouncedUserId: input.userId };
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readLoginAnnouncedUserId(storage: StorageLike | null | undefined): number | null {
  if (!storage) return null;
  try {
    const n = Number(storage.getItem(LOGIN_ANNOUNCED_USER_KEY));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function writeLoginAnnouncedUserId(storage: StorageLike | null | undefined, userId: number | null): void {
  if (!storage) return;
  try {
    if (userId === null) storage.removeItem(LOGIN_ANNOUNCED_USER_KEY);
    else storage.setItem(LOGIN_ANNOUNCED_USER_KEY, String(userId));
  } catch {
    /* 隐私模式下写不进去就不记，最多多弹一次 */
  }
}
