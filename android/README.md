# Flow 安卓版

[下载 Android v0.1.0](https://github.com/rainhuang0220/Flow/releases/download/v0.1.0/Flow-Android-0.1.0.apk) · [SHA-256](https://github.com/rainhuang0220/Flow/releases/download/v0.1.0/Flow-Android-0.1.0.apk.sha256) · [全部客户端](https://flow.plainlist.space/?install=1)

支持 Android 10 及以上，安装序号为 8（`versionCode`）。沿用原包名 `space.plainlist.flow` 和签名，可直接覆盖升级。

## 安装和升级

1. 直接覆盖旧测试包。从网页封装版升级后，在底部「我的」中登录原账号。请勿卸载旧包或清除应用数据。
2. 需要旧记录时，在「我的」中分别进入「本机逐字稿」和「本机随记」，点「导入旧版…」。只读取同一账号的旧资料，导入后原件仍保留。可通过系统文件选择器导出。
3. 加入会议默认静音。开麦时允许录音，允许通知后可从通知栏返回会议、静音或离开。共享屏幕每次都需要系统授权。为避免把私人内容分享出去，请优先选择单个应用。
4. 首页直接输入 9 位会议号，或点输入框右侧的剪贴板图标粘贴邀请。切换底部标签会保留未提交的会议号。需要密码时按提示输入。也可以从其他应用分享会议邀请到 Flow，或长按启动图标加入或发起会议。
5. 轻点共享画面进入横屏全屏，轻点再次显示控件。系统返回键先退出全屏，保留会议。

## 手机操作

- 首页直接调节默认静音和扬声器，登录入口在底部「我的」。会议号每三位一组，短线表示待填写的位置。可以长按输入框粘贴邀请，或将光标移到要修改的数字。横屏宽度足够时，加入和发起、预约会议并排显示。
- 「好友」可以在本地搜索通讯录。未匹配时点「按完整用户名查找」再向服务器查询。
- 会中用「已静音」「已开麦」区分麦克风状态。检测到声音时，头像外圈和「发言中」标记会亮起。

## 实现

- Android View 负责全部页面、底部操作面板、白板与编辑器。只有手动导入旧数据时才使用禁止联网的隐藏 WebView 读取原有 IndexedDB。构建时不打包网站。
- OkHttp 连接 https://flow.plainlist.space 的控制接口和 SFU 信令。WebRTC Android 直接采集与播放语音，MediaProjection 发送屏幕，SurfaceViewRenderer 渲染远端共享。旋转时保留会议连接。通话期间运行前台服务，离会释放媒体、音频焦点和唤醒锁。
- SenseVoice、OPUS-MT 和 ONNX Runtime 随 APK 安装，首次启用时按需解压到应用缓存。语言识别和双向翻译在设备端完成。登录和参会需要联网。主持人转录按服务端授权保存文字，个人字幕不写入逐字稿。
- 会议记录、好友和邀请使用原有服务。个人随记和逐字稿按账号保存在应用私有目录。逐字稿可导出 TXT 或 JSON，随记使用 Markdown。
- Android 10、11 通过系统音频路由选择耳机。Android 12 及以上可在会议「音频」中指定通信设备。来电或耳机断开后检查输出设备，恢复时请手动开麦。

## 构建与验证

准备 JDK 17、Android SDK Platform 35、Build Tools 35.0.0、Python 3.10+、curl、unzip 和 shasum。设置 ANDROID_HOME、JAVA_HOME、FLOW_KEYSTORE 和 FLOW_KS_PASS_FILE。使用仓库外的单条目签名库和独立密码文件，密钥和库密码应一致。升级必须保留签名并递增清单中的 versionCode。

```sh
bash android/build.sh /absolute/output/Flow-Android-0.1.0.apk
bash android/tests/run.sh
```

首次构建下载并核对 Maven 依赖及模型摘要。可用 FLOW_ANDROID_CACHE 和 FLOW_MODEL_CACHE 指定缓存目录。若已有 frontend/public/captions-v1，构建会核对并复用这些文件。无需启动网页开发服务器。

仅限独立模拟器使用 FLOW_DEBUG=1。调试构建可额外设置 FLOW_SKIP_MODELS=1 省略模型，此时不能测试字幕。完整调试包可将 16 kHz 单声道有符号小端 PCM 放到应用缓存的 fixture.pcm，在启动时传入 captionTest 布尔值，查看 CaptionSmoke 日志。发布构建不含测试类。

发布前按原签名覆盖安装，核对首次安装时间、签名及安装序号。测试登录、带密码会议、拒绝麦克风权限后收听、开麦与静音、横屏、切后台、重连、屏幕共享和结束会议。实体耳机、弱网、耗电及不同厂商的后台策略需在对应设备上检查。
