# 截图基线（视觉防退化）

由 `frontend/test/e2e/screenshot.js` 产出。每次前端视觉改动后必须复跑该脚本，
逐张对比本目录截图；确认无误后提交更新后的 PNG 作为新基线。

## 基线三张（设计文档 §9 验收要求）

| 文件 | 内容 |
|------|------|
| `home.png` | 首页 1440×900（编辑部双栏 + 声纹 + 实时读数） |
| `meeting-solo.png` | 会议页空房等待态（克制等待 + 麦克风音柱；邀请收进顶栏「邀请」入口，点击才弹层） |
| `meeting-duo.png` | 会议页双人网格（layout-2） |

## 扩展基线

| 文件 | 内容 |
|------|------|
| `login.png` | 登录页（开会需要账号） |
| `leave-dialog.png` | 离开确认弹窗（自研反馈层） |
| `meeting-drawer.png` | 参与者抽屉（Tab 化侧栏） |
| `meeting-presenter.png` | 主讲视图·本地共享视角 |
| `meeting-presenter-remote.png` | 主讲视图·远端视角（共享者磁贴 + amber 角标） |
| `meeting-anno.png` | 互动批注（远端在共享画面上画线 + 工具条） |
| `home-mobile.png` / `meeting-mobile.png` | 375px 响应式（断言无横向滚动） |

注：headless 环境摄像头为绿色假画面、屏幕共享为黑色画面，属预期，
看布局与状态即可，不要以画面内容判伪。摄像头入口已按产品决策移除
（无 HTTPS），`meeting-camera.png` 基线作废删除。
