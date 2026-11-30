# Wings

Wings（曾用名羽、蓝匣、暂存喵）是 Apple Silicon Mac 上的菜单栏工具。悬停或点击菜单栏的小翅膀可打开文件中转站，也可将文件拖到图标上暂存。首页提供添加、搜索、ZIP 压缩、日程提醒与 Outlook 邮件入口。

## 悬停与全屏空间

在「偏好设置 → 操作方式」中可开关悬停打开，并把停留时间调为 0.5～2 秒，默认 1.2 秒。菜单栏和功能键使用相同的时间。玻璃覆盖从左到右铺开，移开指针、滚动或点击会取消倒计时。悬停发送、删除、录制或权限操作时会先显示确认。

首页、设置和各功能共用透明液态玻璃主面板。拖住顶部横线可移动窗口，拖动窗口边缘或左下角可调整大小。较窄时导航自动移到底部。右上角可展开至显示器的可用区域，也可恢复上次手动调整的大小和位置。在其他应用的 macOS 全屏空间也可从菜单栏打开 Wings。打开或保存文件时，系统选择器附在主面板上。

## AI、识图与中转站

从任意导航进入「AI」，可在「聊天」和「识图」之间切换。首次进入工作区或使用服务时建立连接。在「偏好设置」可为 DeepSeek Harness 保存 API Key（存于 macOS 钥匙串），或切换到 OpenAI Codex 并登录。

在「识图」中选择、拖入或粘贴图片，本机显示图片预览、尺寸、文字和候选标签。点「解读」可把所选图片交给当前 AI。

聊天输入框旁的中转站按钮可按名称搜索和添加已有暂存文件。也可以在问题中输入 `@报告.pdf` 直接引用，文件名含空格时用 `@"报告 终稿.pdf"`。同名文件请用选择器选定具体副本。每次最多引用或附加 4 个文件，单个文件上限为 25 MiB。

邮件摘要和屏幕分析需手动提交，语音转写先填入聊天草稿。

DeepSeek 路径使用官方 [DeepSeek Harness 0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5) 与 DeepSeek API。在聊天附件和屏幕助手中，DeepSeek 接收由设备提取的文字。Codex 可接收所选图片。两个提供方的对话记录在本机分别保存。

暂存文件、副本、提醒、邮件缓存及对话历史位于 `~/Library/Application Support/StashCat`。旧对话记录可在那里查阅。应用图标是座天使主题的原创像素画，菜单栏的像素小翅膀使用 macOS 模板图标自动适应菜单栏明暗。

## 构建与回归

在项目内运行 `Scripts/build.sh` 构建本机签名的 App，运行 `Scripts/test.sh` 执行回归。构建过程需要下载固定版本的 Harness 与 Node.js 依赖。版本历史见 [CHANGELOG.md](CHANGELOG.md)。

如需重新生成应用图标，在 Wings 源码目录运行以下命令。

```sh
xcrun swiftc -parse-as-library Scripts/make-icon.swift -o /tmp/stashcat-make-icon
/tmp/stashcat-make-icon "$PWD"
iconutil -c icns Resources/AppIcon.iconset -o Resources/StashCatGlass.icns
```
