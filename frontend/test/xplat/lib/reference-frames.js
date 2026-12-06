/**
 * RC3 画质参考画面：确定性 canvas 内容（无随机），经 captureStream 进入真实
 * WebRTC 编码 → SFU 转发 → 接收解码全链路。只替换「采集源」这一层（与音频 shim
 * 同一哲学），编码/转发/解码/呈现全部真实。
 *
 * 面板覆盖任务书要求：小字号中英文、IDE 源代码、PPT、数学公式、表格细线、
 * 细线/渐变、缓慢滚动文本 + 动态标记（motion 模式）。
 */

// 注入页面执行：构建参考 canvas 并 shim getDisplayMedia。opts: {width,height,fps,mode}
function installQualityDisplay(opts) {
  const W = opts.width, H = opts.height;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const S = W / 1920; // 以 1920×1080 为基准缩放布局
  const px = (n) => Math.round(n * S);

  const CN = "会议产品的核心是可靠与清晰。屏幕共享必须让 smallest 字号的代码与公式仍然可读。";
  const CN2 = "本段为十二像素中文测试文本：清晰度优先于帧率，静态文档允许降低帧率以保留分辨率。";
  const EN = "The quick brown fox jumps over the lazy dog. 0123456789 — screen sharing must keep 12px text legible.";
  const CODE = [
    ["#c586c0", "import", "#d4d4d4", " { SFUClient } ", "#c586c0", "from", "#ce9178", " '@/utils/sfu-client'"],
    ["#569cd6", "const", "#9cdcfe", " client", "#d4d4d4", " = ", "#569cd6", "new", "#dcdcaa", " SFUClient", "#d4d4d4", "({ roomId })"],
    ["#d4d4d4", "await client.", "#dcdcaa", "publish", "#d4d4d4", "()"],
    ["#6a9955", "//  simulcast: q/h/f three layers"],
    ["#569cd6", "function", "#dcdcaa", " classify", "#d4d4d4", "(ice, packets) {"],
    ["#c586c0", "  if", "#d4d4d4", " (ice !== ", "#ce9178", "'connected'", "#d4d4d4", ") ", "#c586c0", "return null"],
    ["#c586c0", "  return", "#d4d4d4", " packets > ", "#b5cea8", "0", "#d4d4d4", " ? ", "#ce9178", "'ok'", "#d4d4d4", " : ", "#ce9178", "'silent'"],
    ["#d4d4d4", "}"]
  ];

  function panel(x, y, w, h, title) {
    g.fillStyle = "#ffffff"; g.fillRect(x, y, w, h);
    g.strokeStyle = "#94a3b8"; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    g.fillStyle = "#0f172a"; g.font = `600 ${px(15)}px sans-serif`;
    g.fillText(title, x + px(10), y + px(22));
  }

  function paintBase() {
    g.fillStyle = "#f8fafc"; g.fillRect(0, 0, W, H);
    g.fillStyle = "#0f172a"; g.font = `700 ${px(24)}px sans-serif`;
    g.fillText(`Flow RC3 画质参考画面 · Quality Reference · ${W}×${H} · ${opts.mode}`, px(24), px(36));

    // A: 中文小字（12/14px）
    let x = px(24), y = px(56), w = px(600), h = px(240);
    panel(x, y, w, h, "A · 中文小字 12px / 14px");
    g.fillStyle = "#1e293b"; g.font = `${px(12)}px "PingFang SC", sans-serif`;
    g.fillText(CN2, x + px(10), y + px(48));
    g.fillText(CN2.slice(0, 30), x + px(10), y + px(68));
    g.font = `${px(14)}px "PingFang SC", sans-serif`;
    g.fillText(CN, x + px(10), y + px(96));
    g.font = `${px(12)}px "PingFang SC", sans-serif`;
    for (let i = 0; i < 6; i++) g.fillText(`第${i + 1}行：细微笔画测试——已连接、未静音、预期发送者、观测窗口、入站音频包。`, x + px(10), y + px(124 + i * 18));

    // B: English small text
    x = px(648); w = px(600);
    panel(x, y, w, h, "B · English 12px");
    g.fillStyle = "#1e293b"; g.font = `${px(12)}px sans-serif`;
    for (let i = 0; i < 8; i++) g.fillText(EN, x + px(10), y + px(48 + i * 22));

    // C: IDE code (dark)
    x = px(1272); w = px(624);
    panel(x, y, w, h, "C · IDE 源代码 13px");
    g.fillStyle = "#1e1e1e"; g.fillRect(x + 1, y + px(32), w - 2, h - px(33));
    g.font = `${px(13)}px Menlo, Monaco, monospace`;
    CODE.forEach((line, i) => {
      g.fillStyle = "#858585"; g.fillText(String(i + 1).padStart(2, " "), x + px(10), y + px(52 + i * 22));
      let cx = x + px(40);
      for (let t = 0; t < line.length; t += 2) {
        g.fillStyle = line[t]; g.fillText(line[t + 1], cx, y + px(52 + i * 22));
        cx += g.measureText(line[t + 1]).width;
      }
    });

    // D: 数学公式
    y = px(320); x = px(24); w = px(600); h = px(260);
    panel(x, y, w, h, "D · 数学公式");
    g.fillStyle = "#0f172a"; g.font = `${px(22)}px "Times New Roman", serif`;
    g.fillText("∑ᵢ₌₁ⁿ i = n(n+1)/2      ∫₀¹ x² dx = 1/3", x + px(14), y + px(60));
    g.fillText("√(a² + b²) ≤ |a| + |b|      e^(iπ) + 1 = 0", x + px(14), y + px(100));
    // 分数线与根号手绘
    g.font = `${px(20)}px "Times New Roman", serif`;
    g.fillText("x = ", x + px(14), y + px(150));
    g.fillText("−b ± √(b² − 4ac)", x + px(60), y + px(138));
    g.strokeStyle = "#0f172a"; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x + px(60), y + px(146)); g.lineTo(x + px(250), y + px(146)); g.stroke();
    g.fillText("2a", x + px(130), y + px(172));
    g.font = `${px(14)}px "PingFang SC", sans-serif`;
    g.fillText("公式细则：上下标、分数线、根号在降分辨率后不得糊成团。", x + px(14), y + px(210));

    // E: 表格细线
    x = px(648); w = px(600);
    panel(x, y, w, h, "E · 表格与 1px 细线");
    const rows = 7, cols = 6, cw = (w - px(20)) / cols, ch = px(26);
    g.strokeStyle = "#64748b"; g.lineWidth = 1;
    g.font = `${px(12)}px Menlo, monospace`;
    for (let r = 0; r <= rows; r++) {
      g.beginPath(); g.moveTo(x + px(10), y + px(40) + r * ch + 0.5); g.lineTo(x + w - px(10), y + px(40) + r * ch + 0.5); g.stroke();
    }
    for (let col = 0; col <= cols; col++) {
      g.beginPath(); g.moveTo(x + px(10) + col * cw + 0.5, y + px(40)); g.lineTo(x + px(10) + col * cw + 0.5, y + px(40) + rows * ch); g.stroke();
    }
    g.fillStyle = "#334155";
    for (let r = 0; r < rows; r++) for (let col = 0; col < cols; col++) {
      g.fillText(`${r * cols + col}`.padStart(3, "0"), x + px(16) + col * cw, y + px(58) + r * ch);
    }

    // F: PPT slide
    x = px(1272); w = px(624);
    panel(x, y, w, h, "F · PPT 幻灯片");
    const grad = g.createLinearGradient(x, y + px(32), x + w, y + h);
    grad.addColorStop(0, "#1d4ed8"); grad.addColorStop(1, "#0ea5e9");
    g.fillStyle = grad; g.fillRect(x + 1, y + px(32), w - 2, h - px(33));
    g.fillStyle = "#ffffff"; g.font = `700 ${px(30)}px sans-serif`;
    g.fillText("高清屏幕共享", x + px(24), y + px(84));
    g.font = `${px(18)}px sans-serif`;
    g.fillText("• 文字清晰优先，帧率可降", x + px(24), y + px(124));
    g.fillText("• 1080p 高清档 / 1440p 超清档", x + px(24), y + px(154));
    g.fillText("• 自适应降级，不要求用户懂码率", x + px(24), y + px(184));

    // G: 细线与灰阶渐变
    y = px(604); x = px(24); w = px(900); h = px(200);
    panel(x, y, w, h, "G · 1px 细线 / 灰阶");
    g.strokeStyle = "#0f172a"; g.lineWidth = 1;
    for (let i = 0; i < 10; i++) {
      g.beginPath(); g.moveTo(x + px(14) + i * px(20), y + px(40)); g.lineTo(x + px(14) + i * px(20), y + px(120)); g.stroke();
      g.beginPath(); g.moveTo(x + px(14), y + px(40) + i * px(8)); g.lineTo(x + px(220), y + px(40) + i * px(8)); g.stroke();
    }
    g.beginPath(); g.moveTo(x + px(260), y + px(120)); g.lineTo(x + px(420), y + px(40)); g.stroke();
    const gg = g.createLinearGradient(x + px(460), 0, x + px(860), 0);
    gg.addColorStop(0, "#000000"); gg.addColorStop(1, "#ffffff");
    g.fillStyle = gg; g.fillRect(x + px(460), y + px(44), px(400), px(70));

    // H: 动态区（motion 模式滚动）
    x = px(948); w = px(948);
    panel(x, y, w, h, "H · 缓慢滚动 / 动态画面");
    g.fillStyle = "#ffffff"; g.fillRect(x + 1, y + px(32), w - 2, h - px(33));

    // I: 分辨率靶标（1px 交替线对 + 色条）——最客观的清晰度参照
    y = px(828); x = px(24); w = px(1872); h = px(228);
    panel(x, y, w, h, "I · 1px 线对分辨率靶标 / 色条");
    g.fillStyle = "#ffffff"; g.fillRect(x + 1, y + px(32), w - 2, h - px(33));
    for (let i = 0; i < 240; i++) {
      g.fillStyle = i % 2 ? "#ffffff" : "#000000";
      g.fillRect(x + px(14) + i * px(2), y + px(44), px(2), px(80));
    }
    for (let i = 0; i < 120; i++) {
      g.fillStyle = i % 2 ? "#ffffff" : "#000000";
      g.fillRect(x + px(520), y + px(44) + i * px(1), px(160), px(1));
    }
    const bars = ["#000000", "#ffffff", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#00ffff", "#ff00ff"];
    bars.forEach((col, i) => {
      g.fillStyle = col; g.fillRect(x + px(720) + i * px(60), y + px(44), px(60), px(80));
    });
    g.fillStyle = "#0f172a"; g.font = `${px(12)}px Menlo, monospace`;
    g.fillText("vertical 1px pairs", x + px(14), y + px(146));
    g.fillText("horizontal 1px pairs", x + px(520), y + px(186));
    g.fillText("color bars", x + px(720), y + px(146));
    g.font = `${px(12)}px "PingFang SC", sans-serif`;
    g.fillText("线对若糊成灰块 = 分辨率或码率不足；色条边缘渗色 = 色度子采样损失。", x + px(1100), y + px(80));
  }

  let scroll = 0, tick = 0;
  function paintMotion() {
    const x = px(948), y = px(604), w = px(948), h = px(200);
    g.save();
    g.beginPath(); g.rect(x + 1, y + px(32), w - 2, h - px(33)); g.clip();
    g.fillStyle = "#ffffff"; g.fillRect(x + 1, y + px(32), w - 2, h - px(33));
    g.fillStyle = "#1e293b"; g.font = `${px(14)}px "PingFang SC", sans-serif`;
    const lines = ["缓慢滚动的网页内容：第一行议程——画质基线测量。", "第二行：采集约束与 track 实际 settings。", "第三行：编码器与协商 codec、sender 参数。", "第四行：分辨率、帧率、码率与 qualityLimitationReason。", "第五行：SFU 收层与转发层、接收端解码统计。", "第六行：CSS 尺寸、缩放、object-fit 与 DPR。"];
    const off = (scroll % (lines.length * px(26)));
    for (let i = 0; i < lines.length + 2; i++) {
      const ly = y + px(56) + i * px(26) - off;
      g.fillText(lines[i % lines.length], x + px(14), ly);
    }
    // 移动标记
    g.fillStyle = "#d97706";
    g.beginPath(); g.arc(x + px(700) + Math.sin(tick / 15) * px(120), y + px(110), px(16), 0, Math.PI * 2); g.fill();
    g.restore();
    scroll += px(1.2); tick++;
  }

  paintBase();
  // captureStream(fps) is change-driven: it only emits a frame when the canvas is
  // repainted. Real getDisplayMedia delivers frames at the capture rate even when
  // pixels are static, so repaint the (identical) base each tick in static mode to
  // drive the encoder faithfully. Motion mode repaints the moving panel each tick.
  const stream = c.captureStream(opts.fps);
  const vtrack = stream.getVideoTracks()[0];
  if (opts.mode === "motion") {
    paintMotion();
    window.__qualityTimer = setInterval(paintMotion, 1000 / opts.fps);
  } else {
    window.__qualityTimer = setInterval(paintBase, 1000 / opts.fps);
  }
  vtrack.addEventListener("ended", () => clearInterval(window.__qualityTimer));
  window.__qualityCanvas = c;
  window.__qualityStream = stream;
  window.__gdmConstraints = null;

  const md = navigator.mediaDevices;
  md.getDisplayMedia = async (constraints) => {
    window.__gdmConstraints = constraints || null;
    return stream;
  };
}

module.exports = { installQualityDisplay };