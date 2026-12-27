// background.js
// Keeps a per-tab list of detected videos and starts downloads (see jobs.js).
// The list lives in storage.session because MV3 service workers are shut down when idle.

import { createJob, completion, notify } from "./jobs.js";

const MEDIA_EXT = /\.(mp4|webm|m4v|mov|mkv|ogv|flv|m3u8|mpd)$/i;

// Sites whose streams can't be saved directly; the local yt-dlp helper handles them.
const HELPER_SITE = /^https:\/\/([\w-]+\.)?(youtube\.com|youtu\.be|instagram\.com|tiktok\.com)\//i;
const HELPER_VIDEO = [
    /^https:\/\/(www\.|m\.)?youtube\.com\/(watch\?(.*&)?v=|shorts\/|live\/)[\w-]+/i,
    /^https:\/\/youtu\.be\/[\w-]+/i,
    /^https:\/\/(www\.)?instagram\.com\/([\w.]+\/)?(p|reel|reels|tv)\/[\w-]+/i,
    /^https:\/\/(www\.)?instagram\.com\/stories\/[\w.]+/i,
    /^https:\/\/(www\.)?tiktok\.com\/@[\w.-]+\/video\/\d+/i,
];
const isHelperVideo = (url) => HELPER_VIDEO.some((pattern) => pattern.test(url));

// Serialize storage updates so simultaneous detections don't overwrite each other.
let queue = Promise.resolve();
const locked = (task) => (queue = queue.then(task).catch((e) => console.error(e)));

const tabKey = (tabId) => `tab:${tabId}`;

async function readTab(tabId) {
    const key = tabKey(tabId);
    const data = await chrome.storage.session.get(key);
    return data[key] || { videos: {}, hidden: [] };
}

const writeTab = (tabId, state) => chrome.storage.session.set({ [tabKey(tabId)]: state });

function pathOf(url) {
    try { return new URL(url).pathname; } catch { return ""; }
}

function fileNameOf(url) {
    const last = pathOf(url).split("/").pop() || "";
    try { return decodeURIComponent(last).replace(MEDIA_EXT, ""); } catch { return last.replace(MEDIA_EXT, ""); }
}

function typeOf(url, contentType = "") {
    if (/mpegurl/i.test(contentType)) return "m3u8";
    if (/dash\+xml/i.test(contentType)) return "mpd";
    const ext = pathOf(url).match(MEDIA_EXT)?.[1].toLowerCase();
    if (ext) return ext;
    if (/\.(ts|m4s)$/i.test(pathOf(url))) return null; // stream fragments
    const mime = contentType.match(/^video\/(mp4|webm|quicktime|x-matroska|x-flv|ogg)/i)?.[1].toLowerCase();
    return mime ? { quicktime: "mov", "x-matroska": "mkv", "x-flv": "flv", ogg: "ogv" }[mime] || mime : null;
}

// Quality playlists referenced by a master playlist, so they aren't listed twice.
async function childPlaylists(url) {
    try {
        const res = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(8000) });
        const text = await res.text();
        if (!text.includes("#EXT-X-STREAM-INF")) return [];
        const lines = text.split(/\r?\n/).map((l) => l.trim());
        const refs = [];
        lines.forEach((line, i) => {
            if (line.startsWith("#EXT-X-STREAM-INF")) {
                const next = lines.slice(i + 1).find((l) => l && !l.startsWith("#"));
                if (next) refs.push(next);
            }
            if (line.startsWith("#EXT-X-MEDIA")) {
                const uri = line.match(/URI="([^"]+)"/);
                if (uri) refs.push(uri[1]);
            }
        });
        return refs.map((ref) => new URL(ref, res.url).href);
    } catch {
        return [];
    }
}

async function headSize(url) {
    try {
        const res = await fetch(url, { method: "HEAD", credentials: "include", signal: AbortSignal.timeout(8000) });
        return res.ok ? Number(res.headers.get("content-length")) || null : null;
    } catch {
        return null;
    }
}

async function addVideo(tabId, { url, name, size = null, contentType = "" }) {
    if (tabId < 0 || !/^https?:/i.test(url)) return;
    const type = typeOf(url, contentType);
    if (!type) return;

    const current = await readTab(tabId);
    if (current.videos[url] || current.hidden.includes(url)) return;

    // Network requests are done outside the lock so one slow server can't stall the rest.
    const children = type === "m3u8" ? await childPlaylists(url) : [];
    if (type !== "m3u8" && !size) size = await headSize(url);
    if (!name) {
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        name = tab?.title || fileNameOf(url) || "video";
    }

    await locked(async () => {
        const state = await readTab(tabId);
        state.hidden = [...new Set([...state.hidden, ...children])];
        for (const child of state.hidden) delete state.videos[child];
        if (!state.hidden.includes(url) && !state.videos[url]) {
            const quality = url.match(/(2160|1440|1080|720|480|360|240)p/i)?.[0];
            state.videos[url] = { url, name, type, size, resolution: quality || type.toUpperCase() };
        }
        await writeTab(tabId, state);
        const count = Object.keys(state.videos).length;
        chrome.action.setBadgeText({ tabId, text: count ? String(count) : "" }).catch(() => {});
    });
}

// Network detection: finds streams that never appear as a <video src> (blob/MSE players, iframes).
chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
        if (details.tabId < 0 || details.statusCode >= 400) return;
        const header = (n) => details.responseHeaders?.find((h) => h.name.toLowerCase() === n)?.value || "";
        const contentType = header("content-type");
        const type = typeOf(details.url, contentType);
        // MP4/WebM fetched by scripts are usually stream fragments, not whole files.
        const total = header("content-range").split("/")[1] || header("content-length");
        // Files fetched by scripts count only if large; small ones are usually fragments.
        if (!type || (!["m3u8", "mpd"].includes(type) && details.type !== "media" && !(Number(total) > 5e6))) return;
        addVideo(details.tabId, {
            url: details.url,
            contentType,
            size: type === "m3u8" ? null : Number(total) || null,
        });
    },
    { urls: ["http://*/*", "https://*/*"], types: ["media", "xmlhttprequest"] },
    ["responseHeaders"]
);

// Forget a tab's list when it loads a new page or closes.
chrome.webRequest.onBeforeRequest.addListener(
    ({ tabId }) => {
        if (tabId < 0) return;
        locked(() => chrome.storage.session.remove(tabKey(tabId)));
        chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    },
    { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] }
);
chrome.tabs.onRemoved.addListener((tabId) => locked(() => chrome.storage.session.remove(tabKey(tabId))));

// The story or post currently on screen, when the page exposes a direct file for it.
async function onScreen(tabId) {
    const media = await chrome.tabs.sendMessage(tabId, { action: "on_screen" }).catch(() => null);
    return media && { ...media, name: media.name || "story", size: null, resolution: `On screen (${media.type})` };
}

const sourceOf = (url) => /instagram\.com/i.test(url) ? "Instagram" : /tiktok\.com/i.test(url) ? "TikTok"
    : /youtube\.com|youtu\.be/i.test(url) ? "YouTube" : "Other";

async function listVideos(tabId, fallback = false) {
    const page = (await chrome.tabs.get(tabId).catch(() => null))?.url || "";
    const list = await findVideos(tabId, fallback);
    const user = page.match(/instagram\.com\/stories\/([\w.]+)/i)?.[1];
    if (user && user !== "highlights") {
        list.push({ url: `https://www.instagram.com/stories/${user}/`, name: `All stories: ${user}`, type: "page", size: null, resolution: "All stories" });
    }
    return list.map((v) => ({ ...v, folder: sourceOf(page) }));
}

async function findVideos(tabId, fallback) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const url = tab?.url || "";
    if (HELPER_SITE.test(url)) {
        if (!isHelperVideo(url)) return [];
        const list = [{ url, name: tab.title || "video", type: "page", size: null, resolution: "Up to 4K" }];
        const media = url.includes("instagram.com/stories/") ? await onScreen(tabId) : null;
        return media ? [media, ...list] : list;
    }
    // DASH manifests go to yt-dlp, which can join their audio and video.
    const { minMB = 1 } = await chrome.storage.local.get("minMB");
    const found = Object.values((await readTab(tabId)).videos)
        .filter((v) => ["m3u8", "mpd"].includes(v.type) || !v.size || v.size >= minMB * 1e6)
        .map((v) => (v.type === "mpd" ? { ...v, type: "page", helper: true } : v));
    // From the popup, any web page can also be handed to yt-dlp.
    if (fallback && /^https?:/i.test(url)) {
        found.push({ url, name: tab.title || "video", type: "page", helper: true, size: null, resolution: "Try with yt-dlp" });
    }
    return found;
}

const STORY = /^https:\/\/(?:www\.)?instagram\.com\/stories\/([\w.]+)(?:\/(\d+))?/i;

// Stories become ordinary browser downloads, listed by the open Instagram tab.
async function downloadStories([, user, id], options) {
    const tabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" });
    const tab = tabs.find((t) => t.url.includes(`/stories/${user}/`)) || tabs[0];
    if (!tab) throw new Error("Open Instagram in a tab first");
    const reply = await chrome.tabs.sendMessage(tab.id, { action: "stories", user, id }, { frameId: 0 })
        .catch(() => { throw new Error("Refresh the Instagram tab, then try again"); });
    if (!reply?.items) throw new Error(reply?.error || "Couldn't read the stories");
    const ids = [];
    for (const item of reply.items) ids.push(await createJob({ ...item, folder: "Instagram" }, options));
    return ids[ids.length - 1];
}

async function startDownload(video, options) {
    const story = video.type === "page" && video.url.match(STORY);
    if (story) return downloadStories(story, options);
    if (video.type === "page" && !video.helper && !isHelperVideo(video.url)) throw new Error("Open the video's own page first");
    return createJob(video, options);
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "download_all") {
        downloadAll().then(sendResponse);
        return true;
    }
    if (request.action === "video_data") {
        for (const video of request.data) addVideo(sender.tab?.id ?? -1, video);
        return false;
    }
    if (request.action === "get_video_list") {
        const tabId = request.tabId ?? sender.tab?.id ?? -1;
        listVideos(tabId, request.fallback).then(sendResponse);
        return true;
    }
    if (request.action === "download_video") {
        startDownload(request.video, { page: request.pageUrl || sender.tab?.url }).then(
            () => sendResponse({ status: "success" }),
            (e) => sendResponse({ status: "failure", message: e.message })
        );
        return true;
    }
    return false;
});

// One video per tab, two downloads at a time.
let batch;
function downloadAll() {
    batch ??= (async () => {
        // Stops the service worker from sleeping while the queue waits.
        const awake = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
        const { done = [] } = await chrome.storage.local.get("done");
        const jobs = [];
        let saved = 0, skipped = 0, failed = 0, held = 0;
        for (const tab of await chrome.tabs.query({})) {
            if (!/^https?:/i.test(tab.url || "")) continue;
            const videos = await listVideos(tab.id).catch(() => []);
            const video = HELPER_SITE.test(tab.url) ? videos[0]
                : [...videos].sort((a, b) => (b.size || 0) - (a.size || 0))[0];
            if (!video) continue;
            if (done.includes(tab.url)) skipped++;
            else jobs.push({ video, page: tab.url });
        }
        const worker = async () => {
            for (let job; (job = jobs.shift()); ) {
                try {
                    const id = await startDownload(job.video, { page: job.page, auto: true });
                    const state = await completion(id);
                    if (state === "done") saved++; else if (state === "failed") failed++; else held++;
                } catch (error) {
                    console.error(error);
                    failed++;
                }
            }
        };
        await Promise.all([worker(), worker()]);
        clearInterval(awake);
        const text = `${saved} saved, ${skipped} already downloaded, ${failed} failed${held ? `, ${held} paused or stopped` : ""}`;
        notify("Queue finished", text);
        return text;
    })().finally(() => { batch = undefined; });
    return batch;
}
chrome.commands.onCommand.addListener((command) => { if (command === "download-all") downloadAll(); });

// Right-click a page or link to send it straight to yt-dlp.
chrome.runtime.onInstalled.addListener(() => chrome.contextMenus.removeAll(() =>
    chrome.contextMenus.create({ id: "ytdlp", title: "Download with yt-dlp", contexts: ["page", "link", "video"] })));
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    const url = info.linkUrl || info.pageUrl;
    if (!/^https?:/i.test(url)) return;
    const video = { url, name: info.linkUrl ? url : tab?.title || url, type: "page", helper: true, folder: sourceOf(url) };
    try { await startDownload(video, { page: url }); }
    catch (error) { notify("Download failed", error.message); }
});

// Update yt-dlp once a week.
chrome.alarms.get("update").then((alarm) => alarm || chrome.alarms.create("update", { delayInMinutes: 5, periodInMinutes: 10080 }));
chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === "update") chrome.runtime.sendNativeMessage("com.uvd.helper", { action: "update" }).catch(console.error);
});
