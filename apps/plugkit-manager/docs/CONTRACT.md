# PlugKit 插件平台 — 识别与对接契约（CONTRACT）

> 本文件定义 **plugkit-manager（插件平台）** 与 **被它管理的系列插件** 之间的识别与通信约定。
> 目标：让任意 PlugKit 系列插件"零改造或极少改造"即可被平台识别、开关、配置。

## 1. 识别约定（核心）

平台通过 `chrome.management.getAll()` 枚举本机已装扩展，按以下规则过滤出"本系列"插件：

- **被管理插件**必须在 `manifest.json` 中声明自定义字段：
  ```json
  "plugkit": {
    "suite": "plugkit",
    "pluginId": "my-plugin",
    "displayName": "我的插件",
    "category": "工具"
  }
  ```
- **平台过滤逻辑**（实现集中在 `src/shared/discover.ts`，popup 与 options 共用）：
  ```ts
  const all = await browser.management.getAll();
  const managed = all.filter(
    (ext) =>
      (ext.manifest as any)?.plugkit?.suite === 'plugkit' ||
      ext.name.startsWith('PlugKit'), // 名称前缀兜底
  );
  ```
- `chrome.management` 返回的 `ExtensionInfo.manifest` 是安装时的 manifest 副本。**实测部分 Chrome 版本会剥离未知字段**（`plugkit` 读不到），因此实现保留「名称以 `PlugKit` 开头」作为第二条识别通道。
- 由此得到一条**命名硬约束**：被管理插件的 `manifest.name` 必须以 `PlugKit` 开头，否则在读取不到自定义字段的浏览器上不会被列出。新建插件请用 `pnpm create-plugkit`，它已遵循该约定。

## 2. 被管理插件最小接口（对接规范）

要让插件被 plugkit-manager 管理，**只需做一件事**：在 manifest 加 `plugkit` 字段（见上）。

可选增强（非强制，按需）：

| 能力 | 实现方式 | 说明 |
|------|---------|------|
| 统一配置入口 | 提供 `options_ui` / `options_page` | 平台调用 `chrome.management.get(id)` 取 `optionsUrl` 并打开 |
| 日志监测 | background 用 `onExternalMessage` 暴露 `plugkit/getStatus` | 平台跨插件拉取该插件最近运行日志（见 §6） |
| 清空日志 | background 暴露 `plugkit/clearLogs` | 平台从日志视图一键清空该插件日志 |
| 远程配置 | 各扩展独立使用自身的 storage 命名空间 | 配置由插件自身设置页写入 |

## 3. 平台能力 → 数据字段映射（MVP）

| 平台能力 | 数据来源 | 字段 |
|---------|---------|------|
| 列表总览 | `management.ExtensionInfo` | `name`, `version`, `enabled`, `icons`, `plugkit.displayName`, `plugkit.category` |
| 启用/禁用 | `management.setEnabled(id, bool)` | — |
| 批量启用/停用 | 逐个调用 `management.setEnabled`，作用于当前筛选/搜索命中的插件，**跳过平台自身**（禁用自己会导致 popup 消失且无恢复入口） | — |
| 打开配置 | `management.get(id).optionsUrl` | `optionsUrl` |
| 卸载 | `management.uninstall(id)` | — |

## 4. 非目标（明确不做）

- ❌ 版本更新检测 / 自动更新（需后端）
- ❌ 跨设备同步
- ❌ 管理非 `plugkit.suite === 'plugkit'` 的普通扩展
- ❌ 应用商店分发

## 5. 权限要求

- 平台插件需声明 `"permissions": ["management"]`
- 平台自身也带 `plugkit` 字段（自我标识，便于将来被更高层工具识别）

## 6. 跨插件日志监测协议（已实现）

平台（plugkit-manager）与被管理插件之间通过 **跨插件消息** 拉取运行日志：

- **通道**：`plugkit/getStatus`（查日志）、`plugkit/clearLogs`（清日志），均带 `__plugkit__` 信封标识。
- **被管理插件**：在 background 用 `onExternalMessage(PLUGKIT_STATUS_CHANNEL, ...)` 响应，返回：
  ```ts
  { pluginId: string; version: string; logs: LogEntry[] }
  ```
  其中 `LogEntry = { ts: number; level: 'debug'|'info'|'warn'|'error'; ns: string; msg: string }`。
- **平台**：用 `sendToExtension(pluginId, PLUGKIT_STATUS_CHANNEL, undefined)` 发起；自身（manager）直接读本地 storage，不走消息。
- **连接许可**：允许扩展建立连接以兼容动态分配的浏览器扩展 ID。打开 Manager 设置复制扩展 ID，在目标插件设置的「管理器日志访问」中保存。后台会同时核验浏览器提供的发送方 ID、扩展页面来源和消息类型，授权前不会读写日志。更换安装位置或浏览器导致 Manager ID 变化时，重新授权即可。
- **清空响应**：目标返回 `{ ok: true }` 才确认成功。未授权返回 `{ ok: false, reason: 'unauthorized' }`。其它后台失败返回 `{ ok: false, reason: 'failed' }`。
- **撤销**：目标插件清空授权输入并保存。Manager 自己的日志使用本地存储，无需授权。
