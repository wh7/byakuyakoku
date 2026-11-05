# 白夜国书签

页面：<https://wh7.github.io/byakuyakoku/>

GitHub Pages 从 `master` 根目录发布。打开后在浏览器里查询书签，不需要服务器。

## 文件

- `index.html`、`app.js`：浅色界面。搜索、分类、账号、标签、排序和分页都在本地 SQL 里完成。
- `bookmarks.db`：SQLite 数据库，每条含 `u` `c` `d` `t` `s` `a` `an` `tx` `m` `tg` `tg_url`，另有标签表。
- `vendor/sql.js/`：随仓库提供的 [sql.js](https://github.com/sql-js/sql.js)（`sql-wasm.js` + `sql-wasm.wasm`），不依赖 CDN。

首屏只加载页面脚本。书签不打进一个巨大的 `data.js`。

## 预览

选中 X 帖子后立刻用缓存的正文和图片画成推文卡片（图片直接显示）。媒体地址里的 `name=small` 会换成 `name=large`，点击打开 `name=orig`。同时尝试 Twitter 官方 embed；加载失败时卡片仍在。

Reddit 帖子（`reddit.com` / `redd.it` 的 comments 链接）画成帖子卡片：版块、标题、作者、时间和正文，有图就直接显示，按钮是「在 Reddit 打开」。同时尝试 `embed.reddit.com`；打不开时卡片仍在。没有抓到正文或图片的条目仍用已有摘要。

宽屏（约 900px 起）列表和预览并排。更窄时只显示列表，点开后预览铺满屏幕，用「返回」、Escape 或向右滑动关掉，列表停在原来的滚动位置。

## 分页和地址

页码框输入数字后回车，或点「跳转」。超出范围会夹到第一页或最后一页。地址栏保存 `p`（页）、`q`（搜索）、`c`（分类）、`a`（账号）、`tag`（标签）、`sort`（排序）和 `id`（当前选中）。翻页用 `pushState`，搜索和筛选用 `replaceState`。刷新或后退会回到同一视图。

## 本机隐藏

点「多选」后可以勾选、「本页全选」和「批量删除」。删除前会确认。被删的 id 记在这个浏览器的 localStorage 里，查询时排除，刷新后仍然不显示。不会改服务器上的 `bookmarks.db`，也不会同步到别的浏览器。有隐藏项时可以「导出已隐藏」。

## Telegram 原消息

勾选「显示 Telegram 原消息」后，库里有 `tg_url` 的条目会多一个次要链接「Telegram 原消息」。偏好记在 localStorage。链接来自频道 `-1002255873470`，形式是 `https://t.me/c/2255873470/<message_id>`，多个 id 时用最后一个。

这次能对上的是导出里带 `msg#` 的 3195 条（主要是 X）。另外 686 条在现有导出里没有 message id，`tg_url` 为空，开关打开也不会显示链接。若 `data.js` 的条目自带 `message_ids`，重建时会写入：

```bash
node scripts/build_db.mjs /path/to/data.js
node scripts/apply_tg_urls.mjs notes.md
```

`apply_tg_urls.mjs` 也可从带 `msg#` 的笔记或带 `message_ids` 的 `data.js` 补进现有库，不会编造缺失的 id。

## 补全 Reddit 元数据

```bash
node scripts/enrich_reddit.mjs
```

脚本读现有 `bookmarks.db`，向 Arctic Shift 按帖子 id 批量要公开存档（标题、selftext、图片地址），存档没有的再用 Reddit oEmbed 补标题和作者。请求被限速就等待后重试，失败的条目跳过，不编造正文。非 Reddit 行不会改。

官方 sql.js 1.15.2 的 wasm 带 JSON 和 FTS3，没有编译 FTS5。大约 3881 条用 `LIKE` 做子串搜索（含中文）。

图片来自 `pbs.twimg.com`，对方若拒绝热链，格子里会是空图，正文仍在。

## 本地打开

```bash
python3 -m http.server 8765
```

访问 <http://127.0.0.1:8765/> 。不要用 `file://`，否则浏览器读不了 wasm 和数据库。

## 重建数据库

```bash
node scripts/build_db.mjs /path/to/data.js
```

`data.js` 格式为 `window.BOOKMARKS={...};`。脚本会逐条核对字段后再写出 `bookmarks.db`。
