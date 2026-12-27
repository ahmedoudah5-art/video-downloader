# Universal Video Downloader

A Chrome extension that downloads videos from YouTube, Instagram, TikTok and other sites, with progress, pause and resume.

## Features

- YouTube videos, Shorts and playlists
- Instagram posts, reels, stories and highlights
- TikTok videos
- Direct video files (MP4, WebM and others) and unencrypted HLS streams
- Many other sites through yt-dlp (right-click, **Download with yt-dlp**)
- Pause, Resume, Stop and Start for every download
- Quality up to 4K, or audio only (MP3)
- English and Arabic subtitles
- Trim by start and end time
- Rename before downloading
- Download from all tabs (`Alt+Shift+V`)
- Download history with export and import

## Requirements

- Chrome, Edge or Chromium, version 116 or later
- For the yt-dlp helper: Python 3, yt-dlp, ffmpeg and Deno

On Windows:

```bat
winget install Python.Python.3.13
winget install yt-dlp.yt-dlp
winget install Gyan.FFmpeg
winget install DenoLand.Deno
```

## Install

1. Download this repository and unzip it into a permanent folder.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the folder.
4. In the same folder, run:

```bash
python install.py
```

5. Restart the browser.

## Update

**Windows:** put the new `video-downloader*.zip` in your Downloads folder and run `update.bat`. Then restart the browser.

**macOS and Linux:** unzip the new version over the old folder, run `python3 install.py`, then restart the browser.

## Use

Open a video page, click the extension icon and press **Download Video**. Files are saved in `Downloads/Videos`.

For Instagram stories and highlights, open the story, refresh the page, let it play for a few seconds, then download.

## Limits

- Encrypted (DRM) and live HLS streams are not supported.
- Some HLS streams save audio as a separate file. The extension shows the `ffmpeg` command to join them.
- A trimmed download may start again from zero after Resume.
- Closing the browser clears the download list.
- Sites change often, so a site may stop working until the extension or yt-dlp is updated.

## Privacy

The developer collects no data. History stays in your browser. With **Use my browser login** turned on, the site's cookies are passed only to the helper on your computer, which uses them with that download. You can turn this off in the popup.

## Disclaimer

Download only content you own or have permission to save. Follow the law and each site's terms of service.

## Author

Ahmed Oudah
