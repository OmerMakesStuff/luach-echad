// The Facebook extension of "לוח אחד": a separate one, installed only by a person who chose to read Facebook groups
// (the main extension keeps to the four boards). It serves one program, the app on this computer (127.0.0.1:7461),
// and only three requests:
//   navigate {url}            open a Facebook group in this extension's own background tab
//   collect  {board, job}     read the group's feed with collectors/facebook.js
//   close    {board}          close that tab: the reading is done
// While a group is read, the debugger is attached to that one tab for one thing only: it tells the page to behave
// as if it were shown (Facebook loads posts only then), so the tab can stay in the background. Detached right after.
// It never types, posts, comments, joins, signs in, or touches any other site or tab.

const APP = "http://127.0.0.1:7461";
const IDLE_CLOSE_MS = 120000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const urlOf = (s) => { try { return new URL(s); } catch (e) { return null; } };
const isGroup = (s) => { const u = urlOf(s); return !!u && u.protocol === "https:" && u.hostname === "www.facebook.com" && u.pathname.startsWith("/groups/"); };
const isFacebook = (s) => { const u = urlOf(s); return !!u && u.protocol === "https:" && (u.hostname === "facebook.com" || u.hostname.endsWith(".facebook.com")); };

async function workTab() {
  const { tab } = await chrome.storage.session.get("tab");
  if (tab == null) return null;
  try { return await chrome.tabs.get(tab); } catch (e) { return null; }
}

function loaded(getId, ms) {
  return new Promise((resolve) => {
    const seen = new Set();
    const done = (how) => { chrome.tabs.onUpdated.removeListener(on); clearInterval(look); clearTimeout(limit); resolve(how); };
    const on = (id, info) => { if (info.status === "complete") { seen.add(id); if (id === getId()) done("complete"); } };
    chrome.tabs.onUpdated.addListener(on);
    const look = setInterval(() => { if (seen.has(getId())) done("complete"); }, 100);
    const limit = setTimeout(() => done("timeout"), ms);
  });
}

async function navigate({ url }) {
  if (!isGroup(url)) throw new Error("רק כתובת של קבוצת פייסבוק");
  let id = null;
  const wait = loaded(() => id, 45000);
  const tab = await workTab();
  if (tab) { await chrome.tabs.update(tab.id, { url }); id = tab.id; }
  else {
    const made = await chrome.tabs.create({ url, active: false });
    await chrome.storage.session.set({ tab: made.id });
    id = made.id;
  }
  chrome.tabs.update(id, { autoDiscardable: false }).catch(() => {});
  const how = await wait;
  await sleep(400);
  const now = await chrome.tabs.get(id);
  return { url: now.url, title: now.title, loaded: how };
}

async function collect({ board, job }) {
  if (board !== "facebook") throw new Error("לוח לא מוכר");
  const tab = await workTab();
  if (!tab) throw new Error("אין דף פתוח של הקבוצה");
  if (!isFacebook(tab.url)) return { blocked: true, errors: ["פייסבוק העביר לדף אחר"] };
  const target = { tabId: tab.id };
  await chrome.debugger.attach(target, "1.3");
  let res;
  try {
    await chrome.debugger.sendCommand(target, "Emulation.setFocusEmulationEnabled", { enabled: true });
    await chrome.scripting.executeScript({ target, world: "MAIN", files: ["collectors/facebook.js"] });
    [res] = await chrome.scripting.executeScript({
      target, world: "MAIN", args: [job || {}],
      func: async (j) => {
        try { return { ok: true, value: await globalThis.__luachCollectors.facebook(j) }; }
        catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
      },
    });
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
  const out = res && res.result;
  if (!out) throw new Error("הדף לא ענה");
  if (!out.ok) throw new Error(out.error);
  return out.value;
}

async function close() {
  const tab = await workTab();
  await chrome.storage.session.remove("tab");
  if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
  return !!tab;
}

const COMMANDS = { navigate, collect, close };
let running = false;

async function call(body) {
  const v = chrome.runtime.getManifest().version;
  const r = await fetch(APP + "/api/ext/poll", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Luach-Extension": v },
    body: JSON.stringify(Object.assign({ role: "facebook", version: v }, body)),
  });
  if (!r.ok) throw new Error("app " + r.status);
  const out = await r.json();
  if (out.reload && out.reload !== v) { setTimeout(() => chrome.runtime.reload(), 300); throw new Error("reloading"); }
  return out.job;
}

async function run(job) {
  let done;
  try {
    if (!COMMANDS[job.cmd]) throw new Error("בקשה לא מוכרת: " + job.cmd);
    done = { id: job.id, ok: true, result: await COMMANDS[job.cmd](job.args || {}) };
  } catch (e) {
    done = { id: job.id, ok: false, error: String((e && e.message) || e) };
  }
  await chrome.storage.session.set({ lastJob: Date.now() });
  try { await call({ done }); } catch (e) { /* the app went away */ }
}

async function loop() {
  if (running) return;
  running = true;
  const awake = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    for (;;) {
      const job = await call({});
      if (!job) continue;
      await chrome.storage.session.set({ lastJob: Date.now() });
      run(job);
    }
  } catch (e) {
    // the app is not running: stop asking until the alarm or the app's page starts it again
  } finally {
    clearInterval(awake);
    running = false;
  }
}

async function tidy() {
  const { lastJob } = await chrome.storage.session.get("lastJob");
  if (lastJob && Date.now() - lastJob <= IDLE_CLOSE_MS) return;
  await close();
}

chrome.alarms.onAlarm.addListener(() => { tidy(); loop(); });
chrome.runtime.onInstalled.addListener(() => { chrome.alarms.create("luach-facebook", { periodInMinutes: 1 }); loop(); });
chrome.runtime.onStartup.addListener(() => { chrome.alarms.create("luach-facebook", { periodInMinutes: 1 }); loop(); });
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.wake && sender.url && /^http:\/\/(127\.0\.0\.1|localhost):7461\//.test(sender.url)) loop();
});
