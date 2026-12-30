# LocalReview · Local Video Review

[简体中文](README.md) | English | [Changelog (Chinese)](CHANGELOG.md)

Run LocalReview on a Windows PC and play original videos in a phone or desktop browser on the same local network. Leave timestamped notes about subtitles, visuals, or sound, then review them on your computer. No uploads or manual file transfers required.

## Features

- Automatically detects added, updated, and deleted video files.
- Plays original video files directly with the browser's native player, including seeking and fullscreen playback.
- Adapts to landscape, portrait, and other video aspect ratios, with light and dark modes.
- Notes sync both ways between phones and computers viewing the same video version. Visible pages update about every four seconds.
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
3. Double-click `开始审片.cmd` (Start Review), connect your phone to the same local network, and open the local URL shown in the command window.
4. When finished, close the command window or double-click `结束审片.cmd` (Stop Review).

The current app interface and launcher filenames are in Simplified Chinese.

## Review notes

- Select 添加备注 (Add note) below the player to pause and capture the current time. Enter 1–500 characters and select 保存 (Save). Resume playback manually after saving or canceling.
- Select a blue timestamp to jump to that moment. Use the circular checkbox to resolve or reopen a note, or ⋯ to edit its text or delete it.
- Notes are stored in `review.notes.local.json` on the host PC and survive restarts. Replacing a video starts a new list and leaves the old notes on disk.

## AI-assisted installation and setup

With Codex, WorkBuddy, or another AI assistant capable of operating your local computer, copy the following prompt:

```text
Please download LocalReview from https://github.com/CT911266/localreview-video, read the README, automatically check my Windows environment, install the required dependencies, configure the video folder, start the service, and verify local access. Then tell me the phone URL, video folder location, and how to start and stop the service. Perform the setup rather than just providing a tutorial. Preserve existing videos and system network settings, and ask for confirmation when necessary.
```

## Notes

- Recognized formats: MP4, M4V, MOV, MKV, and WebM. Actual playback depends on the browser and device's decoding capabilities. MP4 (H.264 + AAC) is recommended for broad compatibility.
- When exporting a new MP4, consider enabling web optimization, streaming playback, or Fast Start (faststart) in your editing software to move the `moov` index to the beginning of the file and reduce requests to the end of the file during startup.
- Original files are not transcoded, compressed, or modified. High-bitrate videos require sufficient local network bandwidth.
- Any device with access to the service can watch videos and read or change notes. Keep the local notes file private.
- Use only on a trusted local network. Do not expose the service port to the public internet. If your phone cannot connect, check Wi-Fi, router client isolation, proxy settings, the port, and firewall.
- If the address and port remain the same, your existing phone shortcut can still be used after restarting the service.

## Development and testing

Running the service requires no npm dependencies. To run the development tests from the project root:

    npm ci
    npm test

Some tests require Windows, a browser, FFmpeg, and FFprobe. Device and browser compatibility should be confirmed through real-world testing.
