// jobs.js: every download is a "job" shown in the popup, with pause, resume, stop and start.
// helper = yt-dlp (pause ends the process, resume continues its .part files)
// hls    = segments fetched by offscreen.js
// direct = the browser's own download

const HOST = "com.uvd.helper";
const OFFSCREEN = "offscreen.html";

let jobs = {};
const ports = new Map();   // job id -> native port
const waiters = new Map(); // job id -> callbacks for "no longer running"

const save = () => chrome.storage.session.set({ jobs });
const ready = chrome.storage.session.get("jobs").then(async (data) => {
    jobs = data.jobs || {};
    // A restarted service worker has lost its yt-dlp connections.
    for (const job of Object.values(jobs)) {
        if (job.kind === "helper" && job.state === "running") {
            Object.assign(job, { state: "paused", text: "Interrupted. Press Resume." });
        }
    }
    await save();
});

export const notify = (title, message) => chrome.notifications.create({ type: "basic", iconUrl: "icon.png", title, message });

export function safeName(name) {
    const clean = String(name)
        .replace(/[\\/:*?"<>|~\u0000-\u001f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120)
        .replace(/^\.+|[. ]+$/g, "");
    return clean || "video";
}

// History is written when a download finishes or fails.
let history = Promise.resolve();
function record(job, ok) {
    history = history.then(async () => {
        const { done = [], log = [] } = await chrome.storage.local.get(["done", "log"]);
        const entry = { page: job.page, video: job.video, ok, time: Date.now() };
        await chrome.storage.local.set({
            done: ok && job.page ? [...new Set([...done, job.page])] : done,
            log: [entry, ...log.filter((l) => l.video.url !== job.video.url)].slice(0, 30),
        });
    }).catch(console.error);
}

function setState(job, state, text = "") {
    const changed = job.state !== state;
    job.state = state;
    job.text = text;
    save();
    if (state === "running") return;
    for (const resolve of waiters.get(job.id) || []) resolve(state);
    waiters.delete(job.id);
    if (changed && (state === "done" || state === "failed")) record(job, state === "done");
}

export const completion = (id) => new Promise((resolve) => {
    if (jobs[id]?.state !== "running") return resolve(jobs[id]?.state);
    waiters.set(id, [...(waiters.get(id) || []), resolve]);
});

export async function createJob(video, { page = "", auto = false } = {}) {
    await ready;
    const kind = video.type === "page" ? "helper" : video.type === "m3u8" ? "hls" : "direct";
    const same = Object.values(jobs).find((j) => j.video.url === video.url && ["running", "paused"].includes(j.state));
    if (same) return same.id;

    // Settings are captured now, so a resumed download uses the same ones.
    const s = await chrome.storage.local.get(["quality", "subs", "playlist", "from", "to", "login"]);
    const options = { quality: video.quality || s.quality || "1080", subs: s.subs, playlist: s.playlist };
    if (!auto && kind === "helper") {
        Object.assign(options, { from: s.from, to: s.to });
        await chrome.storage.local.remove(["from", "to"]); // trim applies once
    }
    if (video.custom) options.name = safeName(video.name);

    const job = { id: crypto.randomUUID(), kind, video, page, options, name: video.name, created: Date.now(), run: 0, login: s.login !== false };
    jobs[job.id] = job;
    await run(job);
    return job.id;
}

// Starts (or restarts) a job from its beginning; yt-dlp picks up partial files itself.
async function run(job) {
    const attempt = ++job.run;
    Object.assign(job, { percent: null, downloadId: undefined, file: undefined });
    setState(job, "running", "Starting…");
    try {
        if (job.kind === "helper") await runHelper(job, attempt);
        else if (job.kind === "hls") await runHls(job);
        else await runDirect(job, attempt);
    } catch (error) {
        if (job.run === attempt) setState(job, "failed", error.message);
    }
}

// The browser's own login: only the cookies it would send to the site being downloaded from.
async function siteCookies(url) {
    const short = new URL(url).hostname === "youtu.be";
    return chrome.cookies.getAll({ url: short ? "https://www.youtube.com/" : url });
}

function dropPort(job) {
    const port = ports.get(job.id);
    ports.delete(job.id);
    port?.disconnect(); // the helper stops yt-dlp when the connection closes
}

async function runHelper(job, attempt) {
    const cookies = job.login ? await siteCookies(job.video.url) : undefined;
    if (job.run !== attempt || job.state !== "running") return;
    const port = chrome.runtime.connectNative(HOST);
    ports.set(job.id, port);
    port.onMessage.addListener((message) => {
        if (ports.get(job.id) !== port) return;
        if (message.type === "progress") {
            job.percent = message.percent;
            job.text = message.percent >= 100 ? "Processing…"
                : `${message.percent}%  ·  ${message.speed}  ·  ${message.eta} left`;
            save();
        } else if (message.type === "done") {
            job.file = message.file;
            job.percent = 100;
            dropPort(job);
            setState(job, "done", "Complete");
            notify("Download finished", job.name);
        } else if (message.type === "error") {
            dropPort(job);
            setState(job, "failed", message.text);
            notify("Download failed", job.name);
        }
    });
    port.onDisconnect.addListener(() => {
        const reason = chrome.runtime.lastError?.message || "";
        if (ports.get(job.id) !== port) return;
        ports.delete(job.id);
        setState(job, "failed", `Helper stopped. Run install.py again, then restart the browser. ${reason}`);
    });
    port.postMessage({ url: job.video.url, cookies, ...job.options });
}

let creating;
const ensureOffscreen = () => (creating ??= (async () => {
    const open = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (!open.length) {
        await chrome.offscreen.createDocument({
            url: OFFSCREEN, reasons: ["BLOBS"], justification: "Join stream segments into one file",
        });
    }
})().finally(() => { creating = undefined; }));

async function offscreen(message) {
    await ensureOffscreen();
    return chrome.runtime.sendMessage({ target: "offscreen", ...message });
}

function runHls(job) {
    return offscreen({
        cmd: "start", id: job.id, run: job.run, url: job.video.url,
        name: safeName(job.video.name), folder: job.video.folder || "Other", quality: job.options.quality,
    });
}

async function runDirect(job, attempt) {
    const { url, type, folder } = job.video;
    if (!/^https?:/i.test(url)) throw new Error("Unsupported address");
    const downloadId = await chrome.downloads.download({
        url,
        filename: `Videos/${folder || "Other"}/${safeName(job.video.name)}.${type}`,
        saveAs: false,
        conflictAction: "uniquify",
    });
    // Stop or Pause may have been pressed while the browser was starting it.
    if (job.run !== attempt || job.state === "stopped") return chrome.downloads.cancel(downloadId);
    job.downloadId = downloadId;
    if (job.state === "paused") await chrome.downloads.pause(downloadId);
    await save();
    await sync(downloadId);
}

// Follow the browser's view of a download (it can also be paused from the browser's own list).
async function sync(downloadId) {
    await ready;
    const job = Object.values(jobs).find((j) => j.downloadId === downloadId);
    const [item] = await chrome.downloads.search({ id: downloadId });
    if (!item) return;
    if (item.state === "complete" && item.url.startsWith("blob:")) offscreen({ cmd: "revoke", url: item.url });
    if (!job || job.state === "stopped") return;
    if (item.state === "interrupted") {
        setState(job, "failed", item.error || "Interrupted");
    } else if (job.kind === "direct") {
        if (item.state === "complete") {
            job.percent = 100;
            setState(job, "done", "Complete");
        } else {
            setState(job, item.paused ? "paused" : "running", item.paused ? "Paused" : "Downloading…");
        }
    }
}

chrome.downloads.onChanged.addListener(async ({ id, state, paused }) => {
    if (state || paused) await sync(id);
    if (state?.current !== "complete") return;
    const [item] = await chrome.downloads.search({ id });
    if (item?.byExtensionId === chrome.runtime.id && /\.(mp4|webm|ts|jpg)$/i.test(item.filename)) {
        notify("Download finished", item.filename.split(/[\\/]/).pop());
    }
});

const actions = {
    async pause(job) {
        if (job.state !== "running") return;
        setState(job, "paused", "Paused");
        if (job.kind === "helper") dropPort(job);
        else if (job.kind === "hls") await offscreen({ cmd: "pause", id: job.id });
        else if (job.downloadId) await chrome.downloads.pause(job.downloadId);
    },
    async resume(job) {
        if (job.state !== "paused") return;
        if (job.kind === "hls") {
            setState(job, "running", "Resuming…");
            if (!(await offscreen({ cmd: "resume", id: job.id }))) await run(job);
        } else if (job.kind === "direct" && job.downloadId) {
            setState(job, "running", "Downloading…");
            await chrome.downloads.resume(job.downloadId).catch((e) => setState(job, "failed", e.message));
        } else {
            await run(job);
        }
    },
    async stop(job) {
        if (!["running", "paused"].includes(job.state)) return;
        setState(job, "stopped", "Stopped");
        if (job.kind === "helper") dropPort(job);
        else if (job.kind === "hls") await offscreen({ cmd: "stop", id: job.id });
        else if (job.downloadId) await chrome.downloads.cancel(job.downloadId);
    },
    async start(job) {
        if (["stopped", "failed"].includes(job.state)) await run(job);
    },
    async login(job) {
        job.login = true;
        await actions.start(job);
    },
    async show(job) {
        if (job.kind === "helper") await chrome.runtime.sendNativeMessage(HOST, { action: "show", file: job.file });
        else if (job.downloadId) chrome.downloads.show(job.downloadId);
    },
    async remove(job) {
        if (["running", "paused"].includes(job.state)) return;
        delete jobs[job.id];
        await save();
    },
};

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Controls are accepted from the popup only, never from web pages' content scripts.
    if (request.action === "job" && sender.url?.startsWith(chrome.runtime.getURL("popup.html"))) {
        ready.then(async () => {
            const job = jobs[request.id];
            if (job) await actions[request.cmd]?.(job);
            sendResponse(true);
        }).catch((e) => { console.error(e); sendResponse(false); });
        return true;
    }
    if (request.from === "offscreen" && sender.url === chrome.runtime.getURL(OFFSCREEN)) {
        ready.then(async () => {
            const job = jobs[request.id];
            if (!job || job.run !== request.run || job.state === "stopped") return sendResponse(null);
            if (request.type === "progress" && job.state === "running") {
                job.percent = request.percent;
                job.text = request.text;
                save();
            } else if (request.type === "save") {
                const downloadId = await chrome.downloads.download({ url: request.url, filename: request.filename, saveAs: false });
                job.downloadId ??= downloadId;
                await save();
            } else if (request.type === "done") {
                job.percent = 100;
                setState(job, "done", request.text);
            } else if (request.type === "error") {
                setState(job, "failed", request.text);
                notify("Download failed", job.name);
            }
            sendResponse(true);
        }).catch((e) => { console.error(e); sendResponse(null); });
        return true;
    }
    return false;
});
