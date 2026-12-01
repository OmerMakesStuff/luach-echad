// Reads a Facebook GROUP tab: only the feed of the group that is open, as the signed-in person sees it.
// Used only when the person switched Facebook reading on in the app and installed this separate extension (it is
// off by default: Facebook's terms forbid automatic reading, and the risk is to the account that reads). Called with:
//   {mode: "feed", steps: 8, pause: 3500}   -> the posts of the feed, in the order Facebook shows them
//                                              (newest first when the address has ?sorting_setting=CHRONOLOGICAL)
// It makes no request of its own. It scrolls slowly so the page itself loads more, and presses only "See more"
// inside a post. It never reads who wrote a post; phone numbers, a name written next to one, WhatsApp links and
// people mentioned by a link are cut out of the text. It stops at a login, check or warning page.
// A post's address is taken only where Facebook shows it plainly (the id in a photo link, or a time link that
// already holds it); a step Facebook put in place against automatic readers is never worked around.
//
// What it depends on (found 21.11.2026; none of it is one of Facebook's random class names):
//   the feed            [role="feed"]
//   a post              [aria-posinset] inside it; far from the screen Facebook empties it (data-virtualized="true"),
//                       so posts are read at every step, not at the end
//   the text            [data-ad-rendering-role="story_message"]
//   the time            a[role="link"] span[aria-labelledby] -> the element with that id holds "4 hours ago"
//   the post's address  /groups/<group>/posts/<id>/ in the time link, or the id in a photo link's
//                       set=pcb.<id> / set=gm.<id>
// Facebook loads more posts only while the page counts as shown: the extension turns on focus emulation for the
// tab while it is read (background.js), so the tab stays in the background. "shown" in the answer tells how it went.
globalThis.__luachCollectors = globalThis.__luachCollectors || {};
globalThis.__luachCollectors.facebook = async (JOB) => {
  JOB = JOB || {};
  const STEPS = Math.min(Math.max(JOB.steps ?? 8, 0), 12); // never more than 12 scroll steps on one page
  const PAUSE = Math.max(JOB.pause ?? 3500, 3000);         // never faster than 3 s between steps
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * 900);
  const errors = [];

  // ---- a login, check or warning page: stop at once, never try anything ----
  const blockedWhy = () => {
    if (/^\/(login|checkpoint|recover|two_step_verification|two_factor|privacy\/consent|help\/contact)/.test(location.pathname)) return "דף כניסה או בדיקה של פייסבוק: " + location.pathname;
    if (document.querySelector('input[name="pass"], form[action*="/login"], #login_form')) return "פייסבוק מבקש כניסה לחשבון";
    for (const d of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
      const box = d.getBoundingClientRect();
      if (box.width < 50 || box.height < 50) continue; // the closed notification and chat panels: never read
      const m = /temporarily blocked|you.re temporarily|going too fast|misus(?:e|ing) this feature|security check|confirm your identity|account (?:has been )?(?:suspended|restricted|locked)|נחסמת|חסימה זמנית|חסום זמנית|בדיקת אבטחה|אימות זהות|החשבון (?:הושעה|הוגבל|ננעל)/i.exec(d.innerText.slice(0, 3000));
      if (m) return "פייסבוק מציג אזהרה: " + m[0];
    }
    return null;
  };
  let why = blockedWhy();
  if (why) return { ads: [], steps: 0, blocked: true, errors: [why] };
  if (JOB.mode && JOB.mode !== "feed") return { ads: [], steps: 0, errors: ["מצב לא מוכר: " + JOB.mode] };
  const group = (/^\/groups\/([^/]+)\/?$/.exec(location.pathname) || [])[1];
  let feed = null;
  for (let i = 0; group && i < 6 && !(feed = document.querySelector('[role="feed"]')); i++) await sleep(1000);
  if (!group || !feed) return { ads: [], steps: 0, blocked: true, errors: ["לא פיד של קבוצה (קבוצה פרטית שלא חברים בה, או דף אחר): " + location.pathname] };

  // ---- text: phone numbers out, with a name written right next to one ----
  // (regular expressions with letter codes are built from strings, so this file holds no invisible characters)
  const HEB = "\\u0590-\\u05ff";
  const PHONE = /(?<!\d)(?:\+?972[\s.-]?|0)(?:5\d|7\d|[23489])(?:[\s.-]?\d){7}(?!\d)/g;
  const WORD = "[A-Za-z" + HEB + "']{2,12}";
  const NOT_NAME = /^(?:ל?פרטים|נוספים|ב?טלפון|לטלפון|טל|ב?נייד|לנייד|ב?פלאפון|קשר|ב?וו?אטסאפ|ב?ווטסאפ|ב?ואטסאפ|להתקשר|התקשרו|חייגו|מספר|נא|לפנות|או|אל|של|עם|גם|רק|ניתן|אפשר|ל?תיאום|ביקור|ב?הודעה|הודעות|בלבד|תיווך|ללא|מיידית?|שלחו|לשלוח|tel|phone|call|whatsapp|mobile|or|at|me|sms)$/i;
  const INVISIBLE = new RegExp("[\\u200e\\u200f\\u202a-\\u202e\\u034f]", "g"); // direction marks Facebook adds
  const NBSP = new RegExp("\\u00a0", "g");
  const NOT_LETTER = new RegExp("[^A-Za-z" + HEB + "]", "g");
  const WA_LINK = /https?:\/\/(?:wa\.me|wa\.link|api\.whatsapp\.com|chat\.whatsapp\.com)\/\S*/gi; // a phone number as a link
  const TWO = "((?:" + WORD + "[ \\t]+)?" + WORD + ")";
  const AROUND_PHONE = new RegExp(TWO + "?([ \\t]*[:,\\-–—(]?[ \\t]*)(" + PHONE.source + ")([ \\t]*[,\\-–—(]?[ \\t]*" + TWO + "\\)?(?=[ \\t]*(?:[.,!\\n]|$)))?", "g");
  const scrub = (s, mentions) => {
    let t = (s || "").replace(NBSP, " ").replace(INVISIBLE, "");
    for (const name of mentions || []) if (name.length > 1) t = t.split(name).join(""); // people named by a link
    t = t.replace(WA_LINK, "");
    // "<one or two words> 050-1234567 <one or two words>": the words before are taken for a name when they open a
    // line or follow ":" or a word such as "לפרטים"; the words after when the line or sentence ends with them
    t = t.replace(AROUND_PHONE, (all, before, sep, phone, afterPart, after, offset, whole) => {
      const tail = after && after.split(/\s+/).every((w) => NOT_NAME.test(w)) ? afterPart : "";
      if (!before) return tail;
      const words = before.split(/\s+/), last = words[words.length - 1];
      if (NOT_NAME.test(last)) return before + sep + tail;                             // "לפרטים נוספים 050..."
      if (words.length === 2 && NOT_NAME.test(words[0])) return words[0] + " " + tail; // "להתקשר לדני 050..."
      const prev = (/(\S+)[ \t]*$/.exec(whole.slice(Math.max(0, offset - 30), offset)) || [])[1];
      if (!prev || /[:\-–—(]$/.test(prev) || NOT_NAME.test(prev.replace(NOT_LETTER, ""))) return tail; // "ביקור: דנה כהן 050..."
      if (/[,.!?]$/.test(prev)) return (words.length === 2 ? words[0] + " " : "") + tail; // "... יפה, דני 050..."
      return before + " " + tail;                                                      // a plain sentence: only the number goes
    });
    return t.replace(PHONE, "").replace(/^[ \t]*[,.;:][ \t]*$/gm, "").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  };

  // ---- the time: Facebook's own label for screen readers ("4 hours ago", "Yesterday at 10:15", "לפני 3 שעות") ----
  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
    "ינואר": 0, "פברואר": 1, "מרץ": 2, "מרס": 2, "אפריל": 3, "מאי": 4, "יוני": 5, "יולי": 6, "אוגוסט": 7, "ספטמבר": 8, "אוקטובר": 9, "נובמבר": 10, "דצמבר": 11 };
  const DATE = new RegExp("([a-z" + HEB + "]+)\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?|(\\d{1,2})\\s+ב?([a-z" + HEB + "]+)(?:,?\\s+(\\d{4}))?");
  const iso = (d) => { const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`; };
  const clock = (d, s) => {
    const m = /(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(s || "");
    if (!m) return false;
    let h = +m[1];
    if (m[3] && /pm/i.test(m[3]) && h < 12) h += 12;
    if (m[3] && /am/i.test(m[3]) && h === 12) h = 0;
    d.setHours(h, +m[2], 0, 0);
    return true;
  };
  const whenOf = (label) => { // -> an approximate local time, or null when the label is not understood
    const s = (label || "").trim().toLowerCase();
    if (!s) return null;
    const now = new Date();
    if (/^(just now|now|עכשיו|ממש עכשיו)$/.test(s)) return iso(now);
    const n = (x) => (/^(a|an|about an?|one)$/.test(x) ? 1 : +x);
    let m = /^(\d+|a|an|about an?|one)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|week|weeks)(?: ago)?$/.exec(s);
    if (m) {
      const unit = m[2][0] === "m" ? 60e3 : m[2][0] === "h" ? 3600e3 : m[2][0] === "d" ? 864e5 : 7 * 864e5;
      return iso(new Date(now - n(m[1]) * unit));
    }
    m = /^לפני\s+(?:כ-?)?(?:(\d+)\s+)?(דקה|דקות|שעה|שעות|שעתיים|יום|ימים|יומיים|שבוע|שבועות|שבועיים)$/.exec(s);
    if (m) {
      const two = /יים$/.test(m[2]) ? 2 : 1;
      const unit = m[2][0] === "ד" ? 60e3 : m[2].startsWith("שע") ? 3600e3 : m[2][0] === "י" ? 864e5 : 7 * 864e5;
      return iso(new Date(now - (m[1] ? +m[1] : two) * unit));
    }
    if (/^(yesterday|אתמול)/.test(s)) { const d = new Date(now - 864e5); clock(d, s); return iso(d); }
    m = DATE.exec(s);
    if (m) {
      const name = m[1] || m[5] || "", day = +(m[2] || m[4]), year = +(m[3] || m[6] || 0);
      const mon = MONTHS[name] ?? MONTHS[name.slice(0, 3)];
      if (mon !== undefined && day >= 1 && day <= 31) {
        const d = new Date(year || now.getFullYear(), mon, day, 12, 0, 0);
        if (!year && d > now) d.setFullYear(d.getFullYear() - 1);
        clock(d, s.replace(m[0], ""));
        return iso(d);
      }
    }
    return null;
  };

  // ---- exact times for the posts that came with the page itself (its own embedded data), by post id ----
  const exact = {};
  for (const sc of document.querySelectorAll('script[type="application/json"]')) {
    const t = sc.textContent;
    if (!t.includes("creation_time")) continue;
    let j; try { j = JSON.parse(t); } catch (e) { continue; }
    (function walk(o, depth) {
      if (!o || typeof o !== "object" || depth > 60) return;
      if (typeof o.creation_time === "number" && typeof o.url === "string") {
        const id = (/\/(?:posts|permalink)\/(\d+)/.exec(o.url) || [])[1];
        if (id) exact[id] = o.creation_time;
      }
      for (const v of Array.isArray(o) ? o : Object.values(o)) if (v && typeof v === "object") walk(v, depth + 1);
    })(j, 0);
  }

  // ---- one post ----
  const idOf = (href) => (/\/groups\/[^/]+\/(?:posts|permalink)\/(\d+)/.exec(href || "") || [])[1] || null;
  const inComment = (el, post) => { const a = el.closest('[role="article"]'); return !!a && a !== post && post.contains(a); };
  const messageOf = (post) => post.querySelector('[data-ad-rendering-role="story_message"]') || post.querySelector('[data-ad-comet-preview="message"], [data-ad-preview="message"]');
  const MORE = /^(see more|עוד|ראה עוד|ראו עוד|הצג עוד|קרא עוד)$/i;
  const seen = new Map();    // the post's place in the feed -> the ad
  const waiting = new Set(); // places whose time link Facebook has not drawn yet

  async function readPost(post) {
    const pos = +post.getAttribute("aria-posinset");
    let msg = messageOf(post);
    const photoLinks = [...post.querySelectorAll('a[href*="/photo"]')].filter((a) => !inComment(a, post));
    if (!msg && !photoLinks.length) return; // emptied by Facebook (far from the screen), still loading, or nothing to read
    if (msg) {
      const more = [...msg.querySelectorAll('[role="button"]')].find((b) => MORE.test(b.innerText.trim()) && !b.closest("a[href]"));
      if (more) { more.click(); await sleep(jitter(700)); msg = messageOf(post) || msg; } // the only click this script makes
    }
    // The other marked parts are NOT read: "profile_name" is the writer, "title" is "Photos from <the writer>'s
    // post", and "description" / "meta" hold random letters Facebook plants for automatic readers.
    const mentions = msg ? [...msg.querySelectorAll('a[href*="/user/"], a[href*="profile.php"], a[href*="/people/"]')].map((a) => a.innerText.trim()).sort((a, b) => b.length - a.length) : [];
    const text = scrub(msg ? msg.innerText.replace(/\s*(See less|הצג פחות|ראה פחות)\s*$/i, "") : "", mentions);
    // the post's id: a photo link carries it (set=pcb.<id> for several photos, set=gm.<id> for one)
    let id = null;
    for (const a of photoLinks) {
      let set = ""; try { set = new URL(a.href).searchParams.get("set") || ""; } catch (e) { /* not an address */ }
      const m = /^(?:pcb|gm)\.(\d+)$/.exec(set);
      if (m) { id = m[1]; break; }
    }
    const imgs = [...new Set(photoLinks.map((a) => (a.querySelector("img") || {}).src).filter((s) => s && /^https:\/\/[^/]*fbcdn\.net\//.test(s)))];
    const plus = photoLinks.map((a) => (/\+(\d+)\s*$/.exec(a.innerText.trim()) || [])[1]).filter(Boolean)[0];
    if (!text && !imgs.length) return; // nothing to read in it (a video alone, a poll, a shared link)
    const ad = {
      id, url: null, text, time: null, time_text: null, time_exact: false,
      photos: imgs.slice(0, 3), // Facebook's picture addresses are signed and stop working after some days
      photo_count: new Set(photoLinks.map((a) => a.href.split("&")[0])).size + (plus ? +plus : 0),
      pos, id_from: id ? "photo" : null,
    };
    seen.set(pos, ad);
    if (!(await timeAndLink(post, ad))) waiting.add(pos);
  }

  // The time link. Facebook draws it a few seconds AFTER the post itself (measured: not there 4 s after the post
  // appeared, there a minute later), so a post that has none yet is looked at again at the next steps.
  async function timeAndLink(post, ad) {
    const links = [...post.querySelectorAll('a[role="link"]')].filter((a) => a.querySelector("span[aria-labelledby]") && !inComment(a, post)
      && !a.closest('[data-ad-rendering-role="profile_name"]') && !/\/user\/|\/photo|\/videos\/|\/reel\//.test(a.getAttribute("href") || ""));
    const timeLink = links.find((a) => a.getBoundingClientRect().width > 0) || links[0];
    if (!timeLink) return false;
    const lab = document.getElementById(timeLink.querySelector("span[aria-labelledby]").getAttribute("aria-labelledby").split(" ")[0]);
    ad.time_text = lab ? lab.textContent.trim() : null; // Facebook's own label for screen readers: "4 hours ago"
    if (!ad.id) {
      ad.id = idOf(timeLink.href);
      if (ad.id) ad.id_from = "time link";
    }
    return true;
  }
  const posts = () => [...feed.querySelectorAll("[aria-posinset]")];
  const posOf = (p) => +p.getAttribute("aria-posinset");
  async function readShown() {
    for (const post of posts()) {
      const pos = posOf(post);
      try {
        if (!seen.has(pos)) await readPost(post);
        else if (waiting.has(pos) && (await timeAndLink(post, seen.get(pos)))) waiting.delete(pos);
      } catch (e) { errors.push("פוסט " + pos + ": " + String(e).slice(0, 80)); }
    }
  }

  // ---- read, scroll one step, wait, read again ----
  // A step brings the first post not read yet to the top of the screen (Facebook fills in the posts around the
  // screen); when every post the page holds was read, it goes to the end of the feed, where Facebook loads more.
  const perStep = [];
  const looks = new Map(); // a post that stays empty is passed after two looks
  let steps = 0, still = 0, blocked = false;
  await readShown();
  perStep.push(seen.size);
  while (steps < STEPS && still < 3) {
    if ((why = blockedWhy())) { errors.push(why); blocked = true; break; }
    const before = seen.size, all = posts();
    const next = all.find((p) => !seen.has(posOf(p)) && (looks.get(posOf(p)) || 0) < 2);
    let to;
    if (next) {
      looks.set(posOf(next), (looks.get(posOf(next)) || 0) + 1);
      to = next.getBoundingClientRect().top + scrollY - 110;
    } else {
      const last = all[all.length - 1];
      to = last ? last.getBoundingClientRect().bottom + scrollY - 200 : scrollY + innerHeight * 0.9;
    }
    if (Math.abs(to - scrollY) < 60) to = scrollY + innerHeight * 0.8;
    window.scrollTo(0, Math.round(to));
    steps++;
    await sleep(jitter(PAUSE));
    await readShown();
    perStep.push(seen.size - before);
    still = seen.size === before ? still + 1 : 0;
  }
  if (waiting.size && !blocked) { await sleep(jitter(PAUSE)); await readShown(); } // the last posts' time links, no scrolling
  if ((why = blockedWhy()) && !blocked) { errors.push(why); blocked = true; }
  const shown = document.visibilityState === "visible";
  if (!shown && steps && perStep[perStep.length - 1] === 0) errors.push("הלשונית לא מוצגת על המסך: פייסבוק לא טוען פוסטים נוספים בלשונית רקע");
  else if (still >= 3) errors.push("שלוש גלילות בלי פוסט חדש: סוף הפיד, או שפייסבוק הפסיק לטעון");
  const ads = [...seen.values()].sort((a, b) => a.pos - b.pos);
  for (const ad of ads) {
    ad.url = ad.id ? `https://www.facebook.com/groups/${group}/posts/${ad.id}/` : null;
    ad.time_exact = !!(ad.id && exact[ad.id]);                                           // the page's own data had this post's time
    ad.time = ad.time_exact ? iso(new Date(exact[ad.id] * 1000)) : whenOf(ad.time_text); // else worked out from the label
  }
  const top = Math.max(0, ...seen.keys());
  // the group's own name, as the page shows it (its heading, else the tab's title without "(3)" and "| Facebook")
  const heading = document.querySelector('[role="main"] h1');
  const name = ((heading && heading.innerText) || document.title || "").replace(/^\(\d+\+?\)\s*/, "").replace(/\s*\|\s*Facebook\s*$/i, "").trim().slice(0, 120);
  const out = {
    ads, steps, per_step: perStep, shown, name,
    loaded: posts().length,                                                              // posts the page holds now
    skipped: posts().filter((p) => posOf(p) < top && !seen.has(posOf(p))).length,        // passed with nothing to read
    no_time: waiting.size, group, newest_first: /sorting_setting=CHRONOLOGICAL/i.test(location.search), errors,
  };
  if (blocked) out.blocked = true;
  return out;
};
