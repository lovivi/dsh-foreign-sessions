# Changelog

## 0.8.0
- 单条导入改为**异步任务**：解析 → 写入 → 持久化 → 完成，全程进度条与耗时；项目导入显示当前会话/轮次进度
- 修复“不知道是否已导入”：列表显示「已导入」徽标，启动时从服务端合并去重表
- 修复“导入后标题要点开才出现”：持久化后立即 `sessionProjectionCache.coldSnapshot`，标题使用固定 `source:user`
- 修复回退插件冲突：历史导入不再 `sessions.create/enter/announce`，因此不会向 rewind 等运行时插件广播历史 `session/event`
- 持久化改为 fail-closed：create/append/flush/close 任一失败都不返回成功、不写去重表
- Kimi/Claude/Codex 时间统一规范为 epoch 毫秒；预览/搜索/导入共用解析缓存，避免重复扫大文件
- 单条/整项目按钮文案明确区分；整项目确认显示与服务器一致的 Agent/类型范围数量，不受搜索/时间/只看新影响
- 导入完成后主动调用宿主 `sessions.refresh()`，侧边栏立即出现带标题的会话
- 状态轮询连续失败会结束任务并提示刷新检查，不会永久禁用导入按钮
- 调试路由默认关闭（`DSH_FOREIGN_DEBUG=1` 才启用）

## 0.7.2
- **修复导入会话无法继续对话**：导入后会话被发布在 sessions store 里却没有 agent，客户端打开后 resume 报 `session "..." already exists`，发送消息直接失败。
  现在导入结束会把这条"已发布但无 agent"的会话从 store 摘除，只保留磁盘日志，等客户端首次打开时正常 resume。
- 清理：导入路径不再留下 live 会话实体（重启前也能正常续聊）。

## 0.7.1
- 搜索结果按**项目分组**（组头显示目录名、父目录、命中数）
- 命中关键词**高亮**（标题与正文片段）
- 仅客户端渲染改动，搜索只读，不写会话

## 0.7.0
- 新增**内容搜索**：勾选「搜内容」后在会话正文里检索，命中显示轮次与上下文片段，点结果直接预览/导入
- 搜索索引内存 + 磁盘缓存（`~/.dsh/foreign-sessions/search-cache.json`），重启后秒搜；全量 371 会话约 0.3s
- 修复：`fmtTime` 时间格式（去掉多余冒号）
- 加 `npm run check`（模块可加载）+ `npm test`

## 0.6.2
- **修复导入会话打不开**：导入时写入受保护的 `system/message` surface 头（v4 格式要求），避免恢复后日志非法
- 新增 `tools/repair-system-head.mjs`：修复历史坏会话（插入系统头 + 重编号 + 正确帧布局 + 官方校验）
- 无模板时退回最小系统提示，保证结构合法

## 0.6.1
- 预览面板：当选中的导入会话在客户端会话列表里缺 `cwd` 时给出黄色提示（内置「Workspace files」会因此打不开，刷新页面可恢复）

## 0.6.0
- 项目级批量导入（`/api/foreign/import-project` 后台任务 + 进度轮询）
- 项目维护接口：`/workspaces`、`/workspace/rename`、`/workspace/attach`、`/workspace/delete`
- 修复：项目标题误用对话标题；cwd 尾斜杠导致项目分叉；重复导入无去重；导入后未挂到项目

## 0.5.0
- `normalizeCwd()`（去尾斜杠、必须绝对路径、自动建目录）
- 手动导入去重表 `imported-manual.json`
- 导入后 `attachSession` 到项目

## 0.4.x
- 子代理挂到父会话下折叠
- 可配置自动导入规则（面板内编辑，落盘 `auto.json`）
- 项目分组 UI：吸顶、折叠、计数、混合 Agent 标记

## 0.3.0
- 会话类型识别（main / sub / fork / unknown）与来源（exec 等）
- 类型/时间筛选、`NEW` 徽标、自动刷新

## 0.2.0
- 新增 Claude Code、Codex 适配器；`全部 Agents` 视图
- 修复导入不落盘（先取持久化写句柄再发布会话）

## 0.1.x
- Kimi Code 适配器、面板 UI、导入执行器、离线自测
