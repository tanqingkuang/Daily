# 每日工作时间记录

一个用于记录“已经完成的工作”的本地桌面应用。每次完成一项工作后，选择工作项，填写工作内容、备注、开始时间和结束时间；应用会自动写入同目录的 `daily-data.json`，方便放在百度云盘等同步目录里多设备使用。

当前版本：`V1.1.4`

## 主要功能

- 新增时间片，按实际完成时间填写。
- 在工作树维护方向、项目和工作项，支持在「未整理」保存浮动工作项。
- 查看当天时间线，编辑时间片并调整所属工作项。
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

## 操作指南

1. 在「工作树」新建方向、项目和工作项，或在「未整理」新建浮动工作项。
2. 在「新增时间片」选择工作项并填写时段与内容。已录入的时间片可以在时间线中编辑和改挂。
3. 在「统计分析」选择日期范围，可按方向或项目筛选，然后导出三层 Markdown 汇报。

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

`daily-data.json` 使用 `schemaVersion: 2`。方向是根节点，项目挂在方向下，工作项挂在项目下或留在「未整理」。同一父节点下按 `order` 排序。时间片通过 `taskId` 引用工作项。

普通工作项可设置 `priority`（`high`、`medium`、`low`）和 `deadline`（本地日历日期，格式为 `YYYY-MM-DD`）。两个字段均可省略，固定「临时工作」不支持这两个字段。旧版 v2 数据可直接读取。

```json
{
  "schemaVersion": 2,
  "nodes": [
    {
      "id": "task-temp", "kind": "task", "parentId": null, "name": "临时工作",
      "fixed": true, "order": 0, "createdAt": "1970-01-01T00:00:00.000Z"
    }
  ],
  "records": [
    {
      "id": "record-1", "date": "2026-12-17", "start": "09:00", "end": "09:30",
      "taskId": "task-temp", "content": "整理资料", "note": ""
    }
  ],
  "plans": {}
}
```

节点可带 `archived`，项目可带 `description`，工作项可带 `done`。「临时工作」是固定工作项。`plans` 按本地日期保存今日规划，例如 `{ "2026-12-17": ["task-123"] }`。每个日期对应按规划顺序排列的工作项 ID，空数组表示当天已有规划记录。「临时工作」始终显示在首位，由应用自动加入界面。

首次在完整模式打开旧文件时，应用会征求确认。确认后自动逐字节备份为同目录的 `daily-data.v1-backup-YYYYMMDD-HHmmss.json`，再替换原文件。每个旧项目会获得一个「未分类」工作项，找不到原项目的时间片归入「临时工作」。取消会退出应用，原文件保持原样。

旧版应用无法读取 v2。通过云盘同步数据时，请同步更新各设备的应用。精简置顶模式的窗口状态仍保存在本机的 `window-state.json`。
