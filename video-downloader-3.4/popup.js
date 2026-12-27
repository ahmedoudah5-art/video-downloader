// popup.js

const listElement = document.getElementById("video-list");

function showMessage(text) {
    const item = document.createElement("li");
    item.className = "empty-state";
    item.textContent = text;
    listElement.replaceChildren(item);
}

let pageThumb = Promise.resolve("");

function thumbnail(video) {
    const box = document.createElement("div");
    box.className = "thumb";
    box.textContent = "No preview";
    const show = (element) => box.replaceChildren(element);
    const picture = (src) => {
        if (!src) return;
        const img = new Image();
        img.onload = () => show(img);
        img.src = src;
    };
    const fallback = () => pageThumb.then(picture);
    const youtube = video.url.match(/(?:v=|youtu\.be\/|shorts\/|live\/)([\w-]{11})/)?.[1];
    if (video.type === "jpg") picture(video.url);
    else if (youtube && /youtu/.test(video.url)) picture(`https://i.ytimg.com/vi/${youtube}/mqdefault.jpg`);
    else if (video.type === "mp4" || video.type === "webm") {
        // A frame from one second in, taken from the file itself.
        const clip = document.createElement("video");
        clip.muted = true;
        clip.preload = "metadata";
        clip.onloadeddata = () => show(clip);
        clip.onerror = fallback;
        clip.src = `${video.url}#t=1`;
    } else fallback();
    return box;
}

function renderVideo(video) {
    const item = document.createElement("li");
    item.className = "video-item";

    const name = document.createElement("input");
    name.className = "video-name";
    name.value = video.name;
    name.title = "Edit the file name";
    name.oninput = () => {
        video.name = name.value.trim() || "video";
        video.custom = Boolean(name.value.trim()); // tells yt-dlp to use this name
    };

    const meta = document.createElement("div");
    meta.className = "video-meta";
    const size = video.size ? `${(video.size / 1048576).toFixed(1)} MB` : "size unknown";
    for (const text of [video.resolution, size]) {
        const span = document.createElement("span");
        span.textContent = text;
        meta.append(span);
    }

    const button = document.createElement("a");
    button.className = "download-btn";
    button.href = "#";
    button.textContent = "Download Video";
    button.addEventListener("click", async (event) => {
        event.preventDefault();
        button.textContent = "Starting…";
        const response = await chrome.runtime.sendMessage({ action: "download_video", video, pageUrl });
        button.textContent = "Download Video";
        refreshJobs();
        if (response?.status !== "success") button.textContent = `Failed: ${response?.message || "unknown error"}`;
    });

    item.append(thumbnail(video), name, meta);
    // Direct files have one fixed resolution; streams and yt-dlp entries can choose.
    if (video.type === "page" || video.type === "m3u8") {
        const pick = document.createElement("select");
        const options = [["best", "Best"], ["2160", "4K (2160p)"], ["1440", "1440p"], ["1080", "1080p"], ["720", "720p"]];
        if (video.type === "page") options.push(["audio", "Audio only"]);
        pick.append(...options.map(([value, label]) => new Option(label, value)));
        video.quality = pick.value = "1080";
        chrome.storage.local.get("quality").then(({ quality }) => {
            if (options.some(([value]) => value === quality)) video.quality = pick.value = quality;
        });
        pick.onchange = () => { video.quality = pick.value; };
        item.append(pick);
    }
    item.append(button);
    return item;
}

let pageUrl;

async function loadVideoList() {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        pageUrl = tab?.url;
        pageThumb = chrome.tabs.sendMessage(tab.id, { action: "thumb" }, { frameId: 0 }).catch(() => "");
        const videos = await chrome.runtime.sendMessage({ action: "get_video_list", tabId: tab?.id, fallback: true });
        if (videos?.length) {
            const used = {};
            for (const video of videos) {
                const n = (used[video.name] = (used[video.name] || 0) + 1);
                if (n > 1) video.name = `${video.name} (${n})`;
            }
            listElement.replaceChildren(...videos.map(renderVideo));
        }
        else showMessage("No videos found. Press play, or on YouTube, Instagram and TikTok open the video's own page.");
    } catch (error) {
        console.error("[POPUP]", error);
        showMessage("Couldn't load the list. Reload the page and try again.");
    }
}

loadVideoList();

const $ = (id) => document.getElementById(id);
const say = (text) => { $("note").textContent = text; };

$("all").onclick = async () => {
    say("Checking tabs…");
    say(await chrome.runtime.sendMessage({ action: "download_all" }));
};

// The download list. Rows are updated in place so their buttons stay clickable.
const rows = new Map();
const BUTTONS = [
    ["pause", "Pause", (j) => j.state === "running"],
    ["resume", "Resume", (j) => j.state === "paused"],
    ["stop", "Stop", (j) => j.state === "running" || j.state === "paused"],
    ["start", "Start", (j) => j.state === "stopped" || j.state === "failed"],
    ["login", "Use my login", (j) => j.state === "failed" && j.kind === "helper" && !j.login],
    ["show", "Show in folder", (j) => j.state === "done"],
    ["remove", "Remove", (j) => !["running", "paused"].includes(j.state)],
];

function makeRow(id) {
    const root = document.createElement("div");
    root.className = "job";
    const name = document.createElement("div");
    name.className = "job-name";
    const bar = document.createElement("progress");
    bar.max = 100;
    const text = document.createElement("div");
    text.className = "job-text";
    const actions = document.createElement("div");
    actions.className = "row";
    const buttons = BUTTONS.map(([cmd, label, visible]) => {
        const button = document.createElement("button");
        button.textContent = label;
        button.dataset.cmd = cmd;
        button.onclick = async () => {
            await chrome.runtime.sendMessage({ action: "job", cmd, id });
            refreshJobs();
        };
        actions.append(button);
        return [button, visible];
    });
    root.append(name, bar, text, actions);
    return { root, name, bar, text, buttons };
}

async function updateRow(row, job) {
    let { percent, text } = job;
    // The browser reports no progress events, so ask it for the byte counts.
    if (job.kind === "direct" && job.downloadId && ["running", "paused"].includes(job.state)) {
        const [item] = await chrome.downloads.search({ id: job.downloadId });
        if (item) {
            const mb = (bytes) => (bytes / 1048576).toFixed(1);
            percent = item.totalBytes > 0 ? Math.floor((item.bytesReceived / item.totalBytes) * 100) : null;
            const size = item.totalBytes > 0 ? `${mb(item.bytesReceived)} / ${mb(item.totalBytes)} MB` : `${mb(item.bytesReceived)} MB`;
            text = job.state === "paused" ? `Paused  ·  ${size}` : `${percent === null ? "" : `${percent}%  ·  `}${size}`;
        }
    } else if (job.state === "paused" && percent != null) {
        text = `Paused at ${Math.floor(percent)}%`;
    }
    row.name.textContent = job.name;
    row.text.textContent = text;
    if (percent != null) row.bar.value = percent;
    else if (job.state === "running") row.bar.removeAttribute("value"); // size unknown
    else row.bar.value = 0;
    for (const [button, visible] of row.buttons) button.hidden = !visible(job);
}

let refreshing = false;
async function refreshJobs() {
    if (refreshing) return;
    refreshing = true;
    try {
        const { jobs = {} } = await chrome.storage.session.get("jobs");
        for (const [id, row] of rows) {
            if (!jobs[id]) { row.root.remove(); rows.delete(id); }
        }
        for (const job of Object.values(jobs).sort((a, b) => a.created - b.created)) {
            if (!rows.has(job.id)) {
                rows.set(job.id, makeRow(job.id));
                $("jobs").prepend(rows.get(job.id).root); // newest on top
            }
            await updateRow(rows.get(job.id), job);
        }
    } finally {
        refreshing = false;
    }
}
setInterval(refreshJobs, 500);
refreshJobs();

$("export").onclick = async () => {
    const { done = [] } = await chrome.storage.local.get("done");
    Object.assign(document.createElement("a"), {
        href: "data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(done)),
        download: "video-history.json",
    }).click();
};
$("import").onclick = () => $("file").click();
$("file").onchange = async () => {
    try {
        const list = JSON.parse(await $("file").files[0].text());
        const { done = [] } = await chrome.storage.local.get("done");
        const merged = [...new Set([...done, ...list.filter((x) => typeof x === "string")])];
        await chrome.storage.local.set({ done: merged });
        say(`History: ${merged.length} pages.`);
    } catch {
        say("That file is not a history export.");
    }
};
$("forget").onclick = async () => {
    await chrome.storage.local.remove("done");
    say("History cleared.");
};

for (const id of ["quality", "minMB", "subs", "playlist", "from", "to", "login"]) {
    const el = $(id), key = el.type === "checkbox" ? "checked" : "value";
    chrome.storage.local.get(id).then((s) => { if (id in s) el[key] = s[id]; });
    el.onchange = async () => { await chrome.storage.local.set({ [id]: el[key] }); if (id === "minMB") loadVideoList(); };
}
$("update").onclick = async () => {
    say("Updating yt-dlp… keep this open.");
    try {
        const reply = await chrome.runtime.sendNativeMessage("com.uvd.helper", { action: "update" });
        say(reply.text || reply.file || "Updated.");
    } catch (error) {
        say(`Update failed: ${error.message}`);
    }
};

async function showLog() {
    const { log = [] } = await chrome.storage.local.get("log");
    $("log").replaceChildren(...log.slice(0, 10).map((entry) => {
        const row = document.createElement("div");
        row.className = "row";
        const text = document.createElement("span");
        text.textContent = `${entry.ok ? "Saved" : "Failed"}: ${entry.video.name}`;
        text.title = `${entry.page}\n${new Date(entry.time).toLocaleString()}`;
        row.append(text);
        if (!entry.ok) {
            const retry = document.createElement("button");
            retry.textContent = "Retry";
            retry.onclick = async () => {
                await chrome.runtime.sendMessage({ action: "download_video", video: entry.video, pageUrl: entry.page });
                refreshJobs();
            };
            row.append(retry);
        }
        return row;
    }));
}
chrome.storage.local.onChanged.addListener((c) => { if (c.log) showLog(); });
showLog();
$("reload").onclick = () => chrome.runtime.reload();
