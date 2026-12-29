# LocalReview · 本地审片

简体中文 | [English](README.en.md)

一个轻量级的 Windows 本地视频审片工具。剪辑完成后，将视频放进电脑的指定文件夹，即可在同一局域网内使用手机浏览器直接观看原片，无须上传、手动传输或下载。

专为自媒体创作者及视频剪辑人员打造，方便在视频发布前通过手机检查画面、字幕、声音及整体观感，确认成片效果是否满意。

## 功能

- 自动识别视频文件的新增、更新和删除。
- 原画直连播放，使用浏览器原生播放器，支持拖动进度和全屏。
- 适配横屏、竖屏及不同视频画幅，支持日间、夜间主题。
- 打开「设置 → 视频信息」时才按需调用 FFprobe，查看源文件的分辨率、编码和码率。未安装 FFprobe 仍可播放原片。
- 手动启动和停止，不需要后台常驻、账号、云服务或数据库。

## 界面预览

| Android · 夜间模式 | iPhone · 日间模式 |
| :---: | :---: |
| <img src="assets/previews/android-list.png" alt="Android 视频列表" width="280"> | <img src="assets/previews/iphone-list.png" alt="iPhone 视频列表" width="280"> |
| <img src="assets/previews/android-player.png" alt="Android 原画播放" width="280"> | <img src="assets/previews/iphone-player.png" alt="iPhone 原画播放" width="280"> |

**Windows · 播放页面**

![Windows 端原画播放及设置](assets/previews/windows-player.png)


## 使用方法

1. 安装 Node.js 22 或更高版本（FFprobe 可选）。
2. 项目根目录创建 `video` 文件夹并放入视频。
3. 双击 `开始审片.cmd`，手机连接同一局域网，访问窗口显示的本地网址即可打开。
4. 审片结束后，直接 `关闭CMD窗口` 或者 双击 `结束审片.cmd`。

## 使用 AI 自动安装与配置

使用 Codex、WorkBuddy 等能够操作本地电脑的 AI，复制以下提示词即可：

```text
请从 https://github.com/CT911266/localreview-video 下载 LocalReview（本地审片），阅读 README，自动完成 Windows 环境检查、必要依赖安装、视频目录配置和服务启动，并实际验证本机访问。完成后告诉我手机访问网址、视频存放位置及启动、停止方式。请实际操作，不只提供教程；保留现有视频及系统网络配置，必要时询问我确认。
```

## 注意事项

- 支持识别 MP4、M4V、MOV、MKV、WebM；实际播放能力取决于浏览器和设备的解码支持。建议使用 MP4（H.264 + AAC）作为兼容性较好的导出格式。
- 导出新 MP4 时，建议在剪辑软件中启用「网络优化」「流式播放」或 Fast Start（faststart），将索引（`moov`）放在文件前部，减少起播时读取文件尾部的请求。
- 原片不会被转码、压缩或修改。高码率视频需要足够的局域网带宽。
- 仅在可信局域网内使用，不要将服务端口暴露至公网。若手机无法访问，请检查 Wi-Fi、路由器客户端隔离、代理、端口及防火墙。
- 地址或端口不变时，重启服务后可继续使用原来的手机快捷入口。

## 开发与测试

运行本地服务无需安装 npm 依赖。开发测试可在项目根目录执行：

    npm ci
    npm test

部分测试需要 Windows、浏览器、FFmpeg 和 FFprobe。设备及浏览器兼容性以真实测试为准。
