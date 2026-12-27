// ig-hook.js: runs inside Instagram and notes the story data the page loads for its own player.
// It sends no requests of its own.
(() => {
    const reels = new Map(); // username or "highlight:ID" -> Map of items

    // A "reel" is any object holding a list of items and, for stories, its owner.
    function walk(node) {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node.items)) {
            const highlight = String(node.id || "").startsWith("highlight:");
            const key = highlight ? String(node.id) : node.user?.username?.toLowerCase();
            const media = node.items.filter((i) => i && (i.video_versions || i.image_versions2));
            if (key && media.length) {
                if (!reels.has(key)) reels.set(key, new Map());
                for (const item of media) reels.get(key).set(String(item.pk || item.id), item);
            }
        }
        for (const value of Object.values(node)) walk(value);
    }

    function read(text) {
        if (typeof text !== "string" || !text.includes("_versions")) return;
        const clean = text.replace(/^for \(;;\);/, "");
        try {
            walk(JSON.parse(clean));
        } catch {
            for (const line of clean.split("\n")) {
                try { walk(JSON.parse(line)); } catch { /* not JSON */ }
            }
        }
    }

    const wanted = (url) => /graphql|\/api\//.test(String(url));

    const realFetch = window.fetch;
    window.fetch = async function (...args) {
        const res = await realFetch.apply(this, args);
        if (wanted(res.url)) res.clone().text().then(read).catch(() => {});
        return res;
    };

    const realOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        if (wanted(url)) {
            this.addEventListener("load", () => {
                try {
                    if (this.responseType === "json") walk(this.response);
                    else read(this.responseText);
                } catch { /* binary reply */ }
            });
        }
        return realOpen.call(this, method, url, ...rest);
    };

    function list(user, id) {
        // The first page load carries its data inside the HTML.
        for (const script of document.querySelectorAll('script[type="application/json"]')) read(script.textContent);
        const reel = reels.get(user === "highlights" ? `highlight:${id}` : user.toLowerCase());
        let items = [...(reel?.values() || [])];
        if (user !== "highlights" && id) {
            items = items.filter((i) => String(i.pk) === id || String(i.id).startsWith(`${id}_`));
        }
        return items.map((item) => {
            const video = item.video_versions?.[0]?.url;
            if (!video && item.media_type === 2) return null; // a video whose file wasn't loaded
            const day = item.taken_at ? new Date(item.taken_at * 1000).toISOString().slice(0, 10) : "story";
            return {
                url: video || item.image_versions2?.candidates?.[0]?.url,
                type: video ? "mp4" : "jpg",
                name: `${user}_${day}_${item.pk || item.id}`,
            };
        }).filter((item) => item?.url);
    }

    window.addEventListener("message", (event) => {
        if (event.source !== window || event.data?.type !== "uvd-list") return;
        const { n, user, id } = event.data;
        window.postMessage({ type: "uvd-items", n, items: list(user, id) }, location.origin);
    });
})();
