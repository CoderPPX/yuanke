<div align="center">

# 源课（YuanKe）

**上海交通大学开源跨平台选课与排课工作台**  
本地周课表排课 · 空闲时段挑通识 · 海选核对与抢选清单 · 纯 BYOK 口碑趋势

[![Release](https://img.shields.io/github/v/release/onlielll/yuanke?label=Release&color=b81d33)](https://github.com/onlielll/yuanke/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-46547c.svg)](LICENSE)
[![Web App](https://img.shields.io/badge/Web-%E7%BD%91%E9%A1%B5%E6%8E%92%E8%AF%BE-2b6b5d.svg)](https://yuanke-4qi.pages.dev)
[![Stack](https://img.shields.io/badge/Tauri%202-React%2019%20%2B%20Rust-5b6378.svg)](#architecture--privacy)

[**官网主页**](https://yuanke-app.xyz) · [**打开网页版**](https://yuanke-4qi.pages.dev) · [**下载客户端**](https://github.com/onlielll/yuanke/releases/latest) · [**提交反馈**](https://github.com/onlielll/yuanke/issues)

<br />

<img src="docs/demos/landing-preview.gif" alt="YuanKe Preview" width="880" />

</div>

---

## Highlights

- **专业导入与多时段课表** — 按学期与专业载入公开开课目录，多时段课程直接铺在周课表上，悬浮聚光灯联动全周时段，精确到周次的位掩码冲突检测（单双周共存无误报）。
- **空白时段找通识 / 体育** — 点击课表任意空闲格，反向筛选当学期不撞课的通识核心、公选与体育课；支持「智能排课」按早八、空闲半天、连堂等偏好生成无冲突组合。
- **海选核对与抢选清单** — 支持海选前留档、粘贴教务课号/教学班号快速核对海选结果、落选一键回流抢选清单；抢选清单支持拖动排 1/2/3 顺位并与周课表双向联动。
- **全校开课检索与社区口碑（BYOK）** — 检索页实时标出与当前课表冲突的班次并一步选定；按需填入个人选课社区只读 API Key 后，即可查看同课教师对比、历年均分趋势与学生评价。
- **离线导出与跨端流转** — 支持高清课表 PNG、9:19.5 手机锁屏壁纸 PNG、含单双周的 `.ics` 校历日历与纯本地 `.xlsx`；跨端使用 `YKS1:` 迁移完整方案，搭子拼课表使用 `YK1:` 查找共同空闲时段。

<details>
<summary><strong>界面预览（点击展开）</strong></summary>

<br />

| 按专业载入与排课 | 空闲时段筛通识 |
| :---: | :---: |
| <img src="docs/demos/import-by-major.gif" alt="按专业载入与智能排课" width="430" /> | <img src="docs/demos/free-slot-gened.gif" alt="空闲时段不撞课筛通识" width="430" /> |

| 全校检索与教师对比 | 移动端适配 |
| :---: | :---: |
| <img src="docs/demos/compare-teachers.gif" alt="全校开课检索与同课老师对比" width="430" /> | <img src="docs/demos/mobile-view.gif" alt="移动端课表适配" width="210" /> |

</details>

---

## Quick Start

- **网页版（推荐，免安装）**：直接访问 [yuanke-4qi.pages.dev](https://yuanke-4qi.pages.dev)，无需登录或配置 Key 即可完成全部排课与导出。
- **桌面客户端**：前往 [GitHub Releases](https://github.com/onlielll/yuanke/releases/latest) 下载对应安装包：
  - **macOS (Apple Silicon / M1–M4)**：`*aarch64.dmg`
  - **macOS (Intel)**：`*x64.dmg`
  - **Windows (x64)**：`*x64-setup.exe`

> [!TIP]
> **macOS 首次打开提示「已损坏」或「无法验证开发者」**  
> 本项目为个人开源软件，未购买 Apple 开发者年度签名。将「源课」拖入「应用程序」后，打开终端执行一次即可正常启动：
> ```bash
> xattr -cr /Applications/源课.app
> ```

---

## Web vs Desktop

| 能力 | Web 网页版 | Desktop 客户端（macOS / Windows） |
| :--- | :---: | :---: |
| 按专业载入、选课引导、智能排课、全校检索 | 支持 | 支持 |
| 空白时段筛通识与体育、抢选清单、海选核对 | 支持 | 支持 |
| 高清课表 PNG、手机壁纸 PNG、`.ics` 日历 | 支持 | 支持 |
| 纯本地 `.xlsx` 表格导出 | 支持 | 支持 |
| `YKS1:` 完整方案迁移、`YK1:` 搭子拼课表 | 支持 | 支持 |
| 社区评分与评价（BYOK） | 无状态 HTTPS 代理转发 | 本机直连 |
| 本地存储与凭据 | IndexedDB + `localStorage` | SQLite（离线可用）+ 系统钥匙串 / 凭据管理器 |
| 教务系统（JWC）原生只读窗口导入课号 | 手动粘贴课号 | 支持 |

---

## Architecture & Privacy

源课坚持 **Local-First** 与 **纯 BYOK（Bring Your Own Key）** 原则：排课数据仅存于用户本地，服务端零账号、零社区内容存储。

```mermaid
flowchart LR
  subgraph Client["客户端（Local-First）"]
    Web["Web App<br/>React 19 + IndexedDB"]
    Desktop["Desktop App<br/>Tauri 2 + Rust + SQLite"]
  end

  subgraph Public["公开开课目录"]
    Catalog["Course+ 公开快照<br/>Cloudflare Pages / Worker KV"]
  end

  subgraph Community["选课社区（BYOK · 个人只读 Key）"]
    Proxy["无状态只读代理<br/>api.yuanke-app.xyz（no-store）"]
    JCourse["course.sjtu.plus"]
  end

  Web --> Catalog
  Desktop --> Catalog
  Web -- "X-Jcourse-Key (HTTPS)" --> Proxy --> JCourse
  Desktop -- "本机直连（钥匙串）" --> JCourse
```

- **不碰教务密码**：不索取、不保存 jAccount 账号或密码，不提供自动抢课或代提交；正式选课均由学生在交大教务系统亲自完成。
- **零社区内容落盘**：Cloudflare Worker、KV 与国内代理仅转发请求，`Cache-Control: no-store`，不缓存、不复制任何评分或评价，不内置共享 Key。
- **礼貌限流**：上游只读请求带队列节流（`429` 遵守 `Retry-After` 退避，`403` 立即停止），避免给选课社区造成额外负载。

---

## Project Layout

```text
.
├── src/                  # React 19 + TypeScript + Tailwind v4 双端共用前端
│   ├── components/       # 周课表、抢选清单、海选核对、选课助手、导出与趋势图
│   ├── pages/            # 课表、全校检索、意向星标、偏好设置
│   └── lib/              # 位掩码排课引擎、解析器、导出器与 web/ 模块化存储层
├── src-tauri/            # Tauri 2 Rust 后端（SQLite、系统钥匙串、原生导出、自动更新）
├── worker/               # Cloudflare Worker（公开开课目录缓存 + 无状态社区透传）
├── server/               # 静态官网（yuanke-app.xyz）与零依赖国内无状态 Node 代理
└── scripts/              # 目录快照构建脚本、单元测试与属性回归测试套件
```

---

## Development & Testing

环境要求：**Node.js 22.18+**、`pnpm`；桌面端开发另需 Rust stable 工具链。

```bash
pnpm install

# 启动开发预览（Web / Desktop）
pnpm dev
pnpm tauri dev

# 生产构建
pnpm build
pnpm tauri build

# 运行全量测试（前端单元测试 + 属性回归测试 + 代理集成测试 + Rust 后端测试）
node --test scripts/*.test.mjs server/review-proxy-properties.test.mjs
node --test server/review-proxy.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml
```

自托管部署说明见 [worker/README.md](worker/README.md)、[server/README.md](server/README.md) 与 [scripts/README.md](scripts/README.md)。

---

## License & Disclaimer

- 本项目基于 [MIT License](LICENSE) 开源，为个人非商业项目，与上海交通大学无任何隶属关系。
- 开课目录来源于公开的 Course+ 数据，课程评价通过用户个人只读 Key 实时读取自 [course.sjtu.plus](https://course.sjtu.plus)；项目与 `SJTU-jCourse/next`（AGPL-3.0）无代码耦合。
- 第三方开源组件致谢见 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。
