# Android 内置版

适用于 Android 10 及以上，需要支持 WebAssembly SIMD、模块 Worker 和 DecompressionStream 的新版 Android System WebView。登录、入会和通话仍需连接 https://flow.plainlist.space 。界面、字幕引擎及中英模型随 APK 一起安装，启动时不请求模型。选择功能后才在本机解压并初始化。逐字稿保存在应用数据中，导出时通过系统文件选择器选位置。卸载会丢失未导出的稿件。

## 版本与升级

当前测试包为 `0.1.0-dev`。使用原签名，Android 内部安装序号 `versionCode` 为 3，已安装旧包的用户可直接覆盖升级。安装序号独立于对外版本号。完成本轮用户测试并确认发布后才使用 `0.1.0` 正式版本号和标签。

## 构建

准备 JDK 17、Android SDK Platform 35 和 Build Tools 35.0.0、Node、Python 3.10+、curl。设置 ANDROID_HOME 和 JAVA_HOME，使用仓库外的单条目签名库 FLOW_KEYSTORE 和密码文件 FLOW_KS_PASS_FILE。私钥密码应与签名库一致，后续升级需保留同一签名。发布升级前递增 AndroidManifest.xml 中的 versionCode。

```sh
(cd frontend && npm ci)
bash android/build.sh /absolute/output/Flow.apk
```

模型构建与网页版共用固定版本及校验。可设置 FLOW_MODEL_CACHE 复用构建机缓存。FLOW_DEBUG=1 仅供隔离模拟器调试，交付构建不要设置。测试时检查离线加载中英模型、麦克风系统权限、加入会议、个人字幕、主持转录、结束后查看和导出。应用内资源变化需要更新 APK。
