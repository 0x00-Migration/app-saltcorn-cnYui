# Saltcorn for Dopame OS

在桌面上用 Saltcorn 创建表、表单和页面。应用在本机保存数据，首次打开时由使用者自行设置管理员。

## 原项目

[Saltcorn](https://github.com/saltcorn/saltcorn) 使用 MIT 许可证。构建从上游的 Linux amd64 发行镜像 `saltcorn/saltcorn:1.6.4` 提取 CLI、服务器、界面以及依赖。镜像摘要固定在 [构建脚本](scripts/package-runtime.sh)。上游署名见 [LICENSE](LICENSE)。

## 安装与打开

从本仓库 Actions 的成功运行下载 `package-<提交 SHA>`，解压后，用文件管理器把包含 `package.json` 和 `backend/` 的目录放到当前用户的 `~/.local/share/acde/packages/saltcorn/`。完成后，该目录下应直接看到 `package.json`。打开 Saltcorn，等待本地数据库初始化。第一次打开出现 **Create first user** 时，选择语言、填写邮箱和密码。第二次打开沿用原来的账户和数据。

## 改了什么

acdev 1.2.3 从 `server.ts` 启动 Bun 后端。发行包通过 `backend.files` 携带压缩后的 Linux 运行时。第一次使用验证 SHA-256 后解压。上游 CLI 与内置插件使用原来的 Node 包名查找彼此。`@saltcorn/base-plugin` 和 `@saltcorn/sbadmin2` 从包内目录加载，启用 airgap 配置。公网插件市场和运行时下载安装第三方插件不在此版本的支持范围。

在采用 Nix 的 Dopame 桌面上，数据库和服务套接字保存在该应用独占的持久化目录中。首次启动时，随包的 [PatchELF 0.18.0](https://github.com/NixOS/patchelf/tree/0.18.0) 将私有运行时中的可执行文件适配到系统 glibc 加载器。其许可证随包提供，见 [PATCHELF-COPYING](third-party/PATCHELF-COPYING)。

在 12 月 4 日的 x86-64 镜像上，创建管理员和数据表，退出桌面再登录，原有账户和表仍然可用。


## 服务

PostgreSQL 16 使用应用私有目录中的 `.s.PGSQL.5432`，Saltcorn HTTP 和实时通信使用 `saltcorn.sock`。应用窗口通过 acdev 的 Bun 后端访问这些服务。数据库、上传文件和随机生成的会话密钥位于 `ACDE_APP_DATA`。多个窗口共享同一套后台服务。Dopame 窗口中的内部链接和表单沿用上游 URL、CSRF 和会话，通过同一后端完成导航。安装包已带数据库和 Node，无需现场安装服务。

## 核心功能怎么验

1. 首次打开，创建管理员。进入管理主页后，打开 **Tables**，创建名为 `Notebook` 的表。
2. 在表里建立两个字段，例如文本 `title` 和整数 `count`。回到表结构核对字段名称和类型。
3. 在 **Views** 中建立 `Entries`，选择 `Notebook` 和 **List**，加入两个字段。再建立 `NewEntry`，选择 **Edit**，将两个输入框和 **Save** 动作放入布局并保存。
4. 在 **Pages** 中新建 `Desk`，将 `NewEntry` 和 `Entries` 放在同一页。打开该页，录入标题和数量，保存后重新查看该页。列表应显示刚刚添加的记录。
5. 关闭所有 Saltcorn 窗口后重新打开。登录原账户，访问原页面，再录入第二条。核对两条记录。

GitHub Actions 从已构建的包启动真实数据库及 Saltcorn，通过带 CSRF 令牌的上游表单执行上述数据流程。测试入口见 [scripts/smoke.py](scripts/smoke.py)。

## 新功能与总管

### 新增功能（4 项）

1. **快捷建表与字段向导**：登录后台后，右下角 Dopame 工具栏提供 **快捷建表** 按钮，可在一张面板内填写表名及多行 `字段名:类型`（如 `title:String`、`count:Integer`），自动连续完成 Saltcorn 建表与逐个添加字段并跳转至新表结构页。
2. **一键生成「录入 + 列表」组合工作台**：在任意表结构或数据列表页点击右下角 **生成工作台**，自动基于该表当前自定义字段创建 `List` 视图、`Edit` 视图（含 Save 动作）及组合 `Page`，并直接打开该组合页。
3. **数据表一键导出 CSV**：在表结构或列表页点击右下角 **导出 CSV**，调用 Saltcorn 数据导出并下载标准 `.csv` 文件。
4. **原生新窗口打开当前页面**：点击右下角 **新窗口打开**（调用 `acde:open` 携带 `open-path` 请求），可在第二个 Dopame 原生窗口打开当前页面，方便对照管理后台与前台页面。

### 总管可操作与声明的 Actions

启动状态使用 `role="status"`，管理员、表/视图/页面表单以及 Dopame 工具栏均保留可读名称与无障碍角色。同时在 `acde.config.jsonc` 声明了 6 个供总管直接调用的 `actions`（启动页即刻注册、冷启动自动等待就绪并回报进度，全部通过 Saltcorn 原生 CSRF 与会话机制执行）：

- `list_tables`（只读）：列出当前 Saltcorn 所有数据表及其 ID 和路径。
- `create_table`：创建数据表并可一次性批量添加字段，随后跳转到新表页（`name`、可选 `fields`）。
- `add_field`：向指定表添加带类型字段（`tableId` 或 `tableName`、`name`、`type`、可选 `required`）。
- `create_crud_page`：为指定数据表自动创建 List 视图、Edit 视图及组合 Page 并打开（`tableName` 及可选视图/页面名）。
- `submit_view_record`：携带 CSRF 令牌向指定 Edit 视图提交一条新记录并刷新确认（`viewName`、`fields`、可选 `refreshPath`）。
- `export_table_csv`（只读）：导出指定数据表的 CSV 文本与行数（`tableName`）。

验证方式：在已登录管理员会话中运行 `acdev action saltcorn create_table '{"name":"Demo","fields":[{"name":"title","type":"String"},{"name":"count","type":"Integer"}]}'`、`acdev action saltcorn create_crud_page '{"tableName":"Demo"}'`、`acdev action saltcorn submit_view_record '{"viewName":"NewDemo","fields":{"title":"Item 1","count":5},"refreshPath":"/page/DemoDesk"}'`、`acdev action saltcorn export_table_csv '{"tableName":"Demo"}'`。

## 开发与 AI 工具

在 Linux x86-64 构建机上准备 Docker、Bun 和 acdev 1.2.3，运行 `bun install --frozen-lockfile`、`bash scripts/package-runtime.sh`、`acdev check --platform linux` 和 `acdev build`。从工程根目录运行 `bash scripts/test-package.sh` 可用临时用户目录测试。迁移与测试使用了 OpenAI Codex。
