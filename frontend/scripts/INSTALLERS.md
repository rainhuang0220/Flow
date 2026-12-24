# Flow 客户端下载

网页首页大号 FLOW 末尾的蓝点是安装入口。[直接打开安装窗口](https://flow.plainlist.space/?install=1) 无需登录。登录后，点用户名打开个人空间，长按蓝点仍可进入小游戏。

## 准备官网构建

将[桌面开发版](https://github.com/rainhuang0220/Flow/releases/tag/clients-0.1.0-dev)的两个 DMG、三个 Windows ZIP 和 [v0.1.0](https://github.com/rainhuang0220/Flow/releases/tag/v0.1.0) 的 `Flow-Android-0.1.0.apk` 放入仓库根目录下的 `output/client-downloads/`。六个文件的版本、架构和 SHA-256 见 [installers.mjs](./installers.mjs)。客户端均连接 flow.plainlist.space。macOS 使用临时签名，尚未公证。Windows 安装包未签名。Android 0.1.0 采用原生界面，版本代码为 8。

在 `frontend/` 下运行 `npm run build:clients` 生成带下载包的官网静态文件。缺包、符号链接或校验失败会阻止构建。字幕文件按[字幕构建说明](./CAPTIONS.md)单独准备。上线时保留原 Android 根路径及历史哈希资源。常规自托管构建按平台链接对应的 GitHub 发布页。

更新客户端时，同步更新哈希、[安装说明](../src/components/InstallDialog.vue)和[下载测试](../test/browser/installers.cjs)。macOS 应用只允许交给系统浏览器处理构建时确认的文件名，新文件名需要更新应用清单。

## 验证

在 `frontend/` 下运行以下命令，在独立目录构建并打开本机预览。

```sh
npm run build:install-test
npm run preview:install-test
```

[测试首页](http://127.0.0.1:47173/)可独立测试下载。另开终端在 `frontend/` 下执行 `npm run test:installers`。该测试使用 `test/xplat` 下的 Playwright、Chrome 和 WebKit，逐个切换架构、下载文件并比对摘要。运行 `node test/browser/home-history.cjs` 可独立验证未登录和登录后的安装入口、键盘、触摸、长按游戏、便签和会议历史。
