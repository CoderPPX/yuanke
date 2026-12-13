<div align="center">

# 源课（YuanKe）

面向上海交通大学同学的开源跨平台选课与排课工具，支持 **Web 网页端** 与 **macOS / Windows 桌面端**。

[![Release](https://img.shields.io/github/v/release/onlielll/yuanke?label=Release&color=b81d33)](https://github.com/onlielll/yuanke/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-46547c.svg)](LICENSE)
[![Web App](https://img.shields.io/badge/Web-%E7%BD%91%E9%A1%B5%E6%8E%92%E8%AF%BE-2b6b5d.svg)](https://yuanke-4qi.pages.dev)

[**官网主页**](https://yuanke-app.xyz) · [**直接开始网页排课**](https://yuanke-4qi.pages.dev) · [**下载桌面客户端**](https://github.com/onlielll/yuanke/releases/latest)

<br />

<img src="docs/demos/landing-preview.gif" alt="源课官网与核心能力演示" width="880" />

</div>

---

## 从试排到抢选 · v0.4.5

打开[网页版](https://yuanke-4qi.pages.dev)就能排课，无需登录或填写 Key。也可以在 [Releases](https://github.com/onlielll/yuanke/releases/latest) 下载 macOS（Apple Silicon 或 Intel）或 Windows x64 安装包。

**源课只帮你规划和核对，正式选课仍需在交大教务系统提交。**

### 1. 按专业一键载入，跟着右侧引导选班

选好学期和专业，载入推荐课程。右侧选课引导会把同一门课的多个可选时段铺在周课表上。鼠标悬浮时，聚光灯会突出该班的所有上课时段，方便看清一周上几次、在哪几天上。

冲突检测会核对实际周次，单周和双周可以共用同一时段。想避开早八，可以用「智能排课」生成候选方案，再对比不同安排。

<img src="docs/demos/import-by-major.gif" alt="按专业载入与智能排课" width="880" />

### 2. 从空白时段挑通识与体育课

点击周课表的空白时段，或打开「选课助手」，按时段和校区找不撞课的班次。没有 Key 时，源课根据开课目录里的课程性质、课名、院系和课号近似筛选。连接选课社区后，可以按通识模块精确筛选并参考评分。学分认定请以培养方案为准。

<img src="docs/demos/free-slot-gened.gif" alt="空闲时段不撞课筛通识" width="880" />

### 3. 海选核对与抢选清单

1. 海选前在「海选 · 对比」保存试选方案快照，记下当时选定的班次。
2. 出结果后逐门核对海选结果，把落选课程一键放回抢选清单。
3. 上下拖动班次排好第 1、2、3 顺位。首选和周课表双向联动，改动一处，另一处跟着更新。抢选时一键复制课号，首选满班就看下一顺位。

### 4. 全校开课检索、同课老师对比与评分趋势

在「本学期开课库」按课号、课名、老师或学院搜索。核对老师、时间和教室后，点「加入并选定此班」。同一门课可以直接改选，其他课占用的时段会标出冲突。还没想好跟哪位老师上课，可以点「仅加待选」。

按需连接选课社区后，可以对比同课老师的评分分布、评价人数和历年各学期的评分趋势，阅读评价正文，或导出 AI 选课分析包自行对比。

<img src="docs/demos/compare-teachers.gif" alt="全校开课检索与同课老师对比" width="880" />

### 5. 导出课表、换设备和找搭子

- **图片**可选高清课表 PNG 或手机锁屏壁纸 PNG（9:19.5，1080 × 2340）。壁纸顶部为时钟和日期留白，周末有课时才扩展到周六或周日。
- **日历**按校历生成 `.ics`，保留实际上课周次和单双周。若缺少开学日期，按提示选择第一周的周一。
- **表格**支持网页版与桌面端纯本地生成 `.xlsx`。网页版可以直接导出方案，桌面端需先同步课程数据。
- **换设备**用 `YKS1:` 口令迁移完整方案，包括学期、专业、课号、选班记录和星标。手机浏览器可切换单日和整周视图。
- **搭子拼课表**用 `YK1:` 口令分享上课时段，找出共同空闲时段。只发给愿意分享日程的人。

<img src="docs/demos/mobile-view.gif" alt="移动端课表适配" width="320" />

## 网页版与桌面端对比

| 功能 | 网页版 | 桌面端（macOS / Windows） |
| :--- | :--- | :--- |
| 按专业载入、选课引导、智能排课、全校检索 | 支持 | 支持 |
| 空白时段筛通识与体育、抢选清单、海选核对 | 支持 | 支持 |
| 高清课表 PNG、手机壁纸 PNG、`.ics` 日历 | 支持 | 支持 |
| 本地 `.xlsx` 导出 | 支持 | 支持 |
| `YKS1:` 方案迁移、`YK1:` 搭子拼课表 | 支持 | 支持 |
| 选课社区评分与评价（BYOK） | HTTPS 无状态代理转发 | 本机直连 |
| 个人 Key | 浏览器 localStorage | 系统钥匙串 / 凭据管理器 |
| 方案与目录 | 浏览器本地存储（IndexedDB） | 本机 SQLite，已下载数据可离线查看 |
| 教务系统（JWC）原生窗口只读导入课号 | 可手动粘贴课号 | 支持 |

## 数据来源、隐私与访问频率

- **公开目录**来自 Course+。方案保存在当前设备，清除浏览器站点数据前请先导出方案口令。
- **社区数据只用个人 Key（BYOK）**。在[选课社区](https://course.sjtu.plus/api-key)生成只读 Key，填入「偏好设置」。源课不提供共享 Key，不索取或保存 jAccount 密码。网页端经 HTTPS 的 `X-Jcourse-Key` 请求头传递凭据。桌面端优先使用系统 Keychain 或 Windows 凭据管理器，受限时可回退到本地文件（Unix 权限 `0600`）。
- **服务端不存储或缓存社区评分、评价或 Key**。`/api/jcourse/*` 始终使用 `Cache-Control: no-store`。客户端可在本机缓存查询结果，减少重复请求。导出材料仅供个人选课参考，请勿公开转载他人评价。
- **礼貌访问**。桌面客户端和 Node 代理串行访问社区上游，请求间隔至少 250 毫秒。遇到 `429` 按 `Retry-After` 提示等待，遇到 `403` 停止请求并检查权限。

## 架构与自托管

React、TypeScript 和 Vite 构建两端共用的界面。排课与冲突检测在本机完成。桌面端通过 Tauri 2 调用 Rust 和 SQLite，网页端通过浏览器存储与只读接口工作。

- Cloudflare Pages 托管静态页面，Worker 提供公开目录和社区只读转发。可选 KV 仅用于公开开课目录。参见 [Worker 部署](worker/README.md) 和 [目录快照脚本](scripts/README.md)。
- 正式网页版默认通过 `https://api.yuanke-app.xyz` 读取社区数据，可在偏好设置中更改。自托管可使用[无状态 Node 代理](server/README.md)，配置 HTTPS 并避免记录凭据。

## 本地开发与测试

建议使用 Node.js 22.18+ 和 pnpm，方便直接运行导入 TypeScript 的测试。桌面开发另需 Rust stable，macOS 需 Xcode Command Line Tools，Windows 需 Visual Studio C++ 构建工具与 WebView2。

```bash
pnpm install

# 按平台选择开发服务
pnpm dev
pnpm tauri dev

# 构建网页与桌面安装包
pnpm build
pnpm tauri build

# 前端与代理属性测试、代理集成测试、桌面端测试
node --test scripts/*.test.mjs server/review-proxy-properties.test.mjs
node --test server/review-proxy.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml
```

## 开源协议与说明

本项目基于 [MIT License](LICENSE) 开源，为个人非商业项目，与上海交通大学无隶属关系。

项目与 `SJTU-jCourse/next`（AGPL-3.0）无代码耦合，仅作为公开只读 API 的独立客户端；第三方开源组件致谢见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。
