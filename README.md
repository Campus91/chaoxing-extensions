# 学习通浏览器扩展

| 版本 | 源码 | 安装包 |
| --- | --- | --- |
| Beta 1.2.0（原 Suite） | [chaoxing-beta](chaoxing-beta/) | [Beta 预发行](../../releases/tag/beta-v1.2.0) |
| Flash 0.2.0 | [chaoxing-guard-flash](chaoxing-guard-flash/) | [Flash 发行版](../../releases/tag/flash-v0.2.0) |
| Flash 0.1.0 原版 | [Flash 原版源码快照](chaoxing-guard-flash-original/) | [历史分发包](../../releases/tag/flash-v0.1.0) |

Beta 保留空间、视频守护、基础播放、答题和悬浮面板五个模块。Flash 主要提供视频守护。日常使用时请只启用一个版本，避免多个扩展同时控制播放器。

Flash 0.1.0 发行页提供原始分发 ZIP。源码目录来自原仓库的 `8a91e1f` 检查点。归档时保留了两者各自的原始内容，其中有几个脚本并非同一份文件。

## 安装

从发行页下载 ZIP 并解压。在 Edge 或 Chrome 的扩展管理中打开开发人员模式，选择「加载解压缩的扩展」，并指向包含 `manifest.json` 的那层目录。旧版解包安装可在原位置更新文件、重新加载扩展，再刷新课程页。

安装与日常使用请参阅各自目录下的 README。源码包含离线回归脚本。指定原工作区 Git 提交的基线对比需要相应的历史对象。

## 许可证

本仓库采用 [MIT 许可证](LICENSE)。三个发行版本的下载页随附同一份许可证文件。Flash 原版的历史分发 ZIP 保持原始字节。
