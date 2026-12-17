# 每日工作时间记录

一个用于记录“已经完成的工作”的本地桌面应用。每次完成一项工作后，记录工作类型、关联工作、工作内容、备注、开始时间和结束时间；应用会自动写入同目录的 `daily-data.json`，方便放在百度云盘等同步目录里多设备使用。

当前版本：`V1.0.8`

## 主要功能

- 新增每日工作记录，按完成后的实际时间填写。
- 维护工作类型和关联工作，新增记录时按工作类型筛选关联工作。
- 查看当天时间线。
- 按日、周、月、季度、自定义时间范围统计工作占比。
- 导出 Markdown 汇报内容，方便复制到周报、月报或 AI 工具中继续整理。
- 数据保存到应用同目录的 `daily-data.json`，不依赖账号或云端数据库。

## 使用方式

### macOS

双击打开：

```text
每日工作记录.app
```

### Windows

双击打开：

```text
每日工作记录.exe
```

应用会读取同目录下的：

```text
daily-data.json
```

所以建议目录结构保持为：

```text
每日工作记录/
├── 每日工作记录.app        # macOS 使用
├── 每日工作记录.exe        # Windows 使用
└── daily-data.json         # 真实工作数据
```

`daily-data.json` 是你的核心数据文件。更新应用时不要删除或覆盖它。

## 图文教程

### 1. 新增工作记录

完成一项工作后，在“新增记录”页面填写日期、工作类型、关联工作、开始时间、结束时间、工作内容和备注。

![新增记录](docs/images/record.png)

### 2. 维护工作类型和关联工作

先维护工作类型，再维护关联工作。已有工作类型和工作项会在下方左右分组展示。

![关联工作](docs/images/work-items.png)

### 3. 统计分析和导出

在“统计分析”页面选择日、周、月、季度或自定义时间范围，查看类型占比和关联工作汇总。点击“导出”可以生成 Markdown 汇报内容。

![统计分析](docs/images/stats.png)

## 数据同步建议

把整个应用目录放到百度云盘同步目录中，例如：

```text
Baidu/每日工作记录/
```

多台电脑同步时，重点同步这三个内容：

- `每日工作记录.app`
- `每日工作记录.exe`
- `daily-data.json`

其中 `daily-data.json` 保存真实记录；`.app` 和 `.exe` 是应用本体。

## 开发命令

安装依赖：

```bash
npm install
```

本地启动：

```bash
npm run desktop
```

测试：

```bash
npm test
```

构建 macOS 应用：

```bash
npm run build:mac
```

构建 Windows exe：

```bash
npm run build:win
```

构建产物默认在：

```text
dist/mac-arm64/每日工作记录.app
dist/每日工作记录.exe
```

## 数据格式

`daily-data.json` 当前格式：

```json
{
  "schemaVersion": 1,
  "workTypes": [],
  "workItems": [],
  "records": []
}
```

`V1.0.8` 起 `workItems` 中的关联工作可带可选布尔字段 `archived`（缺省视为进行中），旧数据无需迁移。

精简置顶模式的窗口状态保存在本机应用配置目录的 `window-state.json`，不写入 `daily-data.json`。
