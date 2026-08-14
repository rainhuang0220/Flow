# 截图基线（视觉防退化）

由 `frontend/test/e2e/screenshot.js` 产出。每次前端视觉改动后必须复跑该脚本，
逐张对比本目录截图；确认无误后提交更新后的 PNG 作为新基线。

## 基线三张（设计文档 §9 验收要求）

| 文件 | 内容 |
|------|------|
| `home.png` | 首页 1440×900（编辑部双栏 + 声纹 + 实时读数） |
| `meeting-solo.png` | 会议页空房引导卡（复制邀请 + 麦克风音柱） |
| `meeting-duo.png` | 会议页双人网格（layout-2） |

## 扩展基线

| 文件 | 内容 |
|------|------|
| `login.png` | 登录页（次要通路） |
| `meeting-camera.png` | 本地摄像头开启态 |
| `meeting-drawer.png` | 参与者抽屉（Tab 化侧栏） |
| `meeting-presenter.png` | 主讲视图·本地共享视角 |
| `meeting-presenter-remote.png` | 主讲视图·远端视角（共享者磁贴 + amber 角标） |
| `leave-dialog.png` | 离开确认弹窗（ElMessageBox 按需样式） |
| `home-mobile.png` / `meeting-mobile.png` | 375px 响应式（断言无横向滚动） |

注：headless 环境摄像头为绿色假画面、屏幕共享为黑色画面，属预期，
看布局与状态即可，不要以画面内容判伪。
