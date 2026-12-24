/**
 * 後端 API：Apps Script 部署，身分用帳號中心的憑證（和入口網站共用 localStorage）。
 * 以 text/plain 送 JSON，避開 Apps Script 不支援的 CORS 預檢。
 */
export const API_URL: string = import.meta.env.VITE_API_URL || "";
const TOKEN_KEY = "impr_sso_token";
// 帳號中心：登入與改密碼直接在新系統畫面裡完成，不經過舊入口網站。
export const AUTH_URL: string = import.meta.env.VITE_AUTH_URL ||
  "https://script.google.com/macros/s/AKfycbzBEXIU7diy0fdpz4p-N-pKCDem4xL5BnNSptSzRLYi8Hd3ccvLcLAPTY-K2WrLDclYZQ/exec";
export const LOGIN_EVENT = "impr-office-login";

export type Role = "admin" | "manager" | "accountant" | "staff" | "dispatch";
export interface Me { account: string; name: string; email: string; dept: string; manager: string; type: string; role: Role; /** 帳號管理員：可以開帳號、重設密碼 */ accountAdmin?: boolean }

export class ApiError extends Error {
  constructor(public code: string, message: string, public details?: unknown) { super(message); }
}

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

function setToken(token: string) {
  try { localStorage.setItem(TOKEN_KEY, token); } catch { /* 無痕模式寫不進去時，本頁仍可使用 */ }
}

/** 清掉登入狀態並請外框改顯示登入畫面。expired：只是時間到，同一個人再登入時仍可先顯示上次的畫面。 */
export function goLogin(expired = false): never {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* 無痕模式 */ }
  window.dispatchEvent(new CustomEvent(LOGIN_EVENT, { detail: { expired } }));
  throw new ApiError("TOKEN", "請重新登入");
}

export function logout() {
  try { localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem("impr_people_synced"); } catch { /* 無痕模式 */ }
  window.dispatchEvent(new Event(LOGIN_EVENT));
}

// 帳號資料併入本系統後，登入、改密碼直接找自己的後端，不必經原帳號中心轉送（開站時由後端告知，記在這台裝置）
const LOCAL_AUTH_KEY = "impr_office_auth_local";
export function setLocalAuth(on: boolean) {
  try { if (on) localStorage.setItem(LOCAL_AUTH_KEY, "1"); else localStorage.removeItem(LOCAL_AUTH_KEY); } catch { /* 無痕模式 */ }
}
export function localAuth(): boolean {
  try { return !!API_URL && localStorage.getItem(LOCAL_AUTH_KEY) === "1"; } catch { return false; }
}

/** 呼叫帳號中心（登入、改密碼）。帳號中心直接收 { action, ...欄位 }。 */
async function authCall(action: string, data: Record<string, unknown>, boot?: Record<string, unknown>): Promise<any> {
  let res: Response;
  try {
    const body = Object.assign({ action }, data);
    res = boot || localAuth()
      ? await fetch(API_URL, { method: "POST", body: JSON.stringify({ action: "auth", auth: body, boot }) })
      : await fetch(AUTH_URL, { method: "POST", body: JSON.stringify(body) });
  } catch {
    throw new ApiError("NETWORK", "無法連線到帳號中心，請檢查網路後再試");
  }
  let json: any;
  try { json = await res.json(); } catch { throw new ApiError("INTERNAL", "帳號中心暫時無法使用，請稍後再試"); }
  if (!json.ok) throw new ApiError(json.error.code, json.error.message);
  return json.data;
}

/**
 * 登入。帶 boot 時，由後端一次驗證並帶回開站資料（少一趟連線）；拿不到開站資料時回傳 null，照常自己開站。
 */
export async function login(account: string, password: string, boot?: Record<string, unknown>): Promise<any | null> {
  const data = await authCall("login", { account, password }, API_URL ? boot : undefined);
  setToken(data.token);
  return data.boot || null;
}

/** 目前憑證屬於哪個帳號（只用來對應這台裝置上的暫存，不是身分驗證）。 */
export function tokenAccount(): string {
  try {
    const p = getToken()!.split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p + "===".slice(0, (4 - p.length % 4) % 4)), c => c.charCodeAt(0))));
    return String(json.sub || "").toLowerCase();
  } catch { return ""; }
}

export async function changePassword(oldPassword: string, newPassword: string) {
  const data = await authCall("changePassword", { token: getToken(), oldPassword, newPassword });
  setToken(data.token);
}

export function hasValidToken(): boolean {
  const t = getToken();
  return !!t && !tokenExpired(t);
}

/** 只看憑證有沒有過期，不驗簽章（驗證由後端向帳號中心做）。 */
export function tokenExpired(token: string): boolean {
  try {
    const p = token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p + "===".slice(0, (4 - p.length % 4) % 4)), c => c.charCodeAt(0))));
    return !json.exp || json.exp * 1000 <= Date.now();
  } catch { return true; }
}

export async function call<T = any>(action: string, payload?: Record<string, unknown>): Promise<T> {
  const token = getToken();
  if (!token || tokenExpired(token)) goLogin(!!token);
  if (!API_URL) throw new ApiError("CONFIG", "尚未設定後端網址（VITE_API_URL）");
  let res: Response;
  try {
    const body = JSON.stringify({ action, token, payload: payload || {} });
    // 開站請求在網頁程式下載時就先送出了（early.js）；內容完全相同才接手，只用一次
    const early = (window as any).__early as { body: string; res: Promise<Response> } | undefined;
    if (early) delete (window as any).__early;
    res = await (early && early.body === body ? early.res : fetch(API_URL, { method: "POST", body }));
  } catch {
    throw new ApiError("NETWORK", "連線失敗，請檢查網路後再試");
  }
  let json: any;
  try { json = await res.json(); } catch { throw new ApiError("INTERNAL", "系統暫時無法使用，請稍後再試"); }
  if (json.ok) return json.data as T;
  const authCode = json.error.details && json.error.details.authCode;
  if (authCode === "TOKEN" || authCode === "DISABLED") goLogin();
  throw new ApiError(json.error.code, json.error.message, json.error.details);
}
