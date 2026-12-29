# LocalReview · Local Video Review

[简体中文](README.md) | English

A lightweight local video review tool for Windows. Once editing is complete, place the finished videos in a designated folder on your computer and watch them at original quality directly in your phone's browser on the same local network. No uploads, manual file transfers, or downloads to your phone are needed.

Designed for content creators and video editors to check the picture, subtitles, sound, and overall viewing experience on a phone before publishing, ensuring the finished video meets their expectations.

## Features

- Automatically detects added, updated, and deleted video files.
- Plays original video files directly with the browser's native player, including seeking and fullscreen playback.
- Adapts to landscape, portrait, and other video aspect ratios, with light and dark modes.
- Runs FFprobe on demand only when you open Settings → Video Information to view the source file's resolution, codec, and bitrate. Original video playback is still available without FFprobe.
- Start and stop manually. No always-on background service, accounts, cloud services, or database required.

## Interface preview

| Android · Dark mode | iPhone · Light mode |
| :---: | :---: |
| <img src="assets/previews/android-list.png" alt="Android video list" width="280"> | <img src="assets/previews/iphone-list.png" alt="iPhone video list" width="280"> |
| <img src="assets/previews/android-player.png" alt="Android original-quality playback" width="280"> | <img src="assets/previews/iphone-player.png" alt="iPhone original-quality playback" width="280"> |

**Windows · Playback page**

![Windows original-quality playback and settings](assets/previews/windows-player.png)

## Quick start

1. Install Node.js 22 or later (FFprobe is optional).
2. Create a folder named `video` in the project root and place your videos inside.
3. Double-click `开始审片.cmd` (Start Review), connect your phone to the same local network, and open the URL shown in the command window.
4. When finished, close the command window or double-click `结束审片.cmd` (Stop Review).

The current app interface and launcher filenames are in Simplified Chinese.

## AI-assisted installation and setup

With Codex, WorkBuddy, or another AI assistant capable of operating your local computer, copy the following prompt:

```text
Please download LocalReview from https://github.com/CT911266/localreview-video, read the README, automatically check my Windows environment, install the required dependencies, configure the video folder, start the service, and verify local access. Then tell me the phone URL, video folder location, and how to start and stop the service. Perform the setup rather than just providing a tutorial. Preserve existing videos and system network settings, and ask for confirmation when necessary.
```

## Notes

- Recognized formats: MP4, M4V, MOV, MKV, and WebM. Actual playback depends on the browser and device's decoding capabilities. MP4 (H.264 + AAC) is recommended for broad compatibility.
- When exporting a new MP4, consider enabling web optimization, streaming playback, or Fast Start (faststart) in your editing software to move the `moov` index to the beginning of the file and reduce requests to the end of the file during startup.
- Original files are not transcoded, compressed, or modified. High-bitrate videos require sufficient local network bandwidth.
- Use only on a trusted local network. Do not expose the service port to the public internet. If your phone cannot connect, check Wi-Fi, router client isolation, proxy settings, the port, and firewall.
- If the address and port remain the same, your existing phone shortcut can still be used after restarting the service.

## Development and testing

No npm dependencies need to be installed for normal playback. For development tests, run the following in the project root:

    npm ci
    npm test

Some tests require Windows, a browser, FFmpeg, and FFprobe. Device and browser compatibility should be confirmed through real-world testing.
