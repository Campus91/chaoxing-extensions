# 学习通浏览器扩展

为使用网页版学习通的同学提供课程播放和个人空间辅助。只需要视频守护，可以从 Flash 开始。想把作业、课程资料、章节、消息和播放器控制放在同一个扩展里，可以试用 Beta。

## 选一个版本

| 版本 | 适合谁 | 下载与源码 |
| --- | --- | --- |
| **Flash v0.2.0 · 稳定版** | 主要使用课程播放器。支持在已适配的页面处理常见播放提示，并在符合条件时续播。工具栏和悬浮面板都可以改设置。 | [下载 ZIP](https://github.com/Campus91/chaoxing-extensions/releases/download/flash-v0.2.0/chaoxing-guard-flash_v0.2.0.zip) · [发行说明与校验文件](https://github.com/Campus91/chaoxing-extensions/releases/tag/flash-v0.2.0) · [源码与使用说明](chaoxing-guard-flash/) |
| **Beta v1.2.0 · 预发行版** | 还需要空间改版、基础播放控制、悬浮面板或可选的答题辅助。五个模块可以分别开关，答题默认使用谨慎模式。 | [下载 ZIP](https://github.com/Campus91/chaoxing-extensions/releases/download/beta-v1.2.0/chaoxing-beta_v1.2.0.zip) · [发行说明与校验文件](https://github.com/Campus91/chaoxing-extensions/releases/tag/beta-v1.2.0) · [源码与使用说明](chaoxing-beta/) |
| **Flash v0.1.0 · 历史归档** | 查阅早期实现，或复现旧环境。发行页保留原始安装包，源码目录来自原项目的 `8a91e1f` 检查点，部分脚本与安装包不同。 | [历史发行页](https://github.com/Campus91/chaoxing-extensions/releases/tag/flash-v0.1.0) · [源码快照](chaoxing-guard-flash-original/) |

Beta 之前叫 Suite。日常使用时，Flash 和 Beta 启用一个即可，避免它们同时操作播放器。

## 安装与升级

1. 下载版本对应的扩展 ZIP 并解压。发行页还提供 SHA-256 校验文件。
2. 在 Edge 打开 `edge://extensions`，或在 Chrome 打开 `chrome://extensions`。启用开发者模式，点「加载解压缩的扩展」，选择含有 `manifest.json` 的文件夹。
3. 刷新已打开的学习通页面，然后点工具栏图标检查开关。Beta 的个人空间新版提供「查看原版」入口。

已有解包安装时，先备份，再用新文件更新原安装目录，并在扩展管理页点「重新加载」。保留原目录和扩展条目有助于保留旧设置。

## 数据与使用范围

- **Flash** 的设置保存在浏览器扩展存储里。手动暂停、未识别的弹窗、登录、考试和身份核验由用户处理。
- **Beta** 会在本机保存偏好和空间缓存。启用外部 AI 答案源后，题目内容可能发送给所选服务商。谨慎模式遇到识别或提交状态不明时会停下。直接提交需要单独确认，可能答错，提交后也可能无法撤回。请按课程规则使用。
- 两个版本都在 Edge 和 Chrome 的隔离环境中做过离线回归。不同校区的页面结构可能不同。课程进度和任务完成状态以学习通记录为准。

## 反馈与贡献

遇到问题可以[提交 Issue](https://github.com/Campus91/chaoxing-extensions/issues/new)。写明扩展版本、浏览器版本、发生在哪类页面、复现步骤和预期结果。附图前请遮住姓名、学号等个人信息，请勿提交账号凭据、API Key 或带登录参数的链接。

各版本源码目录附有安装和测试说明。欢迎通过 Pull Request 提交修复或补充可复现的离线测试。

## 许可证

本仓库采用 [MIT 许可证](LICENSE)。三个发行页也附有许可证文件。
