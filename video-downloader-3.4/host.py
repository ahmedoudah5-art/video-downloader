#!/usr/bin/env python3
"""Native messaging host: runs yt-dlp for the extension and reports progress."""
import importlib.util, json, os, re, shutil, struct, subprocess, sys, tempfile, threading
from pathlib import Path
from urllib.parse import urlsplit

DOWNLOADS = Path.home() / "Downloads" / "Videos"
HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # no console windows on Windows


def add_winget_folders():
    """The browser may hold an old PATH, so also look where winget puts programs."""
    local = os.environ.get("LOCALAPPDATA")
    if not local:
        return
    winget = Path(local) / "Microsoft" / "WinGet"
    folders = [winget / "Links"]
    for name in ("yt-dlp.exe", "ffmpeg.exe", "deno.exe"):
        folders += [found.parent for found in winget.glob(f"Packages/**/{name}")]
    os.environ["PATH"] = os.pathsep.join([os.environ.get("PATH", ""), *map(str, folders)])


def ytdlp():
    exe = shutil.which("yt-dlp")
    if exe:
        return [exe]
    if importlib.util.find_spec("yt_dlp"):
        return [sys.executable, "-m", "yt_dlp"]
    return None


def read():
    header = sys.stdin.buffer.read(4)
    if len(header) < 4:
        return None
    return json.loads(sys.stdin.buffer.read(struct.unpack("=I", header)[0]))


def send(**message):
    data = json.dumps(message).encode()
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()


def cookie_file(cookies):
    handle, path = tempfile.mkstemp(suffix=".txt")
    with os.fdopen(handle, "w", encoding="utf-8") as f:
        f.write("# Netscape HTTP Cookie File\n")
        for c in cookies:
            f.write("\t".join([c["domain"], "FALSE" if c.get("hostOnly") else "TRUE", c["path"],
                               "TRUE" if c.get("secure") else "FALSE",
                               str(int(c.get("expirationDate", 0))), c["name"], c["value"]]) + "\n")
    return path


def download(url, cookies, state, quality="1080", subs=False, playlist=False, start="", end="", name=""):
    jar = cookie_file(cookies) if cookies else None
    parts = urlsplit(url)
    host = parts.hostname or ""
    source = next((name for name, domains in (("Instagram", ("instagram.com",)), ("TikTok", ("tiktok.com",)),
                  ("YouTube", ("youtube.com", "youtu.be")))
                  if any(host == d or host.endswith("." + d) for d in domains)), "Other")
    folder = DOWNLOADS / source
    path = [p for p in parts.path.split("/") if p]
    every_story = source == "Instagram" and len(path) == 2 and path[0] == "stories"
    command = [
        *ytdlp(), "--yes-playlist" if every_story or playlist else "--no-playlist", "--newline", "--progress", "--encoding", "utf-8",
        "--progress-template", "download:P|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
        "--print", "after_move:F|%(filepath)s",
        *(["-x", "--audio-format", "mp3"] if quality == "audio" else
          ["-S", ("res:" + quality + "," if quality in ("720", "1080", "1440", "2160") else "res,") + "vcodec:h264,acodec:aac",
           "--merge-output-format", "mp4"]),
        *(["--write-subs", "--sub-langs", "en.*,ar.*"] if subs and quality != "audio" else []),
        "-P", str(folder), "-o",
        "%(channel,uploader,uploader_id|video).40B_%(upload_date>%Y-%m-%d,epoch>%Y-%m-%d)s_%(playlist_index&{:02d}_|)s%(id)s.%(ext)s",
        *(["--download-sections", f"*{start or 0}-{end or 'inf'}", "--force-keyframes-at-cuts"]
          if (start or end) and re.fullmatch(r"[0-9:.]*", start + end) else []),
        *(["--cookies", jar] if jar else []), "--", url,
    ]
    name = re.sub(r'[\\/:*?"<>|%\x00-\x1f]+', " ", name).strip(" .")[:100]
    if name:  # your own name, numbered when there are several files
        index = "_%(playlist_index)02d" if every_story or playlist else ""
        command[command.index("-o") + 1] = f"{name}{index}.%(ext)s"
    try:
        process = state["process"] = subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace",
            creationflags=HIDDEN)
        last_error = "Download failed."
        for line in process.stdout:
            line = line.strip()
            if line.startswith("P|"):
                _, percent, speed, eta = line.split("|", 3)
                try:
                    number = float(percent.strip().rstrip("%"))
                except ValueError:
                    continue
                send(type="progress", percent=number, stream="Downloading", speed=speed.strip(), eta=eta.strip())
            elif line.startswith("F|"):
                state["file"] = line[2:]
            elif line.startswith("ERROR:"):
                last_error = line
        if process.wait() == 0:
            send(type="done", file=state.get("file") or str(folder))
        else:
            send(type="error", text=last_error)
    except Exception as error:
        send(type="error", text=str(error))
    finally:
        if jar:
            os.remove(jar)


def stop(process):
    if process and process.poll() is None:
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, creationflags=HIDDEN)
        else:
            process.kill()


def show(file):
    """Open the folder holding a finished download; paths outside DOWNLOADS are ignored."""
    target = Path(file).resolve() if file else DOWNLOADS
    if DOWNLOADS.resolve() not in target.parents:
        target = DOWNLOADS
    if os.name == "nt" and target.is_file():
        subprocess.Popen(["explorer", "/select,", str(target)])
    else:
        folder = target if target.is_dir() else target.parent
        subprocess.Popen(["explorer" if os.name == "nt" else "open" if sys.platform == "darwin" else "xdg-open", str(folder)])


def main():
    add_winget_folders()
    message = read()
    if not message:
        return
    if message.get("action") == "update":
        tool = ytdlp()
        if not tool:
            return send(type="error", text="yt-dlp not found")
        command = [sys.executable, "-m", "pip", "install", "-U", "yt-dlp[default]"] if "-m" in tool else [*tool, "-U"]
        result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True, errors="replace",
                                creationflags=HIDDEN)
        lines = (result.stdout + result.stderr).strip().splitlines()
        return send(type="done", text=lines[-1] if lines else "Finished")
    if message.get("action") == "show":
        return show(str(message.get("file") or ""))
    url = str(message.get("url", ""))
    if not url.lower().startswith(("http://", "https://")):
        return send(type="error", text="Address not allowed")
    if not ytdlp():
        return send(type="error", text='yt-dlp not found. Run: python -m pip install -U "yt-dlp[default]"')
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    state = {}
    worker = threading.Thread(target=download, args=(url, message.get("cookies"), state,
                                                      str(message.get("quality", "1080")), bool(message.get("subs")),
                                                      bool(message.get("playlist")),
                                                      str(message.get("from", "")).strip(), str(message.get("to", "")).strip(), str(message.get("name", ""))))
    worker.start()
    # Closing the connection (Pause or Stop in the extension) ends the download.
    while read() is not None:
        pass
    stop(state.get("process"))
    worker.join()


if __name__ == "__main__":
    main()
