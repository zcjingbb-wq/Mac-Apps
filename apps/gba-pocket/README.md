# 掌上匣 · GBA Pocket

在电脑浏览器或 macOS 应用中打开本地 `.gba` 游戏，用键盘游玩。ROM 和 `.sav` 存档由运行设备在本地读取和保存。软件包仅包含播放器和模拟核心。

## 开始游玩

离线版可直接用 Chrome 打开发布包里的 `掌上匣-离线版.html`。存档保存在当前浏览器配置中，可用「导出存档」备份或转移。

点击「选择游戏文件」，或把最大 32 MiB 的 `.gba` 文件拖到游戏画面。载入后可暂停、静音、切换全屏或更换游戏。

| 键盘 | GBA 按键 |
| --- | --- |
| `W`、`A`、`S`、`D` | 上、左、下、右 |
| `J`、`K` | A、B |
| `Q`、`E` | L、R |
| `Enter` | Start |
| 右 `Shift` | Select |

先在游戏内保存进度。再次打开同一份 ROM 时，播放器会读取对应的本地存档。用「导出存档」备份 `.sav`，或用「导入存档」把同一游戏的 `.sav` 带到另一个浏览器或 macOS 应用。导入会替换该游戏的本地存档并重启游戏。

## 从源码运行

在项目目录运行下列命令，然后用 Chrome 或 Safari 打开 [本地网页](http://127.0.0.1:8000)。

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

在装有 Xcode 命令行工具的 Mac 上，可以构建 `.app`。构建产物位于 `build/macos/掌上匣.app`。

```sh
./mac/build.sh
```

使用 Node.js 和 npm 可生成单文件离线版。

```sh
node build-offline.mjs
```

网页和 macOS 应用共用项目中随附的 mGBA WebAssembly 核心 `@wasm-gaming/mgba-wasm@0.3.1`。 [mGBA-wasm SDK 对应源码](https://github.com/wasm-gaming/mGBA-wasm/tree/feb5056a1980c41aa2f7262faea4aabb70f2cb59)
