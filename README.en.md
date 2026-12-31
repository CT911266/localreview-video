<p align="center"><img src="assets/logo.png" alt="LocalReview logo" width="96"></p>

<h1 align="center">LocalReview · Video Review Assistant · 1.3.0</h1>

[简体中文](README.md) | English | [Changelog (Chinese)](CHANGELOG.md)

Run LocalReview on a Windows PC and play original videos in a phone or desktop browser on the same local network. Leave timestamped notes about subtitles, visuals, or sound, then review them on your computer. No uploads or manual file transfers required.

## Features

- Scans `video/` and its subfolders automatically. The list shows modification times, file sizes and folder names, newest first. Select any part of a row to play the video.
- Plays original video files directly with the browser's native player, including seeking and fullscreen playback.
- Adapts to landscape, portrait, and other video aspect ratios, with light and dark modes. Review notes appear beside the video on wide desktop screens and below it on phones and in smaller windows.
- Notes sync both ways between phones and computers viewing the same video version. Visible pages update about every four seconds.
- Settings contains only Video Information. The dialog stays centered in the visible area. Scroll through longer details without losing sight of the Close button.
- Runs FFprobe on demand only when you open Video Information to check the current file version’s container, resolution, codec, and bitrate. Unverified values appear as unknown. Browser support predictions are advisory. Original video playback is still available without FFprobe.
- Start and stop manually. No always-on background service, accounts, cloud services, or database required.

## Interface preview

| Android · Video list | iPhone · Video list |
| :---: | :---: |
| <img src="assets/previews/android-list.png" alt="Android video list" width="320"> | <img src="assets/previews/iphone-list.png" alt="iPhone video list" width="320"> |
| <img src="assets/previews/android-player.png" alt="Android playback and timestamped notes" width="320"> | <img src="assets/previews/iphone-player.png" alt="iPhone playback and timestamped notes" width="320"> |

**Windows · Video list**

<img src="assets/previews/windows-list.png" alt="Windows video list" width="720">

**Windows · Original-quality playback and review notes**

![Windows split-pane review interface](assets/previews/windows-player.png)

Previews show the actual interface. File names and note text have been replaced with examples, and address bars and personal information have been removed.

## Quick start

1. Install Node.js 22 or later (FFprobe is optional).
2. Create a folder named `video` in the project root and place videos inside it or its subfolders. Open Settings → Video Information during playback to see the full relative path.
3. Double-click `开始审片.cmd` (Start Review), connect your phone to the same local network, and open the local URL shown in the command window.
4. When finished, close the command window or double-click `结束审片.cmd` (Stop Review).

On Windows you can also use `npm start` or confirm a port change with `npm start -- --port N`.

If prompted to select a trusted network adapter, select the current Wi-Fi or Ethernet connection; pressing Enter without a selection permits PC-only access. Use the LAN URL shown in the launcher on your phone. The current app interface and launcher filenames are in Simplified Chinese.

## Skip and resume

- Use the buttons below the three-column row to skip back or forward five seconds. Press repeatedly to go farther. A paused video stays paused.
- Select the same video version again to resume. Drag the native seek bar to the left edge to return to the beginning. A finished video starts from the beginning next time.
- Each device, browser, and site address keeps its own progress, up to 100 entries for 30 days. Changing the address, opening a shortcut with separate storage, or clearing or blocking site data can prevent playback from resuming.

## Review notes

- Select 添加备注 (Add note) to pause and lock the timestamp. Enter 1–500 characters, optionally check 附上当前画面 (Attach current frame), then select 保存 (Save). Seeking keeps the original still. Canceling uploads nothing. Exit Safari’s native full screen first.
- Select a thumbnail to enlarge it. Tap 关闭 (Close) on phones or use × or Esc on desktop. Stills are compressed JPEGs up to 1600 pixels on the long side. Check HDR colors against the original. If a still fails, the message tells you whether the text was saved.
- Select a timestamp to jump back, the circle to resolve or reopen a note, or ⋯ to edit text or delete a note. Editing keeps the still. In the section menu, select 复制待处理备注 (Copy unresolved notes) for a time-ordered text list. If needed, select 复制 (Copy) in the dialog.

### Storage and backups

Moving, renaming or replacing a video starts separate notes and playback progress. At startup, the app backs up and removes old notes only after 30 days of confirmed absence, a complete scan that still finds the version missing, and no unresolved notes.

Stop the service before backing up both `review.notes.local.json` and `frames/`. Automatic backups reference images without embedding them. Deleting notes or removing old groups also removes associated stills. Startup checks for unlinked uploads at least 24 hours old. Keep notes, images and backups private.

## AI-assisted installation and setup

With Codex, WorkBuddy, or another AI assistant capable of operating your local computer, copy the following prompt:

```text
Please download LocalReview from https://github.com/CT911266/localreview-video, read the README, automatically check my Windows environment, install the required dependencies, configure the video folder, start the service, and verify local access. If prompted, ask me to confirm the network adapter; use the LAN URL actually shown in the launcher for phone access, and mark it unverified unless tested on a phone. Then tell me the phone URL, video folder location, and how to start and stop the service. Perform the setup rather than just providing a tutorial. Preserve existing videos and system network settings, and ask for confirmation when necessary.
```

## Notes

- Recognized formats: MP4, M4V, MOV, MKV, and WebM. Actual playback depends on the browser and device's decoding capabilities. MP4 (H.264 + AAC) is recommended for broad compatibility.
- When exporting a new MP4, consider enabling web optimization, streaming playback, or Fast Start (faststart) in your editing software to move the `moov` index to the beginning of the file and reduce requests to the end of the file during startup.
- Original files are not transcoded, compressed, or modified. High-bitrate videos require sufficient local network bandwidth.
- Any device with access to the service can watch videos and view attached stills and read or change notes. Keep the local notes file private.
- Use only on a trusted local network. Do not expose the service port to the public internet. If your phone cannot connect, check Wi-Fi, router client isolation, proxy settings, the port, and firewall.
- If the address and port remain the same, your existing phone shortcut can still be used after restarting the service.

## Development and testing

Running the service requires no npm dependencies. To run the development tests from the project root:

    npm ci
    npm test

Some tests require Windows, a browser, FFmpeg, and FFprobe. Device and browser compatibility should be confirmed through real-world testing.
