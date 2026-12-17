# Agent Instructions

本文件记录本工程后续维护时必须遵守的协作规则。

## 项目定位

这是一个每日工作时间记录与统计的 Electron 桌面应用。正式使用目录为：

`/Users/zhangmeng/Documents/Baidu/每日工作记录`

该目录中应主要保留：

- `每日工作记录.app`
- `daily-data.json`

开发源码目录为：

`/Users/zhangmeng/Documents/github/daily`

## 提交规则

涉及代码、样式、Electron 配置、打包配置或其他影响运行行为的改动，commit 前必须完成测试。

纯 Markdown 文档改动（例如 `README.md`、`todo.md`、`log.md`、`AGENTS.md`）不需要执行测试。

测试入口：

```bash
npm test
```

当前测试命令会执行：

```bash
node tests/smoke.js
```

测试范围至少覆盖 Electron 应用启动、读取测试 JSON、基础统计展示和 Markdown 导出。若本次改动影响打包、数据保存、窗口生命周期或工作区同步，还必须补充对应验证，并在最终回复中说明验证结果。

## 开发构建规则

涉及代码、样式、Electron 配置、打包配置或其他影响运行行为的改动，修改后必须在当前开发机上重新编译应用；纯 Markdown 文档改动不需要重新编译。

编译入口（按当前开发机系统选择）：

```bash
# macOS
npm run build:mac

# Windows（单文件便携版 exe）
npm run build:win
```

开发构建产物路径：

- macOS：`/Users/zhangmeng/Documents/github/daily/dist/mac-arm64/每日工作记录.app`
- Windows：`E:\gitHub\Daily\Daily-cc\dist\每日工作记录.exe`

除非用户明确同意同步正式使用目录，否则只更新开发目录的构建产物，不得替换 `/Users/zhangmeng/Documents/Baidu/每日工作记录/每日工作记录.app`。

## 更新日志

维护 `log.md` 作为版本更新日志。

每次有功能变更、行为调整、数据格式变化、打包方式变化或用户可感知修复时，都必须追加记录。记录应包含：

- 日期
- 增删改的内容
- 影响性说明（包括是否影响 `daily-data.json` 格式）

测试结果、构建结果和正式使用目录同步状态只在最终回复中说明，默认不写入 `log.md`。

## 版本号与正式使用目录同步

未经用户明确同意，不得执行以下操作：

- 升级 `package.json` 中的版本号
- 将新构建的应用同步到正式使用目录

正式使用目录路径：

`/Users/zhangmeng/Documents/Baidu/每日工作记录`

如需同步，应先说明将同步的内容和原因，获得用户确认后再执行。

## 数据文件保护

每次更新应用时默认不得修改、覆盖或删除 `daily-data.json`。

唯一例外：本次版本升级确实无法兼容旧 JSON 格式。遇到这种情况必须先：

1. 说明不兼容原因。
2. 给出迁移方案。
3. 备份原 `daily-data.json`。
4. 获得用户明确同意。
5. 执行迁移并在 `log.md` 记录数据格式变化。
