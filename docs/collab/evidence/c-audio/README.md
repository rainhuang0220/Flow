# C 音频诊断验收

候选提交 `0e091ada09c40a233a9ac0cb15d9f22e2361de81`。父提交 `a09f330bb7820b22b5028ff8a8b382b3e0acb68f`。工作树 `/Users/rainhuang/Desktop/Flow-wt-c`，分支 `research/audio-diagnostics`。没有推送，没有部署。

浏览器复跑时，host 和 guest 都显示这个提交。本地抽头是 `local-capture`，远端抽头是 `remote-inbound`，两条 `trackId` 不同。正例来自 `host-local`，已经锁定。`rawRecording` 为 false。Vite 转发的模块带有转换，字节哈希和磁盘不一致，但响应里含有 `protection-first` 或 `spectrumBands`。磁盘 blob：

| 文件 | git blob |
| --- | --- |
| `frontend/src/utils/feedback-risk.js` | `4d67f8d8632ccf6609e4ebf66db28e845a11fc65` |
| `frontend/src/composables/useAudioLevels.js` | `c8dbd3d8e8f190c7fc9a864bf3f33fdfcb78b323` |
| `frontend/src/utils/audio-probe.js` | `9af1adcc1426f2c62c5652c2b1cb181dc12f7df8` |

控制台有一条 404。页面没有 favicon，Chrome 会请求 `/favicon.ico`。风险横幅、抽头和矩阵都已通过。

## 命令

| 命令 | 退出码 |
| --- | --- |
| `cd frontend && node --test src/utils/feedback-risk.test.js src/utils/audio-probe.test.js` | 0（18/18） |
| `cd frontend && npm run test:diagnostics` | 0（106/106） |
| `node tools/audio-lab/run.mjs --check --diagnose` | 0 |
| `cd frontend && node test/browser/risk-path.cjs` | 0，端口 5176 |
| `cd frontend && npx vite build --outDir /tmp/flow-c-audio-dist --emptyOutDir` | 0 |
| `tools/audio-lab/listen-pair.sh host` | 0，只打印步骤 |
| `tools/audio-lab/listen-pair.sh guest --check-sha` | 2，5176 当时没有服务，脚本没有去启动它 |

Spring 8083 没有启动。没有连接 MySQL，没有改 `flow_capstone`、`flow_capstone_test` 或 `txhy_meeting`。8080、7100、3000 当时空闲。18080 上原有的 Java 进程没有被碰。

候选构建在 `/tmp/flow-c-audio-dist`，不在仓库里。`index.html` 的 SHA-256 是 `dec67117b8374b992ce55ad623fcec789a97e513379bcb1fc4b0a4aa85375aca`。`assets/MeetingPage-DusVVgeS.js` 的 SHA-256 是 `4a7666322879dde611c4c8b89f9e7b01e7f58717c72e2d6dec7927ddd086ea5a`。会议页源码没有改；这个包只是把兼容的诊断函数打进去，默认仍不记录。

## 合成结果

场景 E 见 `lab-e.json`。保护前触发，`extreme`，2695 Hz，RMS 0.080255。保护后不触发，100 ms 时已经压下，处理后 RMS 最低 0.010115。浏览器矩阵见 `browser.json`：语音、音乐、提示音、噪声分析、自动播放拦截、切输出、静音、变频都不亮横幅；采样间隙被记下来并且仍按原规则锁定；12 s 冷却期间不亮，满 12 s 再亮。

## 没做的事

实体听感没有做。两端步骤在 `tools/audio-lab/listen-pair.sh`。没有真实尖声正例，所以没有下调阈值。200/300 人会议没有跑。单元测试里的 200 和 300 只是合成源。

回滚这个提交不会回到首页改动之前；首页仍以 `751788e` 为布局回滚点。回滚本专题用 `git revert 0e091ada09c40a233a9ac0cb15d9f22e2361de81`，或把本分支指回 `a09f330`。不要重置主工作树。
