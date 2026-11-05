# 白夜国书签

页面：<https://wh7.github.io/byakuyakoku/>

GitHub Pages 从 `master` 根目录发布。打开后在浏览器里查询书签，不需要服务器。

## 文件

- `index.html`、`app.js`：浅色界面。搜索、分类、账号、标签、排序和分页都在本地 SQL 里完成。
- `bookmarks.db`：SQLite 数据库，每条含 `u` `c` `d` `t` `s` `a` `an` `tx` `m` `tg`，另有标签表。
- `vendor/sql.js/`：随仓库提供的 [sql.js](https://github.com/sql-js/sql.js)（`sql-wasm.js` + `sql-wasm.wasm`），不依赖 CDN。

首屏只加载页面脚本。书签不打进一个巨大的 `data.js`。

## 预览

选中 X 帖子后立刻用缓存的正文和图片画成推文卡片（图片直接显示）。媒体地址里的 `name=small` 会换成 `name=large`，点击打开 `name=orig`。同时尝试 Twitter 官方 embed；加载失败时卡片仍在。其他链接只显示短摘要和「打开链接」。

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
