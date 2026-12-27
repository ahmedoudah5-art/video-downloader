// offscreen.js: fetches HLS (.m3u8) streams segment by segment, in the background.
// Encrypted and live streams are refused.

const tasks = new Map(); // job id -> task

const report = (task, type, data) =>
    chrome.runtime.sendMessage({ from: "offscreen", id: task.id, run: task.run, type, ...data });

async function gate(task) {
    while (task.paused && !task.stopped) await new Promise((resolve) => task.wake.push(resolve));
    if (task.stopped) throw new Error("Stopped");
}

// Fetch with retries. Pausing aborts the request; it is repeated after resume.
async function request(task, url, range, read) {
    for (let tries = 1; ;) {
        await gate(task);
        const signal = AbortSignal.any([task.controller.signal, AbortSignal.timeout(60000)]);
        try {
            const res = await fetch(url, { credentials: "include", headers: range ? { Range: range } : {}, signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            if (range && res.status !== 206) throw new Error("Server ignored the byte range");
            return await read(res);
        } catch (error) {
            if (task.stopped) throw error;
            if (error.name === "AbortError") continue;
            if (tries++ === 3) throw error;
            await new Promise((r) => setTimeout(r, 1000 * tries));
        }
    }
}

function wakeUp(task) {
    task.wake.splice(0).forEach((resolve) => resolve());
}

function halt(task) {
    task.stopped = true;
    task.controller.abort();
    wakeUp(task);
}

const attr = (line, name) => line.match(new RegExp(`[:,]${name}=("[^"]*"|[^,]*)`))?.[1].replace(/"/g, "");

async function loadPlaylist(task, url) {
    const { text, base } = await request(task, url, null, async (res) => ({ text: await res.text(), base: res.url }));
    if (!text.startsWith("#EXTM3U")) throw new Error("Not an HLS playlist");
    return { lines: text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean), base };
}

function parseMaster({ lines, base }) {
    const audio = {};
    const variants = [];
    lines.forEach((line, i) => {
        if (line.startsWith("#EXT-X-MEDIA:") && attr(line, "TYPE") === "AUDIO" && attr(line, "URI")) {
            const group = attr(line, "GROUP-ID");
            if (!audio[group] || attr(line, "DEFAULT") === "YES") audio[group] = new URL(attr(line, "URI"), base).href;
        }
        if (line.startsWith("#EXT-X-STREAM-INF:")) {
            const uri = lines.slice(i + 1).find((l) => !l.startsWith("#"));
            if (!uri) return;
            variants.push({
                url: new URL(uri, base).href,
                resolution: attr(line, "RESOLUTION"),
                bandwidth: Number(attr(line, "BANDWIDTH")) || 0,
                group: attr(line, "AUDIO"),
            });
        }
    });
    variants.forEach((v) => { v.audioUrl = audio[v.group]; });
    return variants.sort((a, b) => b.bandwidth - a.bandwidth);
}

function parseMedia({ lines, base }) {
    const parts = [];
    let range, previousEnd = 0, initCount = 0;
    const toRange = (spec) => {
        const [length, offset] = spec.split("@").map(Number);
        const start = offset ?? previousEnd;
        previousEnd = start + length;
        return `bytes=${start}-${previousEnd - 1}`;
    };
    for (const line of lines) {
        if (/^#EXT-X-(SESSION-)?KEY:/.test(line) && attr(line, "METHOD") !== "NONE") {
            throw new Error("This stream is encrypted, so it can't be downloaded.");
        }
        if (line.startsWith("#EXT-X-MAP:")) {
            if (++initCount > 1) throw new Error("This stream changes format partway, which isn't supported.");
            const spec = attr(line, "BYTERANGE");
            parts.push({ url: new URL(attr(line, "URI"), base).href, range: spec && toRange(spec) });
        } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
            range = toRange(line.split(":")[1]);
        } else if (!line.startsWith("#")) {
            parts.push({ url: new URL(line, base).href, range });
            range = undefined;
        }
    }
    if (!lines.includes("#EXT-X-ENDLIST")) throw new Error("Live streams aren't supported.");
    return { parts, extension: initCount ? "mp4" : "ts" };
}

async function fetchParts(task, parts, label) {
    const results = new Array(parts.length);
    let next = 0, done = 0;
    const worker = async () => {
        while (next < parts.length) {
            const i = next++;
            try {
                results[i] = await request(task, parts[i].url, parts[i].range, (res) => res.blob());
            } catch (error) {
                if (task.stopped) throw error;
                halt(task); // one lost segment ends the download
                throw new Error(`Segment ${i + 1} failed: ${error.message}`);
            }
            done++;
            report(task, "progress", {
                percent: Math.floor((done / parts.length) * 100),
                text: `${label}: ${done} / ${parts.length} segments`,
            });
        }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    return results;
}

async function saveStream(task, url, filename, label) {
    const { parts, extension } = parseMedia(await loadPlaylist(task, url));
    const type = extension === "mp4" ? "video/mp4" : "video/mp2t";
    const blob = new Blob(await fetchParts(task, parts, label), { type });
    await gate(task);
    // The background revokes this address once the browser has written the file.
    await report(task, "save", { url: URL.createObjectURL(blob), filename: `Videos/${task.folder}/${filename}.${extension}` });
    return extension;
}

async function download(task, { url, name, quality }) {
    const variants = parseMaster(await loadPlaylist(task, url));
    const max = Number(quality) || Infinity;
    const height = (v) => Number(v.resolution?.split("x")[1]) || 0;
    const variant = variants.find((v) => height(v) <= max) || variants[variants.length - 1] || { url };
    const ext = await saveStream(task, variant.url, name, "Video");
    let note = "Complete";
    if (variant.audioUrl) {
        const audioExt = await saveStream(task, variant.audioUrl, `${name} audio`, "Audio");
        note += `\nSeparate audio. Join with:\nffmpeg -i "${name}.${ext}" -i "${name} audio.${audioExt}" -c copy "${name} joined.mp4"`;
    }
    return note;
}

function start(message) {
    const old = tasks.get(message.id);
    if (old) halt(old);
    const task = { id: message.id, run: message.run, folder: message.folder, wake: [], controller: new AbortController() };
    tasks.set(task.id, task);
    download(task, message)
        .then((text) => report(task, "done", { text }))
        .catch((error) => { if (tasks.get(task.id) === task && error.message !== "Stopped") report(task, "error", { text: error.message }); })
        .finally(() => { if (tasks.get(task.id) === task) tasks.delete(task.id); });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.target !== "offscreen") return;
    const task = tasks.get(message.id);
    if (message.cmd === "start") start(message);
    else if (message.cmd === "revoke") URL.revokeObjectURL(message.url);
    else if (task && message.cmd === "pause") {
        task.paused = true;
        task.controller.abort();
        task.controller = new AbortController();
    } else if (task && message.cmd === "resume") {
        task.paused = false;
        wakeUp(task);
    } else if (task && message.cmd === "stop") {
        halt(task);
        tasks.delete(task.id);
    }
    sendResponse(Boolean(task) || message.cmd === "start");
});
