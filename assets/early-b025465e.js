// 網頁程式還在下載時就先送出開站請求（session.boot），省下等程式的時間。
// 內容要和 App.tsx 的開站請求一模一樣，api.ts 的 call() 才會接手；憑證過期或沒登入就什麼都不做。
(function () {
  try {
    var token = localStorage.getItem("impr_sso_token");
    if (!token) return;
    var p = token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
    var exp = JSON.parse(atob(p + "===".slice(0, (4 - p.length % 4) % 4))).exp;
    if (!exp || exp * 1000 <= Date.now()) return;
    var hash = location.hash.replace(/^#\/?/, "");
    var parts = hash.split("/").filter(Boolean);
    var action = { projects: "project.get", survey: "survey.get" }[parts[0]];
    var payload = { dashboard: !hash };
    if (action && parts[1]) payload.page = { action: action, payload: { id: parts[1] } };
    var body = JSON.stringify({ action: "session.boot", token: token, payload: payload });
    var res = fetch("https://script.google.com/macros/s/AKfycbzdfMxvFuFmGmbafm9HtfSscsBU-OWYdFNrD-f7azSzQQEMwxtzvDAEm8NaR_5eMM0L7w/exec", { method: "POST", body: body });
    res.catch(function () {});
    window.__early = { body: body, res: res };
  } catch (e) { /* 任何問題都交給主程式照常開站 */ }
})();
