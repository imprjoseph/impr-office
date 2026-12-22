/** 定位：打卡要附座標，但不該讓人按了之後乾等。先開始定位，要用時多半已經好了。 */
export type Geo = { lat?: number; lng?: number };
const MAX_WAIT = 8000;
const FRESH = 60000;
let last: { at: number; promise: Promise<Geo> } | null = null;

/** 開始定位；1 分鐘內已經定位過（或正在定位）就沿用。抓不到回傳空物件。 */
export function locate(): Promise<Geo> {
  if (last && Date.now() - last.at < FRESH) return last.promise;
  const mine = {
    at: Date.now(),
    promise: new Promise<Geo>(res => {
      if (!navigator.geolocation) { res({}); return; }
      navigator.geolocation.getCurrentPosition(
        p => res({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => { if (last === mine) last = null; res({}); }, // 失敗不沿用，下次重試
        { timeout: MAX_WAIT, maximumAge: FRESH });
    }),
  };
  last = mine;
  return mine.promise;
}

/** 打卡時用：最多等 8 秒（例如沒理會瀏覽器的詢問），不會一直卡住。 */
export function locateSoon(): Promise<Geo> {
  return Promise.race([locate(), new Promise<Geo>(res => setTimeout(() => res({}), MAX_WAIT))]);
}

/** 已經允許過定位的才先暖身；沒允許過的不在開頁時跳出詢問。 */
export function warmLocation() {
  navigator.permissions?.query({ name: "geolocation" }).then(s => { if (s.state === "granted") locate(); }).catch(() => undefined);
}
