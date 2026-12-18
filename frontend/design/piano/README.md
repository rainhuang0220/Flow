# FLOW 声波冲浪的钢琴素材

## 故障页

在 `frontend` 运行 `npm run build` 后，`dist/surf.html` 与 `dist/errors/` 中的各状态页都包含完整的曲谱、钢琴采样和游戏脚本。Nginx 和 Caddy 的页面路由与 Vue Router 同步维护。故障页保留 HTTP 状态，会议 API、信令和实时重连独立处理。

首次在线访问时 Service Worker 预缓存 `/surf.html`。安装成功且浏览器保留站点存储后，离线打开原链接或刷新即可演奏。按空格或触摸声浪会解锁浏览器音频。曲间过渡固定为 7 秒，前后各 3.5 秒。

在 `frontend` 下运行 `node --test test/browser/piano.test.cjs test/browser/invite-push.test.cjs` 验证曲谱、切换时长和通知。构建后用 `node test/browser/surf.cjs` 断开测试服务器验证离线演奏，需要 `test/e2e` 的 Puppeteer 依赖和本机 Chrome，可设置 `CHROME_PATH`。

## 曲谱

以下三个 MIDI 版本由 Mutopia Project 发布，谱面均标注为 Public Domain。页面使用这些谱面生成的演奏事件，由本地钢琴采样发声。曲速、力度、延音、节奏指引和尾声由本项目编排。肖邦的中段按谱面反复演奏。

| 曲目 | 制谱者 | MIDI 源文件 | 原速时长 |
| --- | --- | --- | --- |
| [Erik Satie · Gymnopédie No. 2](https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=38) | Evin Robertson | [satie.mid](https://www.mutopiaproject.org/ftp/SatieE/gymnopedie_2/gymnopedie_2.mid) | 3 分 06 秒 |
| [Frédéric Chopin · Waltz in B minor, Op. 69 No. 2](https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=511) | Roland Goretzki | [chopin.mid](https://www.mutopiaproject.org/ftp/ChopinFF/O69/w10-h-moll-cfi/w10-h-moll-cfi.mid) | 4 分 14 秒 |
| [Claude Debussy · Première Arabesque, L. 66 No. 1](https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1777) | Keith OHara | [debussy.mid](https://www.mutopiaproject.org/ftp/DebussyC/L66/debussy_Arabesque_1/debussy_Arabesque_1.mid) | 4 分 10 秒 |

谱面只显示适合操作的部分音符。每个符头保存对应的演奏事件索引，右手和弦用该声部的最高音表示。符头横坐标和实际琴声共用该事件的起音时间。纵坐标压缩到五线四间，主要表达旋律走向。两到三个连续短音可以共用一条符杠，首音决定这一组是否弹奏，后续各音按原谱依次响起、变色。

每个演奏事件记录起音时间、键号、持续时间、力度和原谱声部。声部按 MIDI 轨道识别，0 为右手，1 为左手。两手同时弹同一个键时由左手保留一次，采用较长的延音。测试覆盖三首共 1,919 个左手事件。

合奏时左手按照原谱持续播放。第一处目标前的引子自动响起。贴线穿过黑音符，起跳穿过蓝环，各自触发对应的右手乐句，直到下一处目标。漏掉时只略过这段右手旋律。穿环后原速至少间隔 1.05 秒才出现下一处独立目标，这期间的近音归入前一组，仍按原拍点弹奏。加速时两手和谱面一同变快。

随波模式下，声浪会托起蓝点，谱线和音符会随实际轨迹弯曲并在演奏时相交。两手都按谱演奏。刷新页面恢复合奏。

## 钢琴采样

[Salamander Grand Piano](https://github.com/Tonejs/audio/tree/master/salamander) by Alexander Holm, via Tone.js. Licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). The excerpts were trimmed, level-adjusted, faded, converted to mono, resampled and re-encoded as MP3 for offline playback. Credits are embedded in each standalone HTML file.

## 可选的素材再生成

常规构建直接使用 scores.js 和 bank.js。重新生成时，在单独目录中保存上表三个 MIDI，按表中短名命名。钢琴样本取自 https://tonejs.github.io/audio/salamander/ 下的 Ds1.mp3 至 A6.mp3，音名按 C、Ds、Fs、A 排列，每三个半音取一个，按 MIDI 键号保存为 27.mp3、30.mp3 至 93.mp3。

准备好带 libmp3lame 的 ffmpeg，以及装有 mido 和 numpy 的 Python 3 环境后，从 frontend 目录运行以下命令。

```sh
python3 design/piano/prepare.py /path/to/sources
node --test test/browser/piano.test.cjs
```
