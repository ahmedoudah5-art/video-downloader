// content.js (v1.3)
// Reports <video> sources to the background script and shows a small download button.

(() => {
    const reported = new Set();
    let host, panel;

    function scan() {
        const found = [];
        for (const video of document.querySelectorAll("video")) {
            const sources = [video.currentSrc, video.src, ...[...video.querySelectorAll("source")].map((s) => s.src)];
            for (const url of sources) {
                // blob: sources can't be downloaded directly; network detection covers those.
                if (!/^https?:/i.test(url) || reported.has(url)) continue;
                reported.add(url);
                found.push({ url, name: document.title });
            }
        }
        if (found.length) send({ action: "video_data", data: found });
        refreshButton();
    }

    // sendMessage throws if the extension was reloaded while this page stayed open.
    function send(message, callback) {
        try {
            chrome.runtime.sendMessage(message, callback);
        } catch {
            observer.disconnect();
            clearInterval(timer);
            host?.remove();
        }
    }

    function refreshButton() {
        send({ action: "get_video_list" }, (videos) => {
            if (chrome.runtime.lastError || !videos?.length) {
                host?.remove();
                return;
            }
            if (window !== top) return; // the button belongs to the main page only
            if (!host) build();
            if (!host.isConnected) document.documentElement.appendChild(host);
            host.shadowRoot.querySelector("#toggle").textContent = `⬇ ${videos.length}`;
            if (!panel.hidden) render(videos);
        });
    }

    function build() {
        // Shadow DOM keeps the page's CSS and ours apart.
        host = document.createElement("div");
        const root = host.attachShadow({ mode: "open" });
        root.innerHTML = `
            <style>
                :host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
                        font: 13px 'Segoe UI', Arial, sans-serif; color: #fff; }
                button { cursor: pointer; border: 0; border-radius: 6px; background: #007bff; color: #fff; padding: 8px 12px; font: inherit; }
                #panel { background: #111; border-radius: 8px; padding: 8px; margin-bottom: 8px; width: 280px;
                         max-height: 300px; overflow-y: auto; box-shadow: 0 4px 12px rgba(0,0,0,.5); }
                #panel[hidden] { display: none; }
                .row { display: flex; gap: 8px; align-items: center; padding: 6px 0; border-bottom: 1px solid #333; }
                .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
                #toggle { float: right; }
            </style>
            <div id="panel" hidden></div>
            <button id="toggle" title="Download videos"></button>`;
        panel = root.querySelector("#panel");
        root.querySelector("#toggle").addEventListener("click", () => {
            panel.hidden = !panel.hidden;
            refreshButton();
        });
    }

    function render(videos) {
        panel.replaceChildren(...videos.map((video) => {
            const row = document.createElement("div");
            row.className = "row";
            const label = document.createElement("span");
            label.className = "label";
            const size = video.size ? ` · ${(video.size / 1048576).toFixed(1)} MB` : "";
            label.textContent = `${video.resolution}${size} · ${video.name}`;
            label.title = video.url;
            const button = document.createElement("button");
            button.textContent = "Get";
            button.addEventListener("click", (event) => {
                // Ignore clicks faked by the page's own scripts.
                if (!event.isTrusted) return;
                send({ action: "download_video", video }, (response) => {
                    if (response?.status !== "success") alert(`Download failed: ${response?.message || "unknown error"}`);
                });
            });
            row.append(label, button);
            return row;
        }));
    }

    // Largest visible photo or video, used for stories. blob: videos have no direct file.
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.action !== "on_screen") return;
        const area = (el) => {
            const box = el.getBoundingClientRect();
            const width = Math.min(box.right, innerWidth) - Math.max(box.left, 0);
            const height = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
            return width > 0 && height > 0 ? width * height : 0;
        };
        const largest = [...document.querySelectorAll("video, img")].sort((a, b) => area(b) - area(a))[0];
        const url = largest?.currentSrc || largest?.src || "";
        const usable = largest && area(largest) > 40000 && /^https:/.test(url);
        const user = location.pathname.split("/")[2] || "story";
        sendResponse(usable ? { url, type: largest.tagName === "VIDEO" ? "mp4" : "jpg", name: `${user}_${new Date().toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "")}` } : null);
    });

    // Players often add or change <video> after the page has loaded.
    let pending;
    const observer = new MutationObserver(() => {
        pending ??= setTimeout(() => { pending = undefined; scan(); }, 1000);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    const timer = setInterval(scan, 3000);
    scan();
})();

// Preview picture for the popup: the player's poster, the page's share image, or a frame.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action !== "thumb") return;
    const video = [...document.querySelectorAll("video")].sort((a, b) => b.clientWidth - a.clientWidth)[0];
    let image = video?.poster || document.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.content || "";
    if (!image && video?.videoWidth) {
        try {
            const canvas = document.createElement("canvas");
            canvas.width = 320;
            canvas.height = Math.round(320 * video.videoHeight / video.videoWidth);
            canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
            image = canvas.toDataURL("image/jpeg", 0.7);
        } catch { /* protected video: no frame */ }
    }
    sendResponse(image ? new URL(image, location.href).href : "");
});

// Instagram stories: ask ig-hook.js for what the page has loaded.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action !== "stories" || location.hostname !== "www.instagram.com") return;
    const n = crypto.randomUUID();
    const finish = (reply) => {
        clearTimeout(timer);
        window.removeEventListener("message", receive);
        sendResponse(reply);
    };
    const receive = (event) => {
        if (event.source !== window || event.data?.type !== "uvd-items" || event.data.n !== n) return;
        const items = event.data.items.filter((i) => /^https:/.test(i.url) && ["mp4", "jpg"].includes(i.type));
        finish(items.length ? { items } : { error: "No story data yet. Open the story, press F5, let it play, then try again." });
    };
    const timer = setTimeout(() => finish({ error: "Press F5 on the story page, then try again." }), 3000);
    window.addEventListener("message", receive);
    window.postMessage({ type: "uvd-list", n, user: message.user, id: message.id }, location.origin);
    return true;
});
