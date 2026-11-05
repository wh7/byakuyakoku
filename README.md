# 白夜国书签

页面：<https://wh7.github.io/byakuyakoku/>

GitHub Pages 从 `master` 根目录发布。打开后在浏览器里查询书签，不需要服务器。

## 文件

- `index.html`、`app.js`：浅色界面。宽屏是左侧书签列表加中间本页卡片；窄屏仍是列表或全屏卡片，用「返回」回来。西文和 `' " ’ ”` 用单独的拉丁字体（`unicode-range`），中文仍走苹方、思源、微软雅黑这一路，避免英文里的撇号被画成中文引号。
- `data/bookmarks.jsonl`：书签的源数据，一行一个对象，`id` 稳定不重排。字段有 `url`、`category`、`domain`、`saved_at`、`title`、`account`、`account_name`、`text`、`media`、`tags`、`tg_url`。
- `bookmarks.db`：由 JSONL 生成的 SQLite，给页面做本地查询。列仍是 `u` `c` `d` `t` `s` `a` `an` `tx` `m` `tg` `tg_url`，另有标签表。
- `media/`：构建时镜像的缩略图，文件名是内容哈希。页面优先用这些站内地址。
- `vendor/sql.js/`：随仓库提供的 [sql.js](https://github.com/sql-js/sql.js)。`vendor/db_build.js` 是浏览器和 Node 共用的建库代码。

## 布局

宽屏（约 900px 起）左边是窄列表，每条一行：分类、标题、账号或域名、日期。右边是当前页的卡片，上下排开，不是单条预览。列表和卡片各有一个滚动区域。顶栏（搜索、分类、Telegram 开关）不跟卡片一起滚走；账号和标签默认折起来，展开后换行，不再各做一个滚动盒子。

更窄时只显示列表。点一条后，本页卡片铺满屏幕，用「返回」、Escape 或向右滑动关掉，列表停在原来的位置。

桌面滚动区域是两个：左列表、右卡片。顶栏只在展开的筛选高过屏幕约一半时才会自己滚。

## 分页和地址

每页 40 条。页码框输入数字后回车，或点「跳转」。超出范围会夹到第一页或最后一页。地址栏保存 `p`（页）、`q`（搜索）、`c`（分类）、`a`（账号）、`tag`（标签）、`sort`（排序）和 `id`（当前选中）。翻页用 `pushState`，搜索和筛选用 `replaceState`。刷新或后退会回到同一视图。

## 卡片

X 和 Reddit 用缓存的正文和图片画卡片。图片先请求 `media/` 里的副本；失败再试原来的地址，Twitter 再试 `name=small` 和 `name=large`。全部失败才显示「图片未显示」。点击图片打开原图地址。官方嵌入只挂在当前选中的那一条上，打不开时卡片仍在。

YouTube（含 `youtu.be`、Shorts、直播）画视频卡片。标题用保存的文字；封面优先用 `media/` 里的镜像，没有就按视频 id 请求 `i.ytimg.com` 的缩略图。点封面或「在 YouTube 打开」到原视频，不为每一条加载播放器。哔哩哔哩、TikTok 等同属视频分类，没有封面时只显示标题、链接和打开按钮。

GitHub 按链接显示 `owner/repo`，以及 Issue、Pull request、Discussion、提交、文件路径这类提示。说明文字用保存的标题，并去掉页面标题里重复的仓库名。

文章和其他链接显示分类、域名、标题和打开按钮。有 `text` 且和标题不同时多一段摘录，有 `media` 时显示图片。

勾选「显示 Telegram 原消息」后，有 `tg_url` 的条目只在中间的完整卡片上多一个链接。左边列表和窄屏列表都不放这个链接。偏好记在 localStorage。

## 本机隐藏和管理员

未登录时，点「多选」后可以勾选、「本页全选」和「本机隐藏」。删除前会确认。被删的 id 记在这个浏览器的 localStorage 里，不会改仓库。「恢复本机隐藏」会清掉这份列表。「导出已隐藏」下载 id 列表。

管理员用 GitHub 细粒度 PAT 登录，而且必须是 `wh7/byakuyakoku` 的所有者，Contents 为 Read and write：

1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens。
2. Resource owner 选仓库所有者，仓库只勾选 byakuyakoku。
3. Repository permissions → Contents → Read and write。
4. 把令牌粘贴到页面的「管理员」。令牌只存在这个浏览器的 `localStorage`（键 `byaku.pat`），退出登录会删掉。不要提交到 git，也不要发给别人。不用时在 GitHub 上撤销。

登录后「从仓库删除」会改 `data/bookmarks.jsonl` 和重新生成的 `bookmarks.db`，确认后用 Git Data API 提交到 `master`，并给出提交链接。已删的原文行会留在本机（`byaku.trash`），可以用「恢复到仓库」再提交回去。登录期间不加载 Twitter 官方嵌入脚本，避免第三方脚本读到令牌。

OAuth App 可以以后再加，不挡这次使用。

## 图片镜像

Firefox 的增强型跟踪保护会拦截页面上的 `pbs.twimg.com`。`referrerpolicy=no-referrer` 不够。构建时把缩略图抓进 `media/`：

```bash
node scripts/mirror_media.mjs
node scripts/build_db.mjs
```

Twitter 媒体用 `name=small`。大约 64KB 以下的文件原样保存，更大的缩到最长边 640px（仍太大就再缩小）的 JPEG。下载失败或不是图片的条目保持原链接，不编造图片。脚本可以重跑，已经存在的 `media/` 文件会跳过。

## 重建数据库

```bash
node scripts/export_jsonl.mjs
node scripts/build_db.mjs
node scripts/build_db.mjs /path/to/data.js
```

`export_jsonl.mjs` 把现有 `bookmarks.db` 写成 JSONL。`build_db.mjs` 默认读 `data/bookmarks.jsonl`。旧的 `data.js`（`window.BOOKMARKS={...}`）仍然可以传入。

`apply_tg_urls.mjs` 和 `enrich_reddit.mjs` 改完数据库后会把 JSONL 一起写回，避免下次建库把改动盖掉。

```bash
node scripts/apply_tg_urls.mjs notes.md
node scripts/enrich_reddit.mjs
```

官方 sql.js 没有 FTS5。搜索用 `LIKE`。

## 本地打开

```bash
python3 -m http.server 8765
```

访问 <http://127.0.0.1:8765/> 。不要用 `file://`，否则浏览器读不了 wasm 和数据库。
