# Flow 客户端实体设备验收手册

本手册供持有 **macOS / Windows / Android 实体设备** 的验收人逐项执行。
iPhone 无实体设备，单列「兼容性证据」一节，**以 WebKit 引擎构建 + 标准文档推演为依据，不冒充实体测试**。

自动化矩阵（`frontend/test/xplat`）已覆盖 Chromium 与 WebKit 引擎层的媒体、布局与专项门禁；
本手册补充自动化无法替代的部分：**真实操作系统权限弹窗、真实扬声器/麦克风硬件、真实触控手感、
真实前后台切换与锁屏、真实网络切换**。两者互补，不互相冒充。

---

## 0. 通用前置（所有设备共用）

### 0.1 起栈

实体设备走自建 HTTPS，不走 `http://<局域网地址>:3000`，也不把 `sql/init.sql` 导入 `txhy_meeting`。那个脚本是历史库，这一版不读它，也不改它。

```bash
cd deploy
./flow check && ./flow up
./flow ca          # 导出根证书，记下 SHA-256 指纹
./flow lan         # 这台电脑现在的地址
```

手机打开 `./flow status` 打印的 `https://` 地址。**先核验根证书 SHA-256 指纹**（与 `./flow ca` 的输出逐字对照），**确认一致后再安装/信任** `flow-root.crt`——顺序不可颠倒：先安装再对照等于把信任交给了未核验的证书。步骤在 `deploy/README.md`。注册策略见同一篇的 “Who may register”：`closed` 时已有账号仍可登录并入会。

自动化矩阵仍用隔离栈，不占用上面的部署：Spring 8180、SFU 7200、Vite 3100，库 `flow_cross_platform`。见 `frontend/test/xplat/README.md`。

### 0.2 安全上下文（实体手机的第一道坑）

`getUserMedia` / `getDisplayMedia` **只在 HTTPS 或 localhost 下开放**。
开发机本机用 `http://localhost:3000` 是安全上下文，可直接测。
但 **实体手机通过 `http://<开发机LAN-IP>:3000` 访问不是安全上下文**，麦克风会被浏览器整体禁用
（应用会显示「当前页面不是安全上下文」，见 `mediaErrors.js` 的 `insecure-context`）。

实体手机验收必须二选一：

- **局域网 HTTPS**：`npm run dev -- --host`，并为 vite 配置 TLS 证书
  （推荐 `mkcert` 签发开发机 LAN-IP 证书；**先核验该 CA 的 SHA-256 指纹与 mkcert 输出一致，再在手机上安装/信任**）。
- **可信隧道**：用 `cloudflared` / `ngrok` 把 :3000 暴露为公网 HTTPS 域名，手机直接访问该域名。
  隧道方式最省事，且天然满足安全上下文。

> 代理说明：vite 的 `/api`、`/sfu`、`/ws` 代理在 **开发机服务端** 转发到 localhost:8080/7100，
> 手机只需能 reaching 开发机的 :3000（或隧道域名）。但 **WebRTC 媒体是手机 ↔ SFU 直连**，
> SFU 的 ICE candidate 必须是手机可达的地址（同 LAN 的 LAN-IP，或隧道的 UDP 通路）。
> 若媒体连不上而信令正常，优先排查 SFU 的 ICE 可达性，而非前端。

### 0.3 验收记录约定

每项标注：`步骤 → 预期 → 对应自动化门禁/证据`。
自动化证据在 `frontend/test/xplat/evidence/*.json`；矩阵汇总 `matrix.json`。
**自动化通过 ≠ 实体通过**：实体项请如实记录实际观察，失败项回填到 `known-limitations.md`。

---

## 1. macOS · Chrome

| # | 步骤 | 预期 | 对应门禁 |
| --- | --- | --- | --- |
| 1.1 | 打开 localhost:3000，注册/登录，建房并加入 | 进入会中视图，左上 ON AIR 圆点亮、`connState=connected` | media/chromium |
| 1.2 | 首次加入触发麦克风权限弹窗 → 允许 | 本地说话电平柱随声音起伏；无「麦克风权限被拒绝」 | media/chromium |
| 1.3 | 另开一个 Chrome 窗口（或第二台设备）加入同房间，双方说话 | **双方都能听到对方**（声音走每 peer 的 `<audio>` 元件，非视频轨） | media/chromium `audibleA/B` |
| 1.4 | 拒绝麦克风权限后加入 | 显示「麦克风权限被拒绝」+ Chrome 专属指引（锁形图标→网站设置），**不是**笼统「加入会议失败」 | mediaErrors `mic-denied` |
| 1.5 | 点「屏幕共享」选一个窗口 | 本地预览出现（静音防回授）；对端磁贴切入主讲视图、amber「共享中」角标 | gate/share-audio |
| 1.6 | 共享时说话 | 对端 **声音不断档、不双重播放**（音频始终走 audio 元件） | gate/share-audio |
| 1.7 | 停止共享 | 对端磁贴 **立即回到头像 fallback，无定格末帧**；批注退出 | gate/share-stop |
| 1.8 | 共享中点「互动批注」，用鼠标画 | 对端实时看到笔迹；批注层不遮挡控制坞 | gate/touch（触控版） |
| 1.9 | 打开「测试」面板 | 输入设备下拉、电平、扬声器测试可用；诊断面板显示 RTT/丢包/码率/codec | gate/diag-panel |
| 1.10 | 会中拔/插麦克风，或系统切换默认输入 | `devicechange` 触发，设备列表刷新；所选设备失效时给「所选设备不可用」 | gate/device |
| 1.11 | 点「离开」 | 干净退出；后端 recent 清空（keepalive 携带 Authorization） | gate/leave |
| 1.12 | 会中断网 5s 再恢复 | 进入 reconnecting（amber），自动重连恢复 connected，媒体自愈 | gate/reconnect |
| 1.13 | 地址栏安装图标 / 菜单「安装 Flow」 | 可安装为 PWA；独立窗口打开；会中不弹更新横幅 | gate/pwa |
| 1.14 | 共享中点 **浏览器原生停止栏**（Chrome「停止共享」/ Safari 系统停止） | 本地预览消失、对端磁贴回到头像、**不弹摄像头权限请求**、说话声音不断；应用内共享按钮回到未按下态 | gate/share-lifecycle（合成 ended；**原生停止栏须实体确认**） |
| 1.15 | 会中拔掉麦克风（或系统中断采集）→ 点横幅「重试」 | 「麦克风已断开」横幅出现；重试后声音恢复，**对端不出现第二个声音/回声**（单发送轨替换，无重复协商） | gate/mic-retry · gate/device |

**macOS 26 特别注意**：Chrome `--use-fake-device-for-media-stream` 的 **音频** 采集在本机挂死
（video fake 正常）。这是自动化用 WebAudio shim 的原因，**与实体硬件无关**——实体 Chrome 用真实麦克风不受影响。

---

## 2. macOS · Safari

Safari 是 WebKit 引擎。自动化用 **playwright 的 WebKit 引擎构建** 覆盖了媒体与布局（见 §5 诚实边界），
但 **实体 Safari 的权限弹窗、音频路由、自动播放手势** 需在此人工确认。

| # | 步骤 | 预期 | 依据 |
| --- | --- | --- | --- |
| 2.1 | 打开 localhost:3000 加入 | connected；Safari 地址栏左侧出现麦克风权限提示 | webkit 媒体门禁 |
| 2.2 | 允许麦克风，双方说话 | 双方出声。**Safari 对无手势的 `play()` 会拒（NotAllowedError）**：应用登记被挡元件并给「轻触恢复声音」出口 | useMediaPlayback |
| 2.3 | 若声音被挡：轻触页面任意处 | 被挡的音频元件重试播放，声音恢复；`blockedCount` 归零 | gate/autoplay-block（Chromium 模拟）+ useMediaPlayback |
| 2.4 | 切到别的 App 再切回 Safari（前后台） | `visibilitychange→visible` 触发 retryAll，声音自愈 | useMediaPlayback |
| 2.5 | 屏幕共享 | **macOS Safari 支持 getDisplayMedia**（需系统屏幕录制权限）；共享/停止同 Chrome | capabilities `getDisplayMedia` |
| 2.6 | 停止共享 | 对端无定格磁贴 | gate/share-stop |
| 2.7 | 系统「声音」设置切换输出设备 | Safari **不支持 `setSinkId`**，应用内扬声器选择应降级/隐藏，跟随系统输出（见 known-limitations 音频路由） | capabilities `setSinkId=false` |
| 2.8 | 拒绝麦克风 | 显示 Safari 专属指引（地址栏「大小」→网站设置→麦克风） | mediaErrors `MIC_GUIDE.webkit` |
| 2.9 | 锁屏/休眠唤醒后回到会议 | 采集可能被系统中止（AbortError）→「设备启动被系统中止」+ 重试；非静默失败 | mediaErrors `device-aborted` |

---

## 3. Windows · Chrome / Edge

Edge 与 Chrome 同为 Blink 引擎，行为一致；逐项在 **两个浏览器** 各跑一遍。

| # | 步骤 | 预期 | 对应门禁 |
| --- | --- | --- | --- |
| 3.1 | 加入会议，允许麦克风 | connected，本地电平起伏 | media/chromium |
| 3.2 | 双端说话 | 双方出声 | media/chromium |
| 3.3 | Windows「声音设置」切换默认麦克风/扬声器 | `devicechange` 刷新；应用内设备下拉同步 | gate/device |
| 3.4 | 扬声器输出选择（若应用提供） | **Chromium 支持 `setSinkId`**：可把远端声音路由到指定输出设备（当前实现状态见 known-limitations） | capabilities `setSinkId=true` |
| 3.5 | 屏幕共享 + 共享系统音频 | 对端看到画面；若勾选共享音频，对端听到系统声（走 audio 通路） | gate/share-audio |
| 3.6 | 停止共享 | 无定格磁贴 | gate/share-stop |
| 3.7 | 拒绝麦克风 / 拔掉麦克风 | 分别给「权限被拒绝」（Blink 指引：锁形图标）/「找不到麦克风」 | mediaErrors |
| 3.8 | 断网重连、离开、PWA 安装 | 同 macOS Chrome | gate/reconnect · leave · pwa |
| 3.9 | Edge 特有：地址栏「应用」→安装此站点为应用 | 可安装；独立窗口 | gate/pwa |

---

## 4. Android · Chrome

实体 Android 手机，按 §0.2 用 HTTPS/隧道访问。**这是移动端真实交互的主验收场**。

| # | 步骤 | 预期 | 对应门禁 |
| --- | --- | --- | --- |
| 4.1 | 竖屏加入会议 | 布局无横向溢出；控制坞在视口内、贴底；安全区域（刘海/手势条）不被遮挡 | layout/chromium-mobile |
| 4.2 | 控制坞按钮触控 | 每个可见按钮 **≥44×44px**，手指可准确点中 | layout dockTouch |
| 4.3 | 横屏旋转 | 切横屏布局，控制坞/磁贴重排，无溢出、无遮挡 | layout/chromium-landscape |
| 4.4 | 点「参与者/测试」打开抽屉 | 底部抽屉滑出，在视口内；**下拉拖拽可关闭** | gate/diag-mobile · touch |
| 4.5 | 软键盘弹起（输入密码/聊天） | `visualViewport` 收缩 → 密码门/抽屉上移，输入框不被键盘盖住 | useViewport `--kbd` |
| 4.6 | 双端说话 | 双方出声；Android Chrome 对 MediaStream 自动播放较宽松，但仍登记被挡出口 | media/chromium |
| 4.7 | **主动屏幕共享** | **移动浏览器不开放主动共享**：点共享给「此设备不支持屏幕共享」+「你仍可观看他人共享并批注；发起共享请用桌面端」，**不是**静默失败或假装能共享 | capabilities `screenShareBlock='mobile'` · mediaErrors `unsupported` |
| 4.8 | 观看桌面端发起的共享 | 手机能看到共享画面（contain）、amber 角标 | gate/share-audio |
| 4.9 | 在手机上 **触控批注** 他人共享 | 手指画线实时同步到对端；`getCoalescedEvents` 高频采样笔迹平滑；批注层不挡控制坞 | gate/touch |
| 4.10 | 停止共享（桌面端停） | 手机磁贴回到头像，无定格 | gate/share-stop |
| 4.11 | 切到别的 App / 锁屏再回来 | 采集可能中断 → 回到前台 retryAll 自愈；必要时「设备启动被系统中止」+重试 | useMediaPlayback · mediaErrors |
| 4.12 | 移动网络 ↔ WiFi 切换 | 触发重连，媒体自愈 | gate/reconnect |
| 4.13 | Chrome 菜单「添加到主屏幕」 | 可安装 PWA；standalone 打开；会中不弹更新横幅 | gate/pwa |
| 4.14 | 低电量/发热降频 | 渲染不卡死；音频连续；共享画面允许降帧但不定格。**无自动网络选层**（simulcast 选层是手动协议 v1.1，客户端未接自动选层，勿以此验收） | — |

---

## 5. iPhone · Safari 兼容性证据（无实体设备，诚实标注）

**边界声明**：以下结论的依据是 ① playwright 的 **WebKit 引擎构建**（与 Safari 同引擎，但 **不是实体 iOS Safari**）、
② W3C/WHATWG 标准与 Apple 公开文档的行为推演、③ 应用内 **能力探测 + 降级** 的代码路径。
**没有实体 iPhone 测试，不声称实体通过。** 实体 iPhone 验收需由持有设备者按 §5.4 清单补做。

### 5.1 已由 WebKit 引擎构建验证（自动化证据）

| 能力 | 证据 | 说明 |
| --- | --- | --- |
| 加入 + PC connected | `evidence/webkit-media.json` | 真 WebRTC/ICE/DTLS/SFU |
| 双端全双工出声 | `evidence/webkit-media.json` `audibleA/B=true`、inbound 字节增长、outbound>0 | 修复 harness shim 后通过 |
| 布局（desktop/mobile/tablet/landscape） | `evidence/layout-webkit-*.json` | 无溢出、控制坞在视口内、触控目标达标、抽屉开合 |
| 渲染无运行时错误 | layout 门禁 `noErrors` | WebKit 引擎层 |

> WebKit 媒体门禁的关键 harness 事实：playwright WebKit 在 init 后 **替换 `navigator.mediaDevices` 实例**，
> 且其 mock 音频对 **首个加入者** 给静音轨。自动化把音频 shim 装在 **`MediaDevices.prototype`** 上、
> 用 **共享 AudioContext + 首个可信手势 resume** 注入真实音轨。**这是测试装置伪影，不是应用缺陷**，
> 详见 `known-limitations.md` 与 `xplat/README.md`。

### 5.2 由标准/文档推演 + 代码降级覆盖（未实体验证）

| iOS Safari 行为 | 标准/文档依据 | 应用应对（代码路径） |
| --- | --- | --- |
| 无手势 `play()` 被拒（NotAllowedError） | WebKit 自动播放策略：媒体播放需用户手势激活 | `useMediaPlayback` 登记被挡元件 + 全局「轻触恢复声音」+ 手势/回前台重试 |
| AudioContext 无手势启动即 suspended | WebKit 要求手势内 `resume()` | 电平引擎共享 ctx + 首个可信手势 resume（见 xplat shim 同源处理） |
| **iPhone 不开放主动 getDisplayMedia** | iOS Safari（含 CriOS/FxiOS/EdgiOS，均 WebKit）无主动屏幕共享 | `capabilities.screenShareBlock='mobile'` → 共享按钮降级 + 解释文案，仍可观看/批注 |
| iOS 上所有浏览器都是 WebKit 引擎 | Apple App Store 政策（iOS 17.4 前强制；引擎探测按 UA+触点） | `detectEngine` 对 iP(hone\|ad\|od) 一律返回 webkit；`detectPlatform` 用 maxTouchPoints 识别 iPadOS 桌面 UA |
| 100vh 被工具栏遮挡 | iOS Safari 动态工具栏 | `useViewport` 用 visualViewport 实测写 `--vvh`；CSS 优先 100dvh + env(safe-area-inset-*) |
| 软键盘侵占视口 | visualViewport resize/scroll | `--kbd` 键盘侵占高度，密码门/抽屉上移 |
| 不支持 `setSinkId` | WebKit 未实现 HTMLMediaElement.setSinkId | `capabilities.setSinkId=false` → 扬声器选择降级，跟随系统输出 |
| 来电/休眠中断采集 | iOS 中断会话 → track AbortError/ended | `mediaErrors.device-aborted` + 重试；`armMicEndedWatch` 监听 ended |
| 安全上下文要求 | getUserMedia 仅 HTTPS/localhost | `insecure-context` 明确文案，引导改 HTTPS |

### 5.3 已知不确定项（需实体确认）

- **iOS 后台/锁屏后 WebRTC 保活**：iOS 对后台 WebRTC 限制严格，回前台能否自愈需实体确认（应用有 visibilitychange/pageshow 重试，但 iOS 实际行为待验）。
- **PWA standalone 下的媒体权限持久化**：iOS 添加到主屏幕后权限弹窗行为需实体确认。
- **真实 iPhone 扬声器/听筒路由**：`setSinkId` 不可用，声音走系统默认输出（听筒/扬声器/蓝牙），实际切换手感需实体确认。

### 5.4 实体 iPhone 补验清单（供持有设备者执行）

按 §0.2 用 HTTPS/隧道访问，逐项对照 §4 Android 清单（移动共性）+ §2 Safari 清单（WebKit 共性），
**额外重点**：5.3 三个不确定项、主动共享降级文案、触控批注手感、安全区域（刘海/灵动岛/底部手势条）。
结果回填 `known-limitations.md`，**通过前不标注「实体 iPhone 通过」**。

---

## 6. 验收结论模板

```
设备/浏览器：__________  访问方式：localhost / LAN-HTTPS / 隧道
安全上下文：是 / 否
逐项结果：1.x / 2.x / 3.x / 4.x / 5.4  → 通过 / 失败（附观察）
失败项已回填 known-limitations.md：是 / 否
验收人：__________  日期：__________
```