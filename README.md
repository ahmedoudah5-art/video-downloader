<p align="center">
  <img src="icon.png" alt="Universal Video Downloader icon" width="128">
</p>

<h1 align="center">Universal Video Downloader</h1>

<p align="center">
  A Chrome extension that finds the videos on a page and saves them,
  with a local <a href="https://github.com/yt-dlp/yt-dlp">yt-dlp</a> helper for YouTube, Instagram, TikTok and more.
</p>

---

## Features

**Finding videos**
- Detects direct video files and HLS (`.m3u8`) and DASH (`.mpd`) streams
- Download button on the video, a corner panel, the toolbar popup and a right-click menu
- Paste any video link into the popup
- Instagram stories: the one on screen, or all of a user's loaded stories
- Sites you choose can be ignored

**Downloading**
- Quality from 720p to 4K, or audio only (MP3)
- Subtitles embedded in the video and switched on by default
- Files are saved under the name shown in the popup, which you can edit first
- Pause, resume, stop and restart, with progress and size
- Limit on downloads at once, and a speed limit
- Trim by start and end time (yt-dlp downloads)
- Whole YouTube playlists
- Download from all open tabs at once (`Alt+Shift+V`)
- Download history with retry, export and import

## Requirements

| Needed | Why |
|---|---|
| Chrome 116 or newer (or Edge / Chromium) | Runs the extension |
| [Python](https://www.python.org/) 3.10 or newer | Runs the helper |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | YouTube, Instagram, TikTok and other sites |
| [ffmpeg](https://ffmpeg.org/) | Joins video and audio, adds subtitles, makes MP3 |
| [Deno](https://deno.com/) | Used by yt-dlp for YouTube |

On Windows:

```powershell
winget install Python.Python.3.13
winget install Gyan.FFmpeg
winget install DenoLand.Deno
python -m pip install -U "yt-dlp[default]"
```

On macOS or Linux, install Python, ffmpeg and Deno with your package manager, then run the `pip` command above.

## Installation

1. Download this repository (**Code → Download ZIP**) and extract it to a folder you will keep.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the folder.
5. Install the helper from that folder:
   ```bash
   python install.py
   ```
6. Restart the browser.

The installer copies the helper to `~/.uvd-helper`, registers it for your user account only, and reports whether yt-dlp, ffmpeg and Deno were found.

## Usage

1. Open a page with a video and press play.
2. Click **↓ Download** on the video, or the toolbar icon.
3. Choose the quality and subtitles, then download.

Browser downloads go to `Downloads/Videos/<site>/`, where `<site>` is `YouTube`, `Instagram`, `TikTok` or `Other`. To use another folder, enter its full path under **Settings and history → Save to**.

Videos with subtitles downloaded through yt-dlp, or with subtitles found on the page, are saved as `.mkv`. VLC, mpv and similar players are recommended.

## Updating

**Windows:** put the new `video-downloader*.zip` in your Downloads folder, run `update.bat`, then press **Reload extension** in the popup. The zip must contain the extension files at its top level.

**macOS / Linux:** replace the files, run `python install.py`, then reload the extension.

To update yt-dlp alone, press **Update yt-dlp** in the settings. The extension also does this once a week.

## How it works

```
Web page ──► content.js ──► background.js ──► jobs.js ──┬─► browser download   (direct files)
                                                        ├─► offscreen.js       (HLS segments)
                                                        └─► host.py ─► yt-dlp  (everything else)
```

| File | Role |
|---|---|
| `manifest.json` | Extension configuration |
| `background.js` | Detects videos and keeps a list for each tab |
| `content.js` | Page buttons and `<video>` detection |
| `ig-hook.js` | Reads the story data Instagram has already loaded |
| `jobs.js` | Download queue: pause, resume, stop, history |
| `offscreen.js`, `offscreen.html` | Downloads and joins HLS segments |
| `popup.html`, `popup.js` | Toolbar popup and settings |
| `host.py` | Native messaging helper that runs yt-dlp |
| `install.py` | Installs the helper |
| `update.bat` | Updates from a zip (Windows) |

## Permissions and privacy

| Permission | Used for |
|---|---|
| `<all_urls>`, `webRequest` | Finding videos and subtitles on pages |
| `cookies` | Passing a site's login to yt-dlp |
| `nativeMessaging` | Talking to the local helper |
| `downloads` | Saving files |
| `storage` | Settings, queue and history |
| `notifications`, `contextMenus`, `alarms`, `offscreen` | Alerts, right-click menu, weekly update, stream downloads |

The extension has no server of its own and no analytics. It does contact the sites you use it on, and YouTube's image server for thumbnails.

**Login cookies:** with **Use my browser login** on (the default), the cookies for the site being downloaded or checked are written to a temporary file for yt-dlp and deleted afterwards. Turn the option off to stay signed out.

## Limitations

- DRM-protected and encrypted streams are not supported.
- Live HLS streams are not supported.
- Some HLS streams keep audio separate. Both files are saved, with the `ffmpeg` command to join them.
- On sites that change videos without reloading, old page subtitles may stay listed. Refresh the page to clear them.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Helper stopped" | Run `python install.py` again and restart the browser |
| "yt-dlp not found" | `python -m pip install -U "yt-dlp[default]"` |
| A site fails to download | Press **Update yt-dlp**, and check **Use my browser login** |
| No videos found | Press play first, or refresh the page |
| No subtitles listed | Turn subtitles on in the site's player, then check again |
| Instagram stories missing | Open the story, refresh, let it play, then retry |

## Disclaimer

Download only content you own or have permission to save. You are responsible for following each site's terms and the copyright law that applies to you.

## Author

**Ahmed Oudah**
