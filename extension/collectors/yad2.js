// Reads a yad2.co.il search tab. Loaded into the board's page by the extension, then called with a job:
//   {mode: "feed", features: [...], maxPages: N}  -> every ad of the search, plus which ads have each feature
//      whole: true -> a search with more than N pages answers its first page and "tooBig" (the app splits it);
//      noMap: true -> the lists only
//   {mode: "details", ids: [...]}                 -> the full record of each ad
// One request at a time with a pause, the way a person paging the site loads them.
globalThis.__luachCollectors = globalThis.__luachCollectors || {};
globalThis.__luachCollectors.yad2 = async (JOB) => {
  const PAUSE = 450;
  const DEAL = location.pathname.includes("/forsale") ? "forsale" : "rent"; // the search the tab is on
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const errors = [];
  const getJson = async (url, opts) => {
    try {
      const r = await fetch(url, opts);
      if (!r.ok) { errors.push(`${r.status} ${url.slice(0, 120)}`); return null; }
      return await r.json();
    } catch (e) { errors.push(`${String(e).slice(0, 80)} ${url.slice(0, 120)}`); return null; }
  };

  if (JOB.mode === "details") {
    const items = {};
    for (const id of JOB.ids) {
      const j = await getJson(`https://gw.yad2.co.il/realestate-item/${id}`, { credentials: "include" });
      if (j && j.data) {
        const d = j.data;
        delete d.searchText;
        delete d.customer; // the owner's name and phone are not ours to keep
        if (d.metaData) delete d.metaData.images;
        items[id] = d;
      }
      await sleep(PAUSE);
    }
    return { items, errors };
  }

  const el = document.getElementById("__NEXT_DATA__");
  if (!el) {
    const check = /captcha|radware|shieldsquare/i.test(document.title + " " + document.body.innerText.slice(0, 600));
    return { blocked: check, errors: [check ? "יד2 מבקש אימות אנושי" : "לא דף חיפוש של יד2: " + document.title] };
  }
  const nd = JSON.parse(el.textContent);
  const feedQuery = (nd.props?.pageProps?.dehydratedState?.queries || []).find((q) =>
    String(q.queryKey?.[0]).endsWith("-feed") && q.queryKey?.[1]?.city);
  if (!feedQuery) return { errors: ["אין רשימת מודעות בדף: " + document.title] };
  const params = { ...feedQuery.queryKey[1] };
  delete params.page;

  const slim = (a) => ({
    token: a.token, adType: a.adType, price: a.price ?? null,
    rooms: a.additionalDetails?.roomsCount ?? null,
    sqm: a.additionalDetails?.squareMeter ?? a.metaData?.squareMeterBuild ?? null,
    property: a.additionalDetails?.property?.text ?? null,
    city: a.address?.city?.text ?? null, hood: a.address?.neighborhood?.text ?? null,
    street: a.address?.street?.text ?? null, houseNo: a.address?.house?.number ?? null,
    floor: a.address?.house?.floor ?? null, lat: a.address?.coords?.lat ?? null, lon: a.address?.coords?.lon ?? null,
    images: (a.metaData?.images || (a.metaData?.coverImage ? [a.metaData.coverImage] : [])).slice(0, 24),
    agency: a.customer?.agencyName ?? null, approvedAt: a.dates?.approvedAt ?? null, onMap: false,
    priceBefore: a.priceBeforeTag ?? null,
  });
  const ads = {};
  const take = (list, fromMap) => {
    for (const a of list || []) {
      if (!a || !a.token || (a.adType !== "private" && a.adType !== "commercial")) continue;
      if (!ads[a.token]) ads[a.token] = slim(a);
      if (fromMap) ads[a.token].onMap = true;
    }
  };
  // "lookalike" holds ads outside the search and "yad1" holds building projects: both are left out.
  const BUCKETS = ["yad2", "private", "agency", "platinum", "trio", "booster", "kingOfTheHar", "leadingBroker"];
  const takeFeed = (data) => { for (const b of BUCKETS) take(data[b], false); };

  const first = feedQuery.state.data;
  takeFeed(first);
  const totalPages = first.pagination?.totalPages || 1;
  const total = first.pagination?.total ?? null;
  // "whole": a search with more pages than the lists show is not paged here; the app reads it again in parts.
  const tooBig = !!JOB.whole && totalPages > (JOB.maxPages || 10);
  const lastPage = tooBig ? 1 : Math.min(totalPages, JOB.maxPages || 10);
  const slug = (nd.query?.slug || [])[0];
  const dataUrl = (pathAndQuery) => {
    const u = new URL(pathAndQuery, location.origin);
    return `/realestate/_next/data/${nd.buildId}${u.pathname.replace(/^\/realestate/, "")}.json${u.search}`;
  };
  let pagesRead = 1;
  for (let page = 2; page <= lastPage; page++) {
    const qs = new URLSearchParams({ ...params, page: String(page) });
    qs.delete("region");
    let j = await getJson(dataUrl(`/realestate/${DEAL}/${slug}?${qs}`), { headers: { "x-nextjs-data": "1" } });
    if (j?.pageProps?.__N_REDIRECT) {
      await sleep(PAUSE);
      j = await getJson(dataUrl("/realestate" + j.pageProps.__N_REDIRECT), { headers: { "x-nextjs-data": "1" } });
    }
    const q = (j?.pageProps?.dehydratedState?.queries || []).find((x) => x.queryKey?.[0] === feedQuery.queryKey[0]);
    if (q?.state?.data) { takeFeed(q.state.data); pagesRead++; } else errors.push(`עמוד ${page} חזר ריק`);
    await sleep(PAUSE);
  }

  // The map answers with up to 200 located ads per request; with a feature filter it tells which ads have it.
  // At 200 the answer is cut: an ad missing from it may still have the feature. For the features the search
  // insists on (JOB.wholeFeatures) such a map is asked again in price bands until every band is under the cap;
  // the map's own per-neighbourhood counts (clusters) tell whether the bands together hold them all.
  const MAP_CAP = 200, BAND_ASKS = 8;
  const mapUrl = (extra) => `https://gw.yad2.co.il/realestate-feed/${DEAL}/map?` + new URLSearchParams(
    Object.fromEntries(Object.entries({ ...params, ...extra }).filter(([, v]) => v !== null && v !== undefined && v !== "")));
  const askMap = async (extra) => {
    const j = await getJson(mapUrl(extra), { credentials: "include" });
    await sleep(PAUSE);
    return j?.data?.markers ? j.data : null;
  };
  const counted = (d) => (d.clusters || []).reduce((s, c) => s + (c.docCount || 0), 0);
  const inBands = async (f, first) => {
    const got = new Set(first.markers.map((m) => m.token));
    const lo0 = params.minPrice ? +params.minPrice : null, hi0 = params.maxPrice ? +params.maxPrice : null;
    const queue = [[lo0, hi0, first.markers]];
    let asks = 0;
    while (queue.length) {
      const [lo, hi, sample] = queue.shift();
      const ps = sample.map((m) => m.price).filter((x) => x > 0 && (lo === null || x >= lo) && (hi === null || x <= hi)).sort((a, b) => a - b);
      let mid = ps[Math.floor(ps.length / 2)];
      if (mid !== undefined && hi !== null && mid >= hi) mid = hi - 1;
      if (mid === undefined || (lo !== null && mid < lo) || asks + 2 > BAND_ASKS) return false;
      for (const [a, b] of [[lo, mid], [mid + 1, hi]]) {
        asks++;
        const d = await askMap({ [f]: "1", minPrice: a === null ? null : String(a), maxPrice: b === null ? null : String(b) });
        if (!d) return false;
        d.markers.forEach((m) => got.add(m.token));
        take(d.markers, true);
        if (d.markers.length >= MAP_CAP) queue.push([a, b, d.markers]);
      }
    }
    return got.size >= counted(first) ? [...got] : false;
  };
  const features = {}, featuresCut = [];
  let mapOk = false;
  if (!JOB.noMap) {   // one part of a larger search: the lists only, the map was asked for the whole search
    const base = await askMap({});
    mapOk = !!base;
    take(base?.markers, true);
    for (const f of JOB.features || []) {
      const d = await askMap({ [f]: "1" });
      if (!d) continue;
      features[f] = d.markers.map((m) => m.token);
      take(d.markers, true);
      if (d.markers.length < MAP_CAP) continue;
      const all = (JOB.wholeFeatures || []).includes(f) ? await inBands(f, d) : false;
      if (all) features[f] = all; else featuresCut.push(f);
    }
  }
  return { total, totalPages, pagesRead, complete: pagesRead === totalPages, tooBig, mapOk, ads: Object.values(ads), features, featuresCut,
    mapCap: MAP_CAP, errors };
};
