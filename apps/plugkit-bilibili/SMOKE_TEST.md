# PlugKit 升级冒烟

在仓库根目录执行 `node --test scripts/reliability.test.mjs`（Node.js 22.15+）。Chrome/Chromium 中以独立测试配置加载 B 站插件和 Manager 各自的 `.output/chrome-mv3`。

1. 打开任一普通视频。关闭并重新开启「页面净化」「精确统计数字」「弹幕管理」和「下载视频」。确认广告元素、数字、弹幕样式和下载按钮随设置恢复或重新应用。随后站内切换视频和分 P，确认按钮不重复并且元数据属于当前视频。
2. 设置固定倍速与记忆进度。在新视频上验证倍速生效，播放超过 30 秒且距结束超过 60 秒后重新打开，确认进度恢复。对没有保存记录的新视频确认也能写入进度。输入框内按已配置快捷键时，确认页面功能不响应。
3. 在 B 站扩展的 Service Worker 控制台运行 `chrome.declarativeNetRequest.getDynamicRules()`。启用下载，保存包含媒体子域的例外列表，确认允许规则 ID 为 10000、Referer 规则 ID 为 10001。使用 `chrome.declarativeNetRequest.testMatchOutcome()` 比较真实子域、相似域名以及仅路径包含 PCDN 域名的地址。观察两次小流量访问间让 Worker 自然休眠，确认旧计数保持；清零后等待一轮页面上报，清零前的计数不应回涨。
4. 在 Manager 设置中选择 B 站插件。未授权时，日志页应提示授权；把 Manager 扩展 ID 保存到 B 站插件的「管理器日志访问」后，刷新并清空日志；确认显示后台应答。撤销授权后再试，应再次显示明确提示。
5. 在独立浏览器配置打开 B 站直播间，切换「阻止直播 WebRTC 上传」，检查播放、网络请求和上传统计。验证已登录签到和真实媒体下载需使用普通账号和允许下载的样例视频。
6. Firefox 用 WXT 生成的 Firefox 构建目录加载临时附加组件。在对应运行环境分别复验规则、设置、日志和直播功能。

更新验证：同时从 B 站弹窗和设置页修改两个不同的设置，两个值都应保留。清空日志后等待下一次日志落库，清空时仍排队的旧日志不应重新出现。

常规统计走后台串行写入。后台写入失败时，PCDN 批次可借助 `storage.session` 跨 Worker 休眠恢复。如果浏览器完全退出或两个存储区域同时不可写，尚未落库的批次仍可能丢失。

实现时参考了 WXT 的内容脚本失效事件与站内导航、Bilibili-Evolved 的可订阅设置和组件生命周期、BewlyCat 的播放器快捷键设置，以及 Sidekick 的独立功能开关。[WXT](https://wxt.dev/guide/essentials/content-scripts.html) · [Bilibili-Evolved](https://github.com/the1812/Bilibili-Evolved/blob/master/CONTRIBUTING.md) · [BewlyCat](https://github.com/keleus/BewlyCat) · [Sidekick](https://github.com/cyberhirsch/Sidekick)
