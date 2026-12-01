# 方块与光影模组

打开游戏中的「模组」页面，选择「导入模组」并选择本地 `.json` 或 `.voxel.json` 文件。启用后，新方块出现在建造材料中，新光影出现在光影设置中。可直接下载并导入这两个例子，也可用文本编辑器自制模组。

- [潮痕石作](dist/mods/tidal-stone.voxel.json) 包含三种建造方块。
- [暮紫时分](dist/mods/violet-hour.voxel.json) 包含一个发光方块和一个光影预设。

## 清单格式

```json
{
  "id": "copper-bank",
  "name": "赤铜岸",
  "description": "适合修建河岸栈道的赤铜砖。",
  "version": "1.0.0",
  "blocks": [
    { "id": "copper-brick", "name": "赤铜砖", "color": "#b87657", "pattern": "brick" }
  ]
}
```

- `id` 以小写英文字母开头，最长 32 个字符，可使用小写字母、数字和单个连字符。方块 ID 会自动加上模组 ID，例如 `copper-bank:copper-brick`。更新模组时保留已有 ID，已建造的方块才能继续匹配它们的定义。
- `name` 是界面显示名称。模组名最长 32 字，方块和光影名最长 28 字。`description` 为可选的单行介绍，最长 180 字。`version` 采用 `1.0.0` 形式。
- `blocks` 和 `lighting` 至少包含一项。同一模组内各方块的 ID 须唯一，各光影的 ID 也须唯一。每份清单最多定义 32 个方块与 8 个光影。
- 方块需包含 `id`、`name`、六位十六进制 `color` 和 `pattern`。纹理类型包括 `stone`、`wood`、`brick`、`crystal`、`grass`、`sand` 和 `glow`。`glow` 字段可选，布尔值 `true` 使方块表面自发光。
- 光影需包含 `id`、`name`、`sky`、`sunColor`、`sunIntensity`、`ambientIntensity` 和 `shadows`。颜色使用 `#RRGGBB`，太阳光强度为 0–5，环境光强度为 0–3，`shadows` 为布尔值。可选字段 `horizon`、`fog`、`ambientColor` 为颜色，`sunAngle` 为太阳高度角，允许 −90° 到 90°。
- 游戏读取受支持的 JSON 字段并拒绝清单里的其他字段。纹理和光影由游戏本地生成。本游戏使用自己的模组格式。
