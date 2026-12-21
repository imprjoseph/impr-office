/** 對外 IP：辦公室打卡要比對。查過的放在這個分頁 10 分鐘，下次進考勤頁不必先等查 IP。 */
const IP_KEY = "impr_ip";
export function recentIp(): string {
  try {
    const v = JSON.parse(sessionStorage.getItem(IP_KEY) || "null");
    return v && Date.now() - v.at < 10 * 60e3 ? v.ip : "";
  } catch { return ""; }
}
export function lookupIp(): Promise<string> {
  return fetch("https://api.ipify.org?format=json").then(r => r.json()).then(j => {
    try { sessionStorage.setItem(IP_KEY, JSON.stringify({ ip: j.ip, at: Date.now() })); } catch { /* 無痕模式 */ }
    return j.ip as string;
  });
}
