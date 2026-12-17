# Flow 双语助手 · Apple 芯片 Mac

主持人可在 Chrome 的主持会议中打开 CC。参会者用浏览器参会和授权，无需安装助手。推荐 macOS 14 或更高版本、16 GB 以上统一内存，至少留出 8 GB 磁盘空间。首次运行会访问 GitHub、PyPI 和 Hugging Face 下载运行环境和约 4.8 GB 本机模型。请在会前完成。已安装的同版助手可以离线启动。

1. 从自己的 Flow 站点下载并解压 Flow-Live-Mac.zip，保留整个文件夹。助手以可审查的脚本提供，未签名。核实来源，检查 Flow.command 和 mac_app.py 后，在该目录的终端运行下方命令。无需管理员权限。
2. 同一用户只需启动一个助手。保持终端打开，将配对码粘贴到同一台 Mac 上的 Flow 会议 CC 面板。仅在确认是自己的站点时允许浏览器访问本机应用或本地网络。切勿分享配对码或把它放入网址。
3. 选择原文或双语。请求全员同意，等字幕开始后再发言。新成员加入、成员离开、断线或撤销授权会丢弃尚未确认结束的转写。请在散会前先停止并校对，下载原文、双语文字或 JSON。共用麦克风只能识别所属参会者，重叠发言、金额、姓名与日期请核对原话。
4. 会后在终端按 Control + C 关闭助手。默认不存音频。仅勾选保存并请求生成纪要时，助手才在 ~/Library/Application Support/Flow/Live/文字纪要 中保存文字文件。网页下载的文件另存于浏览器下载位置。

```sh
/bin/zsh -f ./Flow.command
```

默认只接受 https://flow.plainlist.space 的配对请求。自建站点需在上面命令末尾追加 `--origin https://你的域名`，按浏览器地址栏填写准确协议、域名与端口，不带路径。助手仅在 127.0.0.1 的随机端口监听。下载中断可重新启动，已完成的文件和模型分块会复用。校验不通过会停止，网络不可达时请检查能否访问上述来源。卸载时可移走解压目录和 ~/Library/Application Support/Flow/Live，请先备份其中的文字纪要。

## 组件与来源

压缩包只含启动程序、源码、依赖锁定文件及模型清单。安装时会核对 uv 和模型的 SHA-256，以及 Python 包的锁定摘要。准确的快照地址和摘要见 mac_files.json。运行期间推理在主机上完成，助手不调用在线翻译服务。

- [Qwen3-ASR-1.7B](https://huggingface.co/Qwen/Qwen3-ASR-1.7B) 和 [Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507)，Qwen Team，Apache-2.0。[MLX 语音快照](https://huggingface.co/mlx-community/Qwen3-ASR-1.7B-8bit) 和 [MLX 文本快照](https://huggingface.co/mlx-community/Qwen3-4B-Instruct-2507-4bit) 由 mlx-community 提供。
- [Silero VAD](https://github.com/snakers4/silero-vad) 由 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 加载。
- [uv](https://github.com/astral-sh/uv/releases/tag/0.10.0) 安装独立的 Python 3.12、MLX、mlx-audio、mlx-lm 等依赖。版本见 requirements-mac.lock。
