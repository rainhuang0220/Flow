<template>
  <div class="mp" :class="{ 'drawer-visible': drawerOpen, 'board-visible': boardOpen }">
    <MeetingPrep v-if="preparing" :initial-companion="watchMode" :room="room" :display-name="authStore.displayName || authStore.username"
      :due="!waiting || due" :busy="checkingSchedule" @enter="enterPrepared" @cancel="cancelPrep" />
    <section v-else-if="waiting" class="gate" data-testid="schedule-details">
      <div class="gate-card booking">
        <div class="booking-day">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h3"/></svg>
          预定会议
        </div>
        <h1 class="gate-title">{{ room.roomName }}</h1>
        <p class="gate-sub">{{ room.mode === 'hosted' ? '主持会议' : '自由讨论' }} · {{ room.hasPassword ? '私密会议' : '公开会议' }}</p>
        <dl>
          <div><dt>开始时间</dt><dd>{{ formatSchedule(room.scheduledAt) }}</dd></div>
          <div><dt>会议号</dt><dd>{{ formatRoomId(roomId) }} <button type="button" @click="copyRoomId">{{ roomIdCopied ? '已复制' : '复制' }}</button></dd></div>
        </dl>
        <p class="gate-sub" role="status">{{ due ? '已到预定时间，可以加入会议。' : '到预定时间后即可入会，时间以本地时区显示。' }}</p>
        <button class="btn" @click="preparing = true">会前设备检查</button>
        <button v-if="due" data-testid="join-scheduled" class="btn btn-primary" :disabled="checkingSchedule" @click="initMeeting">加入会议</button>
        <button v-if="isHost" ref="inviteButton" class="btn" :class="{ 'btn-primary': !due }" data-testid="invite-btn" @click="openInvite">邀请好友</button>
        <div class="booking-links">
          <button class="gate-back" @click="router.push('/')">返回首页</button>
          <button v-if="isHost" class="gate-back" :disabled="checkingSchedule" @click="cancelSchedule">取消预定</button>
        </div>
      </div>
    </section>
    <template v-else>
    <!-- 私密会议密码门：未过门前不 join、不连 SFU -->
    <div v-if="pwGate" class="gate">
      <form class="gate-card" @submit.prevent="submitPw">
        <h1 class="gate-title">私密会议</h1>
        <p class="gate-sub">{{ room?.roomName || '会议' }} · {{ formatRoomId(roomId) }}</p>
        <span class="pw-wrap">
          <input
            ref="pwInputRef"
            v-model="pwInput"
            :type="pwShow ? 'text' : 'password'"
            class="fi has-eye"
            :class="{ invalid: pwError }"
            placeholder="请输入会议密码"
            autocomplete="off"
            @input="pwError = ''"
          />
          <button
            type="button"
            class="eye"
            :aria-label="pwShow ? '隐藏密码' : '显示密码'"
            @click="pwShow = !pwShow"
          >
            <el-icon><View v-if="!pwShow" /><Hide v-else /></el-icon>
          </button>
        </span>
        <p v-if="pwError" class="gate-err" role="alert">{{ pwError }}</p>
        <button type="submit" class="btn btn-primary" :disabled="pwJoining || !pwInput">
          <span v-if="pwJoining" class="spinner"></span>{{ pwJoining ? '加入中…' : '加入会议' }}
        </button>
        <button type="button" class="gate-back" @click="router.push('/')">返回首页</button>
      </form>
    </div>

    <!-- 顶栏 -->
    <header class="topbar">
      <div class="tb-left">
        <span class="room-name">{{ room?.roomName || '会议' }}</span>
        <div v-if="!pwGate" ref="qualityWrap" class="nq-wrap">
          <button
            type="button"
            class="conn-status"
            :class="[connState, linkReading?.phase, 'q-' + quality.tier]"
            data-testid="conn-chip"
            :title="connTitle"
            :aria-expanded="qualityOpen"
            aria-controls="network-quality-pop"
            :aria-label="qualityAria"
            @click="toggleQuality"
          >
            <span class="nq" data-testid="network-bars" :data-quality="quality.tier" aria-hidden="true">
              <i
                v-for="(state, index) in quality.bars"
                :key="index"
                class="nq-bar"
                :class="state === 'on' ? ['on', quality.color] : 'off'"
              ></i>
            </span>
            <span v-if="quality.tier === 'pending'">{{ quality.pendingLabel }}</span>
            <span v-else class="sr-only">{{ quality.pendingLabel }}</span>
          </button>
          <div
            v-if="qualityOpen"
            id="network-quality-pop"
            class="nq-pop"
            role="dialog"
            aria-label="网络质量"
            data-testid="network-quality-pop"
          >
            <p class="nq-pop-title">{{ quality.pendingLabel }}</p>
            <div class="nq-row"><span>往返时延</span><span>{{ formatMillis(linkReading?.rttMs) }}</span></div>
            <div class="nq-row"><span>丢包率</span><span>{{ formatLoss(linkReading?.lossPct) }}</span></div>
            <div class="nq-row"><span>抖动</span><span>{{ formatMillis(linkReading?.jitterMs) }}</span></div>
            <div class="nq-row"><span>音频下行</span><span>{{ formatKbps(linkReading?.audioKbps) }}</span></div>
            <div class="nq-row" v-for="row in linkReading?.shareRows" :key="row.title"><span>{{ row.title }}</span><span>{{ row.value }}</span></div>
            <button type="button" class="nq-more" data-testid="open-connection-diagnostics" @click="openFullDiagnostics">完整连接诊断</button>
          </div>
        </div>
        <span v-if="room && !pwGate" class="mode-chip" :class="{ hosted: isHosted }" data-testid="mode-chip">{{ isHosted ? '主持会议' : '自由讨论' }}</span>
      </div>
      <div class="tb-right">
        <button v-if="room && !pwGate" ref="inviteButton" type="button" class="icon-btn" data-testid="invite-btn" :disabled="inviteSending" aria-label="邀请" title="邀请" @click="openInvite">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg>
        </button>
        <button type="button" class="icon-btn" data-testid="participants-btn" :aria-label="`参与者 ${participantCount}`" @click="toggleDrawer('participants')">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          <span class="tb-count"><span class="sr-only">参与者 </span>{{ participantCount }}</span>
        </button>
        <button
          v-if="isHosted"
          type="button"
          class="icon-btn"
          data-testid="floor-btn"
          aria-label="发言权"
          title="发言权"
          @click="toggleDrawer('floor')"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>
          <span class="sr-only">发言权</span>
          <span v-if="pendingApprovals" class="tb-badge" data-testid="pending-approvals">{{ pendingApprovals }}</span>
        </button>
        <button type="button" class="icon-btn" data-testid="settings-btn" aria-label="设置" title="设置" @click="openDrawer('settings')">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
      </div>
    </header>
    <RoomGovernance v-if="joined && !(drawerOpen && drawerTab==='settings' && settingsTab==='general')" compact :room-id="roomId"
      @open="settingsTab = 'general'; openDrawer('settings')" />

    <dialog ref="approvalDialog" class="approval-dialog" aria-labelledby="approval-title" @cancel.prevent>
      <template v-if="needsApproval">
        <h2 id="approval-title">会议已开启转录</h2>
        <p>会议中的全部发言将被转录。你同意后，接下来的发言将写入包含时间和姓名的逐字稿，主持人可以查看和导出。</p>
        <p>不同意可离开会议，不会中断其他人的转录。</p>
        <div>
          <button type="button" @click="declineNotes">不同意并离开</button>
          <button type="button" class="agree" @click="acceptNotes">同意并继续参会</button>
        </div>
      </template>
    </dialog>
    <div v-if="noteState?.accepted && !noteState.owner" class="banner banner-amber note-permission" role="status">
      <span>会议转录中 · 你的发言将计入逐字稿</span>
      <button type="button" class="banner-btn" @click="leaveMeeting">离开会议</button>
    </div>
    <div v-if="notesRecording || notesPhase==='closing'" class="banner banner-amber notes-status" role="status">
      <span v-if="notesPhase==='closing'">正在整理逐字稿，完成前请保留页面</span>
      <span v-else>会议转录中 · {{ progress.sentences || 0 }} 句
        <template v-if="progress.total"> · 暂存已同意的发言，模型加载 {{ Math.floor(progress.loaded * 100 / progress.total) }}%</template>
        <template v-if="progress.lostSeconds"> · {{ progress.lostSeconds }} 秒未转写</template>
        <template v-if="progress.temporary"> · 无法持久保存，离开浏览器前请导出</template>
      </span>
    </div>
    <LiveCaptions v-if="captionRows.length && !drawerOpen && !fullscreenShare"
      class="meeting-captions" :rows="captionRows" />
    <div v-if="outputLost" class="banner banner-amber" role="alert">
      已暂停播放，请确认输出设备。
      <button class="banner-btn" @click="openOutput">选择设备</button>
    </div>
    <div v-if="transferring || receiving" class="banner banner-amber" role="status">
      {{ receiving ? '正在确认接管，麦克风和扬声器暂时关闭' : '正在向新设备转移会议，请保持此页打开' }}
    </div>
    <div v-if="watchMode && joined" class="banner banner-amber" role="status">
      同屋模式 · 麦克风与扬声器已关闭
      <button class="banner-btn" @click="toggleWatch">退出仅观看</button>
    </div>
    <div v-if="pausedByHost" class="banner banner-amber" role="status">主持人已暂停互动。仍可收听和私聊。</div>
    <div v-if="lossNotice" class="banner banner-amber" role="status">{{ lossNotice }}
      <button class="banner-btn" @click="openConnection">连接诊断</button>
    </div>
    <div v-if="isScreenSharing && adaptLevel" class="banner banner-amber" role="status">网络受限，已优先保障语音。网络恢复后将自动恢复共享画质。</div>
    <div v-if="captionInterrupted && joined && connState === 'connected'" class="banner banner-amber" role="status">
      重连后个人字幕已关闭。
      <button class="banner-btn" data-testid="caption-interrupted" @click="openNotes">打开字幕设置</button>
      <button class="banner-btn" aria-label="关闭字幕中断提示" @click="captionInterrupted = false">知道了</button>
    </div>
    <!-- 状态横幅：重连中 -->
    <div v-if="connState === 'reconnecting'" class="banner banner-amber">
      <span class="onair-dot amber"></span>
      连接中断，正在重新连接…
    </div>

    <!-- 麦克风故障：文案由连接诊断契约统一给出（connHint → micHint），不再并行第二套 mic 文案 -->
    <div v-if="micDenied" class="banner banner-signal" role="alert">
      {{ micHint }}
      <button class="banner-btn" @click="retryMic">重试</button>
    </div>

    <div
      v-if="passiveHint"
      class="banner banner-amber"
      data-testid="passive-hint"
      :data-code="passiveHint.code"
    >
      {{ passiveHint.title }}。{{ passiveHint.detail }}
    </div>

    <!-- 自动播放被挡：远端声音静默丢失的全局出口（Safari/iOS 无手势拒播）。
         轻触/按键由 useMediaPlayback 全局监听并逐个重试，这里只负责告知。 -->
    <div v-if="blockedCount > 0" class="banner banner-amber" role="status">
      <span class="onair-dot amber"></span>
      有 {{ blockedCount }} 个声音被浏览器拦截，轻触屏幕任意处即可恢复
    </div>

    <div v-if="riskView.alert" class="banner banner-risk" role="status" data-testid="feedback-risk">
      <p class="risk-copy">{{ riskNotice }}</p>
      <div class="risk-actions">
        <button
          v-for="action in riskActions"
          :key="action.id"
          type="button"
          class="risk-btn"
          :data-testid="'risk-' + action.id"
          @click="onRiskAction(action.id)"
        >{{ action.label }}</button>
      </div>
      <p v-if="riskWhyOpen" class="risk-why">这是根据持续的窄带尖声做的推测，不能证明设备在同一个房间，也不能发现所有回声。Flow 不会用 IP、网络或账号判断位置，也不会因此自动关闭麦克风或扬声器。</p>
    </div>

    <!-- 视频区 -->
    <main class="stage" :class="{ dimmed: connState === 'reconnecting' }">
      <MeetingWhiteboard v-if="boardOpen" ref="whiteboard" :owner="participantId"
        :connected="joined && connState === 'connected'" :send="sendBoard" @close="boardOpen = false" />
      <div v-show="!boardOpen" class="grid" :class="gridClass">
        <!-- 本地（无摄像头——部署无 HTTPS，设计文档 §1 决策；始终音频态头像） -->
        <div class="tile" :class="{ speaking: micLive && micLevel > 0.12 }" role="figure" :aria-label="`${displayName}（我）`">
          <div class="fallback">
            <span class="avatar">{{ avatarChar(displayName) }}</span>
          </div>
          <div class="tag">
            <span class="tag-name">{{ displayName }}（我）</span>
            <el-icon v-if="!micLive" class="tag-ico"><Mute /></el-icon>
            <LevelRing v-else :level="micLevel" />
          </div>
        </div>

        <!-- 远端：在场名单决定卡片。没有媒体流也显示姓名，流稍后挂到同一张卡。 -->
        <div
          v-for="person in visiblePeople"
          :key="person.userId"
          class="tile"
          :class="{ screen: person.userId === sharingPeerId, speaking: (remoteLevels[person.userId] || 0) > 0.12 }"
          role="figure"
          :aria-label="person.userId === sharingPeerId ? `${person.displayName}的共享画面` : person.displayName"
        >
          <!-- 画面只在对方正在共享时渲染：SFU 停止转发后远端视频轨仍保持 live（不 ended），
               单看轨道存在会留下定格末帧的磁贴。共享态以 sharingPeerId 广播为准（无摄像头，远端视频即共享）。 -->
          <video v-if="person.userId === sharingPeerId && hasVideo(remoteStreams[person.userId])" :ref="videoRefFor(person.userId)" autoplay playsinline :muted="true"></video>
          <div v-else class="fallback">
            <span class="avatar">{{ avatarChar(person.displayName) }}</span>
          </div>
          <!-- 音频输出：每个远端 peer 一张卡、一条声音通路。静音时元素仍在，开麦后挂到原卡。 -->
          <audio :ref="audioRefFor(person.userId)" autoplay playsinline></audio>
          <AnnotationLayer
            v-if="person.userId === sharingPeerId"
            :session="remoteInk"
            :allow-clear="isHost" :allow-undo="!!remoteInk.share" :name-for="getParticipantName"
            :active="annoEnabled"
            :broadcast="broadcastRemoteAnno"
            :owner-id="sfuPeerId"
            @done="annoEnabled = false"
          />
          <button v-if="person.userId === sharingPeerId" class="fs-btn snap-btn" @click="book?.snap()" title="截图到随记 · Alt + X">截图</button>
          <span v-if="person.userId === sharingPeerId" class="share-badge">共享中</span>
          <button
            v-if="person.userId === sharingPeerId && hasVideo(remoteStreams[person.userId])"
            class="fs-btn"
            title="全屏观看"
            aria-label="全屏观看共享画面"
            @click="openFullscreen('remote')"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
          </button>
          <div class="tag">
            <span class="tag-name">{{ person.displayName }}</span>
            <el-icon v-if="person.muted || !hasLiveAudio(person.userId)" class="tag-ico"><Mute /></el-icon>
            <LevelRing v-else :level="remoteLevels[person.userId] || 0" />
          </div>
        </div>

        <!-- 10+ 人：+N 角标磁贴 -->
        <div
          v-if="hiddenRemoteCount > 0"
          class="tile more-tile"
          role="button"
          tabindex="0"
          :aria-label="`还有 ${hiddenRemoteCount} 人，查看全部参与者`"
          @click="openDrawer('participants')"
          @keydown.enter="openDrawer('participants')"
        >
          <span class="more-num">+{{ hiddenRemoteCount }}</span>
          <span class="more-text">查看全部</span>
        </div>

        <!-- 屏幕共享 -->
        <div v-if="currentScreenShare" class="tile screen">
          <video ref="screenVideoRef" autoplay playsinline :muted="true"></video>
          <AnnotationLayer
            :session="localInk"
            :allow-clear="isHost" :allow-undo="!!localInk.share" :presenter="!!localInk.share" :name-for="getParticipantName"
            :active="annoEnabled"
            :broadcast="broadcastAnno"
            :owner-id="sfuPeerId"
            @done="annoEnabled = false"
          />
          <button class="fs-btn snap-btn" @click="book?.snap()" title="截图到随记 · Alt + X">截图</button>
          <span class="share-badge">共享中</span>
          <button class="fs-btn" title="全屏观看" aria-label="全屏观看我的共享" @click="openFullscreen('local')">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
          </button>
          <div class="tag"><span class="tag-name">本机预览{{ feedbackLabel }}</span></div>
        </div>
      </div>

      <!-- 空房等待态：克制，不常驻营销卡；邀请操作统一收进顶栏「邀请」入口 -->
      <div v-if="!boardOpen && isAlone && connState === 'connected'" class="guide">
        <p class="guide-title">等待伙伴加入</p>
        <p class="guide-sub">点右上角的邀请，把会议分享出去</p>
        <div class="mic-test" v-if="!micDenied && (!isHosted || holdsFloor)">
          <span class="mic-test-label">麦克风测试</span>
          <div class="meter"><div class="meter-fill" :style="{ width: (micLevel * 100).toFixed(1) + '%' }"></div></div>
          <span class="mic-test-hint">说句话试试</span>
        </div>
      </div>

      <!-- 重连失败 -->
      <div v-if="connState === 'failed'" class="failed">
        <p class="failed-title">{{ failureTitle }}</p>
        <p class="failed-sub">{{ failureDetail }}</p>
        <div class="failed-actions">
          <button v-if="!permissionLost" class="btn-primary" @click="manualReconnect">重新连接</button>
          <button v-if="!permissionLost" class="btn-ghost" @click="reloadPage">刷新页面</button>
          <button class="btn-ghost" @click="router.push('/')">返回首页</button>
        </div>
      </div>
    </main>

    <!-- 会中各面板共享一个抽屉 -->
    <aside
      ref="drawerRef"
      class="drawer"
      :class="{ open: drawerOpen, 'chat-open': drawerTab === 'chat', 'settings-open': drawerTab === 'settings',
        'notes-open': drawerTab === 'notes' || drawerTab === 'book' }"
      :inert="!drawerOpen"
      :style="drawerStyle"
      role="dialog"
      :aria-label="drawerLabel"
      :aria-hidden="!drawerOpen"
      tabindex="-1"
    >
      <div
        class="drawer-grip"
        aria-hidden="true"
        @pointerdown="onSheetDown"
        @pointermove="onSheetMove"
        @pointerup="onSheetUp"
        @pointercancel="onSheetUp"
      ></div>
      <div class="drawer-head">
        <h2 class="drawer-title">{{ drawerLabel }}</h2>
        <button type="button" class="drawer-close" data-testid="drawer-close" aria-label="关闭面板" @click="drawerOpen = false"><el-icon><Close /></el-icon></button>
      </div>

      <!-- 参与者 -->
      <div v-show="drawerTab === 'participants'" class="drawer-list">
        <div class="p-row me">
          <span class="p-avatar">{{ avatarChar(displayName) }}</span>
          <span class="p-name">{{ displayName }}（我）</span>
          <el-icon v-if="!micLive" class="p-ico off"><Mute /></el-icon>
          <el-icon v-else class="p-ico on"><Microphone /></el-icon>
        </div>
        <div v-for="p in participants" :key="p.userId" class="p-row">
          <span class="p-avatar">{{ avatarChar(p.displayName) }}</span>
          <span class="p-name">{{ p.displayName }}</span>
          <el-icon v-if="p.muted" class="p-ico off"><Mute /></el-icon>
        </div>
      </div>

      <!-- 主持式：发言权 / 共享权（权利显示 + 举手/申请 + 让出/转交 + 主持人审批/模式） -->
      <div v-show="drawerTab === 'floor'" class="drawer-list floor-panel">
        <div v-if="isHosted" class="floor-sec">
          <div class="floor-sec-title">我的状态</div>
          <div class="floor-me">
            <span class="floor-state" :class="{ live: holdsFloor }">{{ holdsFloor ? (hostedMicOn ? '发言中' : '已获发言权') : (handRaised ? '已举手' : '收听中') }}</span>
            <span v-if="holdsScreen || screenRequested" class="floor-state" :class="{ live: holdsScreen }">{{ holdsScreen ? (isScreenSharing ? '共享中' : '已获共享权') : '已申请共享' }}</span>
          </div>
          <div class="floor-actions">
            <button v-if="!holdsFloor" class="mini-btn" :class="{ on: isHost ? hostedMicOn : handRaised }" @click="isHost ? toggleHostedMic() : toggleHand()">{{ isHost ? '开始发言' : (handRaised ? '取消举手' : '举手发言') }}</button>
            <template v-else>
              <button class="mini-btn" :class="{ on: hostedMicOn }" @click="toggleHostedMic">{{ hostedMicOn ? '关闭麦克风' : '打开麦克风' }}</button>
              <button class="mini-btn ghost" @click="yieldFloorTo()">让出发言权</button>
            </template>
            <button v-if="!holdsScreen" class="mini-btn" :class="{ on: isHost ? isScreenSharing : screenRequested }" @click="isHost ? onShareButton() : toggleScreenRequest()">{{ isHost ? '开始共享' : (screenRequested ? '取消共享申请' : '申请共享') }}</button>
            <template v-else>
              <button class="mini-btn" :class="{ on: isScreenSharing }" @click="onShareButton">{{ isScreenSharing ? '停止共享' : '开始共享' }}</button>
              <button class="mini-btn ghost" @click="yieldScreenTo()">让出共享权</button>
            </template>
          </div>
          <div v-if="holdsFloor && transferTargets.length" class="floor-transfer">
            <span class="floor-transfer-label">转交发言权</span>
            <button v-for="t in transferTargets" :key="'f' + t.id" class="mini-btn ghost" @click="yieldFloorTo(t.id)">{{ t.displayName }}</button>
          </div>
          <div v-if="holdsScreen && transferTargets.length" class="floor-transfer">
            <span class="floor-transfer-label">转交共享权</span>
            <button v-for="t in transferTargets" :key="'s' + t.id" class="mini-btn ghost" @click="yieldScreenTo(t.id)">{{ t.displayName }}</button>
          </div>
        </div>

        <div v-if="isHosted" class="floor-sec">
          <div class="floor-sec-title">当前持有</div>
          <div class="floor-holder">
            <span class="fh-label">发言</span>
            <span class="fh-name">{{ floorHolderName || '无人' }}</span>
            <button v-if="isHost && floorHolderId != null" class="mini-btn danger" @click="revokeFloor">撤销</button>
          </div>
          <div class="floor-holder">
            <span class="fh-label">共享</span>
            <span class="fh-name">{{ screenHolderName || '无人' }}</span>
            <button v-if="isHost && screenHolderId != null" class="mini-btn danger" @click="revokeScreen">撤销</button>
          </div>
          <div v-if="!mediaApplied" class="floor-warn">策略同步中：媒体限制尚未生效</div>
        </div>

        <div v-if="isHosted && isHost" class="floor-sec">
          <div class="floor-sec-title">举手发言 <span class="floor-count">{{ hands.length }}</span></div>
          <div v-if="!hands.length" class="floor-empty">暂无举手</div>
          <div v-for="h in hands" :key="h.participantId" class="floor-req">
            <span class="fr-name">{{ h.displayName }}</span>
            <button class="mini-btn" @click="grantFloorTo(h.participantId)">批准</button>
            <button class="mini-btn ghost" @click="denyFloorTo(h.participantId)">拒绝</button>
          </div>
          <div class="floor-sec-title">共享申请 <span class="floor-count">{{ screenRequests.length }}</span></div>
          <div v-if="!screenRequests.length" class="floor-empty">暂无申请</div>
          <div v-for="s in screenRequests" :key="s.participantId" class="floor-req">
            <span class="fr-name">{{ s.displayName }}</span>
            <button class="mini-btn" @click="grantScreenTo(s.participantId)">批准</button>
            <button class="mini-btn ghost" @click="denyScreenTo(s.participantId)">拒绝</button>
          </div>
        </div>

        <div v-if="isHost" class="floor-sec">
          <div class="floor-sec-title">会议模式</div>
          <div class="mode-switch" role="group" aria-label="会议模式">
            <button class="mode-opt" :class="{ on: !isHosted }" :disabled="modeBusy" @click="switchMode('open')">自由讨论</button>
            <button class="mode-opt" :class="{ on: isHosted }" :disabled="modeBusy" @click="switchMode('hosted')">主持会议</button>
          </div>
          <p class="mode-note">自由讨论：多人自由发言。主持会议：按发言权组织，单人发言 / 单人共享。</p>
        </div>
      </div>

      <div v-show="drawerTab === 'chat'" class="drawer-list drawer-chat" data-testid="slot-chat">
        <ChatPanel
          ref="chatPanel"
          :members="chatMembers"
          :self-participant-id="participantId"
          :supported="chatSupported"
          :gaps="chatGaps"
          :open="drawerOpen && drawerTab === 'chat'"
          :connected="joined && connState === 'connected'"
          @send="onChatSend"
          @ack="onChatAck"
          @public-message="showPublicBubble"
        />
      </div>

      <div v-show="drawerTab === 'book'" class="drawer-list settings-panel">
        <Notebook v-if="joined && authStore.userId" ref="book" live :key="authStore.userId + '/' + roomId"
          :room="String(roomId)" :name="room?.roomName || '会议'" :account="authStore.userId"
          :visible="drawerOpen && drawerTab === 'book'" :video="noteVideo" :tab-keys="tabKeys" :can-dictate="canDictate"
          @busy="dictating = $event" @saved="shotSaved" @failed="shotFailed" />
      </div>
      <div v-show="drawerTab === 'notes'" class="drawer-list settings-panel">
        <PersonalCaptions v-if="joined" :read="personalTurns" :peer="sfuPeerId" :bundled="bundled" :connected="connState === 'connected'"
          @rows="showRows" @state="captionState = $event" @ready="drawerTab === 'notes' && (drawerOpen = false)" />
      </div>

      <div v-show="drawerTab === 'settings'" class="drawer-list settings-panel" data-testid="settings-panel">
        <nav class="settings-nav" aria-label="设置类别">
          <button v-for="tab in settingsTabs" :key="tab.id" type="button" :class="{ active: settingsTab === tab.id }" :aria-pressed="settingsTab === tab.id" @click="settingsTab = tab.id">{{ tab.name }}</button>
        </nav>
        <section v-show="settingsTab === 'audio'" class="set-sec">
          <h3 class="set-title">声音设备</h3>
          <p v-if="companionAudio">音频已交给其他设备。可在通用设置中收回。</p>
          <label v-if="outputState.supported" class="output-select">会议声音输出
            <select :value="outputState.selected" @change="chooseOutput($event.target.value)">
              <option value="default">跟随系统</option>
              <option v-for="(d,i) in usableOutputs" :key="d.deviceId" :value="d.deviceId">{{ d.label || '输出设备 ' + (i+1) }}</option>
            </select>
          </label>
          <p v-else class="set-note">浏览器无法控制系统输出。拔耳机前请先静音。</p>
          <button v-if="outputLost" class="mini-btn" @click="chooseOutput('default')">确认使用系统输出</button>
          <DeviceTestPanel v-else-if="!companionAudio && !transferring && !receiving"
            :custom-output="outputState.selected !== 'default'"
            :sfu="sfuClient"
            :active="drawerOpen && drawerTab === 'settings' && settingsTab === 'audio'"
            :mic-level="micLevel"
            :mic-peak="micPeak"
            :diag-ctx="diagCtx"
            :diag-track="diagTrack"
            :diag-device="diagDevice"
            :is-muted="!micLive"
            :device-line="inputDeviceText"
            :mic-denied="micDenied"
            :profile="audioProfile"
            :speaker-muted="speakerMuted"
            :watch-mode="watchMode"
            :get-audio-ctx="ensureLevelCtx"
            @mic-switched="onMicSwitched"
            @retry-mic="retryMic"
            @set-profile="onAudioProfile"
            @toggle-speaker="toggleSpeaker"
            @toggle-watch="toggleWatch"
          />
        </section>
        <section v-show="settingsTab === 'audio'" class="set-sec">
          <h3 class="set-title">同屋音频</h3>
          <p class="set-note">两台设备在同一房间外放时，麦克风和扬声器会连成回路。啸叫提示只说明听到了持续尖声，不能证明你们在同一个房间，也不会根据 IP 或账号下结论。</p>
          <p class="howl-note" data-testid="howl-effect">{{ howlEffectText }}</p>
          <button
            v-if="audioDiagnostics"
            type="button"
            class="set-row"
            data-testid="audio-diagnostics-export"
            @click="downloadAudioDiagnostics"
          >导出音频诊断</button>
        </section>
        <section v-show="settingsTab === 'network'" id="connection-settings" class="set-sec">
          <h3 class="set-title">网络与连接</h3>
          <p v-if="progressInfo.unknown.length" class="set-note">部分音轨无法对应到成员，声音状态待测。</p>
          <ConnectionDiagnostics
            :sfu="sfuClient"
            :live="joined && !pwGate"
            :active="drawerOpen && drawerTab === 'settings' && settingsTab === 'network'"
            :link-state="connState"
            :playback-blocked="blockedCount > 0"
            :room-id="roomId"
            :notice="techHint"
            @reading="onLinkReading"
          />
        </section>
        <DeviceHub v-show="settingsTab === 'general'" ref="deviceHub" :enabled="deviceEnabled"
          :room="roomId" :peer="sfuPeerId" :ready="connState === 'connected' && joined && !receiving"
          :source="currentScreenShare || remoteStreams[sharingPeerId]" :can-talk="deviceCanTalk()"
          :can-listen="!watchMode" :can-draw="!pausedByHost"
          :streams="() => Object.values(remoteStreams)" :silence="silenceForDevice" :input="deviceInput"
          :ink="deviceInk" :handover="handover" @audio="companionAudio = $event" />
        <RoomGovernance v-if="drawerOpen && drawerTab==='settings' && settingsTab==='general' && joined" :room-id="roomId" @changed="refreshFloorAndNames" />
        <button v-if="settingsTab === 'general' && joined" type="button" class="set-row" @click="openNotes()">个人字幕与翻译</button>
        <section class="set-sec settings-preferences" v-show="settingsTab === 'general'">
          <label class="setting-toggle"><span>Tab 操作随记<small>关闭后可用 Tab 导航，用 Alt + N 打开随记</small></span><input v-model="tabKeys" type="checkbox" role="switch"></label>
          <h3 class="set-title">消息提醒</h3>
          <label class="setting-toggle"><span>本机显示公屏消息<small>新群聊消息在左下角短暂显示</small></span><input v-model="publicChatPopups" type="checkbox" role="switch" /></label>
          <div class="popup-style-picker">
            <div class="popup-style-controls" role="group" aria-label="会议提醒样式" data-testid="public-popup-style">
              <button v-for="option in popupStyleOptions" :key="option.value" type="button" class="popup-style-option"
                :class="{ selected: publicChatPopupStyle === option.value }" :aria-label="option.label" :aria-pressed="publicChatPopupStyle === option.value"
                :disabled="!isHost || !popupStyleReady || popupStyleBusy"
                :data-testid="'public-popup-style-' + option.value" @click="changePublicPopupStyle(option.value)">
                <span class="popup-style-example" :class="'chat-floats--' + option.value" aria-hidden="true">
                  <span class="chat-float-item">
                    <span v-if="option.value === 'rail'" class="chat-float-mark"></span>
                    <span class="chat-float-copy"><strong>Alex</strong><span class="chat-float-text">收到</span></span>
                  </span>
                </span>
              </button>
            </div>
          </div>
        </section>
        <section class="set-sec" v-show="settingsTab === 'general'">
          <h3 class="set-title">会议模式</h3>
          <div v-if="isHost" class="mode-switch" role="group" aria-label="会议模式">
            <button type="button" class="mode-opt" :class="{ on: !isHosted }" :disabled="modeBusy" @click="switchMode('open')">自由讨论</button>
            <button type="button" class="mode-opt" :class="{ on: isHosted }" :disabled="modeBusy" @click="switchMode('hosted')">主持会议</button>
          </div>
          <p v-else class="set-note">当前是{{ isHosted ? '主持会议' : '自由讨论' }}。只有主持人可以切换。</p>
          <p class="mode-note">自由讨论：多人自由发言。主持会议：按发言权组织，单人发言、单人共享。切换不会重建房间，也不会自动打开麦克风。</p>
        </section>
      </div>
    </aside>

    <!-- 仅收到的公屏消息；私聊始终留在聊天面板 -->
    <TransitionGroup v-if="publicChatPopups && !fullscreenShare && !(drawerOpen && drawerTab === 'chat')" name="chat-float" tag="div" class="chat-floats" :class="'chat-floats--' + publicChatPopupStyle" aria-hidden="true">
      <div v-for="message in publicBubbles" :key="message.key" class="chat-float-item">
        <span v-if="publicChatPopupStyle === 'rail'" class="chat-float-mark" aria-hidden="true"></span>
        <div class="chat-float-copy"><strong>{{ message.name }}</strong><span class="chat-float-text">{{ message.text }}</span></div>
      </div>
    </TransitionGroup>
    <!-- 控制坞 -->
    <footer class="dock-wrap">
      <div class="dock" role="toolbar" aria-label="会议控制">
        <!-- 主持式未获发言权的普通成员：举手 / 取消举手（房主直接点麦克风自获权） -->
        <button
          v-if="isHosted && !holdsFloor && !isHost"
          class="dock-btn"
          :class="{ on: handRaised }"
          :title="handRaised ? '取消举手' : '举手发言'"
          :aria-pressed="handRaised"
          aria-label="举手发言"
          @click="toggleHand"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>
        </button>
        <!-- 开放模式 或 主持式已获发言权：麦克风（获权不自动开，由此按钮显式开关） -->
        <button
          v-else
          class="dock-btn"
          :class="micLive ? 'live' : 'off'"
          :title="micTitle"
          :aria-pressed="micLive"
          aria-label="麦克风"
          @click="onMicButton"
        >
          <el-icon :size="20"><Mute v-if="!micLive" /><Microphone v-else /></el-icon>
        </button>
        <button
          class="dock-btn"
          :class="speakerMuted ? 'muted' : 'live'"
          :title="speakerMuted ? '打开扬声器' : '扬声器静音'"
          :aria-pressed="speakerMuted"
          aria-label="扬声器静音"
          @click="toggleSpeaker"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path v-if="!speakerMuted" d="M16 9a5 5 0 0 1 0 6"/><path v-if="speakerMuted" d="m17 9 5 6M22 9l-5 6"/></svg>
        </button>
        <button
          class="dock-btn share-btn"
          :class="{ warn: isScreenSharing, blocked: screenShareBlocked, on: isHosted && !holdsScreen && screenRequested }"
          :title="shareLabel.title"
          :aria-pressed="isScreenSharing"
          :aria-disabled="screenShareBlocked"
          data-testid="share-btn"
          :aria-label="shareLabel.title"
          @click="onShareButton"
        >
          <el-icon :size="20"><Monitor /></el-icon>
          <span class="share-label">{{ shareLabel.visible }}</span>
        </button>
        <button v-if="joined && boardSupported" class="dock-btn board-dock" type="button"
          data-testid="board-btn" title="白板" aria-label="白板" :aria-pressed="boardOpen"
          :class="{ on: boardOpen, unread: boardUnread }" @click="toggleBoard">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21l2-4m6 4-2-4M6 12l4-4 3 3 5-5"/>
          </svg>
          <span>白板</span>
        </button>
        <button
          v-if="joined"
          type="button"
          class="dock-btn chat-dock"
          :class="{ on: drawerOpen && drawerTab === 'chat' }"
          data-testid="chat-btn"
          :aria-label="chatUnread ? `聊天，${chatUnread} 条未读` : '聊天'"
          :aria-expanded="drawerOpen && drawerTab === 'chat'"
          title="聊天"
          @click="toggleDrawer('chat')"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v13h-9l-5 4v-4H4z"/><path d="M8 9h8M8 13h5"/></svg>
          <span class="chat-dock-label">聊天</span>
          <span v-if="chatUnread" class="dtab-badge chat-dock-badge" data-testid="chat-unread" aria-hidden="true">{{ chatUnread }}</span>
        </button>
        <button
          v-if="!boardOpen && (currentScreenShare || sharingPeerId)"
          class="dock-btn"
          :class="{ on: annoEnabled }"
          title="互动批注"
          :disabled="pausedByHost"
          :aria-pressed="annoEnabled"
          aria-label="互动批注"
          @click="annoEnabled = !annoEnabled"
        >
          <el-icon :size="20"><Brush /></el-icon>
        </button>
        <div v-if="isScreenSharing" class="share-quality" role="group" aria-label="共享画质">
          <button
            v-for="p in SHARE_PROFILES"
            :key="p.key"
            class="sq-btn"
            :class="{ on: shareProfile === p.key }"
            :title="p.hint"
            :aria-pressed="shareProfile === p.key"
            :disabled="changingProfile"
            @click="setShareProfile(p.key)"
          >{{ p.label }}</button>
        </div>
        <button v-if="joined" type="button" class="dock-btn note-dock" :title="tabKeys ? '会议随记 · Tab' : '会议随记 · Alt + N'" aria-label="会议随记"
          :class="{ on: drawerOpen && drawerTab === 'book' }" @click="toggleDrawer('book')">随记</button>
        <button v-if="joined && isHost" class="dock-btn record-action" type="button" :class="{ recording:notesRecording }"
          :disabled="connState !== 'connected' || ['requesting','closing'].includes(notesPhase)" @click="toggleTranscript"
          :title="bundled ? '逐字稿保存在此设备' : '仅转录已同意的发言，逐字稿保存在当前浏览器。首次使用约 165 MB。'">{{ recordingLabel }}</button>
        <button v-if="joined" type="button" class="dock-btn caption-dock"
          :class="{ on: captionState || (drawerOpen && drawerTab === 'notes') }" title="个人字幕与翻译" aria-label="个人字幕与翻译"
          :aria-pressed="captionState === 'on'" @click="openNotes()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="23" height="23" aria-hidden="true">
            <rect x="2" y="4" width="20" height="16" rx="4"/><path d="M11 10a3 3 0 1 0 0 4m7-4a3 3 0 1 0 0 4"/>
          </svg>
          <span>{{ captionState === 'loading' ? '加载中' : '字幕与翻译' }}</span>
        </button>
        <span class="dock-sep"></span>
        <button class="leave-btn" @click="leaveMeeting">离开</button>
        <button v-if="isHost" class="leave-btn danger" @click="endMeeting">结束会议</button>
      </div>
    </footer>

    <!-- 全屏观看共享画面：视口级原生呈现，消除磁贴缩放损失（object-fit:contain 保内容比例） -->
    <div v-if="fullscreenShare" ref="fsOverlayRef" class="fs-overlay">
      <div ref="shareStage" class="fs-stage" v-on="annoEnabled ? {} : view.gestures">
        <video ref="fsVideoRef" autoplay playsinline :muted="true" :style="planeStyle"></video>
        <canvas ref="still" v-show="frozenInk" class="still" :style="planeStyle" />
        <AnnotationLayer
          :session="frozenInk || fsInk"
          :fixed="frozenInk ? still : null" :plane-style="planeStyle"
          :allow-clear="!!frozenInk || isHost" :allow-undo="!!frozenInk || !!fsInk.share"
          :presenter="!frozenInk && fullscreenShare.kind==='local' && !!localInk.share" :name-for="getParticipantName"
          :active="annoEnabled"
          :broadcast="broadcastFullscreenAnno"
          :owner-id="sfuPeerId"
          @done="annoEnabled = false"
        />
      </div>
      <div class="fs-bar">
        <span class="fs-title">{{ fullscreenTitle }}{{ fullscreenShare.kind==='local' ? feedbackLabel : '' }}</span>
        <div class="fs-actions">
          <button class="fs-act" aria-label="缩小" :disabled="scale<=1" @click="view.zoom(scale/1.5)">−</button>
          <button class="fs-act" aria-label="恢复原始尺寸" @click="view.reset">{{ Math.round(scale*100) }}%</button>
          <button class="fs-act" aria-label="放大" :disabled="scale>=6" @click="view.zoom(scale*1.5)">＋</button>
          <button class="fs-act" :class="{on:!!frozenInk}" @click="toggleFreeze">{{ frozenInk ? '回到直播 · 已停 '+elapsed+'s' : '直播中 · 固定画面' }}</button>
          <button v-if="fullscreenShare.kind==='remote' && remoteInk.share && !frozenInk" :disabled="pausedByHost || blurSent" class="fs-act" @click="reportBlur">{{ blurSent ? '已反馈' : '看不清' }}</button>
          <button class="fs-act" @click="book?.snap()">{{ shotMessage || '截图' }}</button>
          <button
            class="fs-act"
            :class="{ on: annoEnabled }"
            :disabled="pausedByHost && !frozenInk"
            :aria-pressed="annoEnabled"
            @click="annoEnabled = !annoEnabled"
          >{{ frozenInk ? '仅本机批注' : '批注' }}</button>
          <button class="fs-act strong" @click="closeFullscreen">退出全屏</button>
        </div>
      </div>
    </div>

    </template>

    <!-- 邀请弹层：点顶栏「邀请」后才展示会议号 / 链接 / 复制（唯一邀请操作面，不常驻） -->
    <div v-if="inviteOpen" class="invite-overlay" @click.self="closeInvite">
      <div class="invite-dialog" role="dialog" aria-modal="true" aria-label="邀请伙伴加入">
        <div class="invite-head">
          <h3 class="invite-title">邀请入会</h3>
          <button class="invite-x" aria-label="关闭" @click="closeInvite">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
          </button>
        </div>
        <div class="invite-row">
          <span class="ir-label">会议号</span>
          <span class="ir-value mono">{{ formatRoomId(roomId) }}</span>
          <button class="ir-copy" :class="{ ok: roomIdCopied }" @click="copyRoomId">
            <el-icon v-if="roomIdCopied"><Check /></el-icon>{{ roomIdCopied ? '已复制' : '复制' }}
          </button>
        </div>
        <div class="invite-row">
          <span class="ir-label">邀请链接</span>
          <span class="ir-value link" :title="inviteLink">{{ inviteLink || '生成中…' }}</span>
          <button class="ir-copy" :class="{ ok: inviteCopied }" :disabled="!inviteLink" @click="copyInvite">
            <el-icon v-if="inviteCopied"><Check /></el-icon>{{ inviteCopied ? '已复制' : '复制' }}
          </button>
        </div>
        <div class="invite-friends" data-testid="slot-friends-invite">
          <InviteComposer
            ref="inviteComposer"
            :room-id="roomId"
            :friends="inviteFriends"
            :max="Math.max(1, (room?.maxParticipants || 20) - 1)"
            :disabled="inviteFriendsLoading"
            :sending="inviteSending"
            @send="sendFriendInvite"
          />
          <p v-if="inviteFriendsLoading" class="invite-tip" role="status">正在加载好友…</p>
          <p v-else-if="inviteError" class="invite-tip" role="alert">{{ inviteError }}</p>

          <button v-if="inviteFriendsCursor" type="button" class="ir-copy" :disabled="inviteFriendsLoading || inviteSending" @click="loadInviteFriends(inviteFriendsCursor)">更多好友</button>
        </div>

      </div>
    </div>
  </div>
</template>

<script setup>
import { formatSchedule } from '@/utils/schedule'
import { usePageFailure } from '@/utils/failure'
import { ref, shallowRef, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import LiveCaptions from '@/components/LiveCaptions.vue'
import PersonalCaptions from '@/components/PersonalCaptions.vue'
import { meetingRecorder } from '@/captions/meeting'
import { approvedTurns, openTurns, resolveTurn, retryNotesSync } from '@/utils/local-notes'
import { useRoute, useRouter } from 'vue-router'
import { toast, confirmBox } from '@/utils/feedback'
import { useMeetingStore } from '@/stores/meeting'
import { api, useAuthStore } from '@/stores/auth'
import { SFUClient } from '@/utils/sfu-client'
import { classifyApiError, countExpectedAudioSenders, problem } from '@/utils/connection-diagnostics'
import { inviteUrl, loadPublicConfig } from '@/utils/public-config'
import { copyText } from '@/utils/copy-text'
import { createRosterSession, rosterFromSnapshot, rosterRemove, rosterUpsert } from '@/utils/roster'
import Notebook from '@/notebook/Notebook.vue'
import { notebookKeys } from '@/notebook/keys'
import MeetingWhiteboard from '@/components/MeetingWhiteboard.vue'
import { useShareView } from '@/composables/useShareView'
import { createAnnotationSession } from '@/utils/annotation-session'
import AnnotationLayer from '@/components/AnnotationLayer.vue'
import LevelRing from '@/components/LevelRing.vue'
import { formatKbps, formatLoss, formatMillis, networkQualityView } from '@/utils/network-quality'
import DeviceHub from '@/devices/DeviceHub.vue'
import { deviceHeaders, takeTransfer, exchange as deviceExchange } from '@/devices/link'
import { applyOpenMic } from '@/utils/mic-preference'
import DeviceTestPanel from '@/components/DeviceTestPanel.vue'
import ConnectionDiagnostics from '@/components/ConnectionDiagnostics.vue'
import ChatPanel from '@/components/ChatPanel.vue'
import InviteComposer from '@/components/friends/InviteComposer.vue'
import { sendInvitations, PAGE_LIMIT } from '@/utils/friends-api'
import { shareDockLabel } from '@/utils/share-control'
import { useAudioLevels } from '@/composables/useAudioLevels'
import { useViewport } from '@/composables/useViewport'
import { useMediaPlayback } from '@/composables/useMediaPlayback'
import { detectCapabilities } from '@/utils/capabilities'
import { mediaErrorInfo } from '@/utils/mediaErrors'
import { loadAudioProfile, loadMicPreference, micStatusLine, rejoinAudioPlan, saveAudioProfile } from '@/utils/mic-preference'
import MeetingPrep from '@/components/MeetingPrep.vue'
import RoomGovernance from '@/components/RoomGovernance.vue'
import { watchOutput } from '@/utils/output-watch'
import { remoteAudioElement, routeMuted } from '@/utils/playback-routes'
import { createHowlGuard } from '@/utils/howl-guard'
import { RISK_NOTICE, audioDiagnosticsEnabled, audioIntent, createFeedbackRisk, feedbackRiskActions, protectionNotice } from '@/utils/feedback-risk'
import { createAudioGate } from '@/utils/audio-gate'
import { liveAudioTrack, remoteAudible } from '@/utils/remote-audible'
import { formatRoomId } from '@/utils/roomId'

const showFailure = usePageFailure()
const route = useRoute()
const router = useRouter()
const meetingStore = useMeetingStore()
const authStore = useAuthStore()
const caps = detectCapabilities()
// 动态视口：把 visualViewport 实测高度/键盘侵占写入 --vvh/--vvtop/--kbd（CSS 消费）
const { isMedium, isCompact } = useViewport()
const linkReading = ref(null)
function onLinkReading(reading) { linkReading.value = reading }

const roomId = ref(route.params.roomId)
const deviceHub = ref(null)
const deviceEnabled = ref(false)
const companionAudio = ref(false)
const transferring = ref(false)
const receiving = ref(takeTransfer(roomId.value))
const room = ref(null)
const displayName = ref('')
const joinToken = ref('')
const participantId = ref(null)
const isHost = ref(false)
// 登录前置由路由守卫保证（router/index.js），进到此页必有 token

// ---- 私密会议密码门（hasPassword 时先过门再 join，不过门不占参会名额）----
const pwGate = ref(false)
const pwInput = ref('')
const pwShow = ref(false)
const pwError = ref('')
const pwJoining = ref(false)
const pwInputRef = ref(null)

const participants = ref([])
const rosterSession = createRosterSession()
const remoteStreams = ref({})
// 元素登记表必须是普通对象（非 ref）：函数 ref 在每次 patch 都会被 Vue 调用，
// 若登记表是反应式的，patch 期间读写它会把组件重新置脏 → 无限渲染。
const videoEls = {}
const audioEls = {}

// 远端媒体播放韧性：每个远端 peer 都有音频输出元素（纯音频也听得到），
// 自动播放被挡/iOS 中断时登记 blocked，手势或回到前台逐个重试（见 useMediaPlayback）。
const { blockedCount, recount: recountPlayback, attach: attachPlayback, detach: detachPlayback, nudge: nudgePlayback, isBlocked: playbackBlocked } = useMediaPlayback()
const audioGate = createAudioGate()
const meteredStreams = new WeakSet()

// v-for 内的函数 ref 按 peer 缓存，保持身份稳定（电平引擎 20fps 重渲染，内联箭头每帧新身份）。
// 但稳定身份并不够：Vue 对函数 ref 每次 patch 都会调用，故 setXxxRef 内必须做幂等守卫，
// 同一元素重复登记时直接返回，绝不重挂 srcObject（否则 pause/play→blockedCount 回写→无限渲染）。
const audioRefSetters = new Map()
const videoRefSetters = new Map()
function audioRefFor(userId) {
  let fn = audioRefSetters.get(userId)
  if (!fn) { fn = (el) => setAudioRef(userId, el); audioRefSetters.set(userId, fn) }
  return fn
}
function videoRefFor(userId) {
  let fn = videoRefSetters.get(userId)
  if (!fn) { fn = (el) => setVideoRef(userId, el); videoRefSetters.set(userId, fn) }
  return fn
}

const isMuted = ref(true)
const audioProfile = ref(loadAudioProfile(localStorage))
const speakerMuted = ref(receiving.value)
const watchMode = ref(false)
const watchKey = 'flow.watch.' + roomId.value
const muteOnReloadKey = 'flow.reload.mute.' + roomId.value
try {
  if (performance.getEntriesByType('navigation')[0]?.type === 'reload' &&
      sessionStorage.getItem(muteOnReloadKey) === '1') speakerMuted.value = true
  sessionStorage.removeItem(muteOnReloadKey)
} catch { /* session storage can be disabled */ }
try { watchMode.value = sessionStorage.getItem(watchKey) === '1' } catch {}
watch(watchMode, value => {
  try {
    if (value) sessionStorage.setItem(watchKey, '1')
    else sessionStorage.removeItem(watchKey)
  } catch { /* private windows still retain the in-meeting choice */ }
}, {flush:'sync'})
const progressInfo = ref({stalled:[],unknown:[]})
const adaptLevel = ref(0)
const outputState = ref({outputs:[],selected:'default',supported:false})
const usableOutputs = computed(() => outputState.value.outputs.filter(d => d.deviceId && !['default','communications'].includes(d.deviceId)))
const outputLost = ref(false)
const routing = new Set()
const lossNotice = computed(() => {
  if (connState.value !== 'connected' || !progressInfo.value.stalled.length || watchMode.value || speakerMuted.value) return ''
  return progressInfo.value.stalled.map(getParticipantName).join('、') + ' 的音频未送达，其他成员可能仍能正常收听。'
})
const output = watchOutput({
  mediaDevices:navigator.mediaDevices,document,window,
  getElements:() => Object.values(audioEls),
  pause() { outputLost.value = true; ensureSpeakerMuted() },
  onChange(value) { outputState.value = value }
})
function openOutput() { settingsTab.value = 'audio'; openDrawer('settings') }
async function chooseOutput(id) {
  const resume = outputLost.value
  if (!await output.select(id)) return
  outputLost.value = false
  if (resume && !companionAudio.value && !transferring.value && !receiving.value) speakerMuted.value = false
  syncRemoteAudio()
}
const howlGain = ref(1)
const howlGuard = createHowlGuard()
const howlEffect = ref({ ducked: false, gain: 1, notches: [] })
const audioDiagnostics = audioDiagnosticsEnabled()
const feedbackRisk = createFeedbackRisk({
  diagnostics: audioDiagnostics,
  build: import.meta.env.VITE_FLOW_BUILD_SHA || null
})
const riskView = ref(feedbackRisk.status())
const riskWhyOpen = ref(false)
const riskNotice = RISK_NOTICE
const howlEffectText = computed(() => {
  const effect = howlEffect.value
  const notice = protectionNotice(effect)
  if (!notice) return '防啸叫保护当前未介入。'
  const notches = effect.notches.map((notch) => `${notch.hz} Hz`).join('、')
  return `${notice}。增益 ${Math.round(effect.gain * 100)}%${notches ? `，陷波 ${notches}` : ''}。`
})
const isScreenSharing = ref(false)
const currentScreenShare = ref(null)
const screenStream = ref(null)

// 抽屉状态由 drawerOpen/drawerTab 承担（见下），勿再引入独立抽屉态

const joined = ref(false)
// ---- P2：侧栏抽屉（参与者/转录 Tab 二合一，任一时刻最多开一个）----
const drawerOpen = ref(false)
const settingsTab = ref('audio')
const settingsTabs = [{ id: 'audio', name: '音频' }, { id: 'network', name: '网络' }, { id: 'general', name: '通用' }]
const drawerTab = ref('participants')
const drawerRef = ref(null)
let drawerOpener = null
const chatPanel = ref(null)
// This local-time warning belongs to the viewer, never to chat history or exports.
const chatGaps = ref([])
let disconnectedAt = null
function finishChatRecovery(catchup) {
  const start = disconnectedAt
  disconnectedAt = null
  if (!start || (catchup?.tracked && !catchup.gap)) return
  const clock = date => date.toTimeString().slice(0, 8)
  const range = clock(start) + ' – ' + clock(new Date())
  chatGaps.value = [...chatGaps.value.slice(-4), range]
  toast.warning('断线期间部分公屏消息可能缺失')
}
const chatSupported = ref(false)
const chatUnread = computed(() => chatPanel.value?.badge || '')
const publicChatPopups = ref(true)
const publicChatPopupStyle = ref('rail')
const popupStyleOptions = [{ value: 'rail', label: '微通知 · 细边' }, { value: 'glass', label: '轻透 · 浮层' }]
const popupStyleReady = ref(false)
const popupStyleBusy = ref(false)
let popupStyleGen = -1
function applyPublicPopupStyle(snapshot) {
  if (!['glass', 'caption', 'rail'].includes(snapshot?.publicPopupStyle)) return
  const nextGen = Number(snapshot.publicPopupGen)
  if (!Number.isSafeInteger(nextGen) || nextGen < popupStyleGen) return
  popupStyleGen = nextGen
  publicChatPopupStyle.value = snapshot.publicPopupStyle === 'glass' ? 'glass' : 'rail'
  popupStyleReady.value = true
}
async function changePublicPopupStyle(style) {
  if (!isHost.value || !popupStyleReady.value || popupStyleBusy.value || style === publicChatPopupStyle.value) return
  popupStyleBusy.value = true
  try {
    const snapshot = await meetingStore.floorPost(roomId.value, 'public-popup-style', { style })
    applyPublicPopupStyle(snapshot)
    if (!snapshot.mediaApplied) toast.info('已保存，正在同步给其他成员')
  } catch (e) {
    toast.error(e.message || '样式更新失败')
    refreshFloor()
  } finally {
    popupStyleBusy.value = false
  }
}

const tabKeys=ref(false)
try { tabKeys.value=localStorage.getItem('flow.tabKeys')==='on' } catch {}
watch(tabKeys, value=>{try {localStorage.setItem('flow.tabKeys',value?'on':'off')} catch {}})
try { publicChatPopups.value = localStorage.getItem('flow.publicChatPopups') !== 'off' } catch {}
watch(publicChatPopups, (value) => { try { localStorage.setItem('flow.publicChatPopups', value ? 'on' : 'off') } catch {} })
const publicBubbles = ref([])
const bubbleTimers = new Map()
let bubbleSequence = 0
function showPublicBubble(message) {
  if (!publicChatPopups.value || fullscreenShare.value || (drawerOpen.value && drawerTab.value === 'chat')) return
  const key = ++bubbleSequence
  const next = [...publicBubbles.value, { key, name: message.senderName || '参会者', text: message.text }]
  for (const old of next.slice(0, -3)) { clearTimeout(bubbleTimers.get(old.key)); bubbleTimers.delete(old.key) }
  publicBubbles.value = next.slice(-3)
  bubbleTimers.set(key, setTimeout(() => {
    publicBubbles.value = publicBubbles.value.filter(m => m.key !== key)
    bubbleTimers.delete(key)
  }, 5500))
}
onUnmounted(() => { for (const timer of bubbleTimers.values()) clearTimeout(timer); bubbleTimers.clear() })
watch([drawerOpen, drawerTab, publicChatPopups], ([open, tab, enabled]) => {
  if (!enabled || (open && tab === 'chat')) {
    for (const timer of bubbleTimers.values()) clearTimeout(timer)
    bubbleTimers.clear()
    publicBubbles.value = []
  }
})
const chatMembers = computed(() => {
  const members = new Map()
  for (const person of participants.value) {
    if (person.participantId) {
      members.set(person.participantId, { participantId: person.participantId, name: person.displayName })
    }
  }
  return [...members.values()]
})
const participantCount = computed(() => participants.value.length + 1)
const quality = computed(() => networkQualityView({
  phase: linkReading.value?.phase,
  grade: linkReading.value?.grade,
  linkState: connState.value
}))
const qualityAria = computed(() => `${quality.value.pendingLabel}，查看实时网络读数`)
const qualityOpen = ref(false)
const qualityWrap = ref(null)
function toggleQuality() { qualityOpen.value = !qualityOpen.value }
function openFullDiagnostics() {
  qualityOpen.value = false
  openConnection()
}
function onQualityPointer(event) {
  if (!qualityOpen.value) return
  const root = qualityWrap.value
  if (root && !root.contains(event.target)) qualityOpen.value = false
}
const connTitle = computed(() => {
  if (linkReading.value?.explain) return linkReading.value.explain
  if (techHint.value) return `${techHint.value.title}。${techHint.value.detail}`
  if (connState.value === 'reconnecting') return '连接中断，正在重新连接'
  return '查看网络质量'
})
const book = ref(null)
const dictating = ref(false)
const shotMessage = ref('')
let shotTimeout
function noteVideo() {
  if (fullscreenShare.value) return frozenInk.value ? still.value : fsVideoRef.value || undefined
  if (currentScreenShare.value) return screenVideoRef.value || undefined
  return sharingPeerId.value ? videoEls[sharingPeerId.value] || undefined : null
}
function showShot(result) {
  shotMessage.value = result
  clearTimeout(shotTimeout)
  shotTimeout = setTimeout(() => { shotMessage.value = '' }, 1800)
}
function shotSaved() {
  if (fullscreenShare.value) showShot('已截取')
  else toast.success('截图已插入本机随记')
}
function shotFailed(message) {
  if (fullscreenShare.value) showShot('失败')
  else toast.warning(message)
}
onUnmounted(() => clearTimeout(shotTimeout))
function canDictate() {
  return !disposed && !watchMode.value && !companionAudio.value && !transferring.value && !receiving.value && !micLive.value && !sfuClient?.audioSender?.track?.enabled && !openingMic && !micToggleBusy && !hostOpening &&
    connState.value === 'connected' && !needsApproval.value
}
const drawerLabel = computed(() => {
  if (drawerTab.value === 'book') return '会议随记'
  if (drawerTab.value === 'notes') return '个人字幕与翻译'
  if (drawerTab.value === 'settings') return '会议设置'
  if (drawerTab.value === 'floor') return '发言权'
  if (drawerTab.value === 'chat') return '聊天'
  return '参与者'
})
function focusDrawer() {
  const root = drawerRef.value
  if (!root) return
  const target = root.querySelector('.drawer-close')
  ;(target || root).focus()
}
function openDrawer(tab) {
  if (!drawerOpen.value) drawerOpener = document.activeElement
  drawerTab.value = tab
  drawerOpen.value = true
  nextTick(() => {
    if (tab==='book' && book.value && !window.matchMedia('(pointer: coarse)').matches) book.value.focus()
    else focusDrawer()
  })
}
function openNotes() {
  openDrawer('notes')
  nextTick(() => drawerRef.value?.querySelector('.personal')?.parentElement.scrollTo(0, 0))
}
function openConnection() {
  settingsTab.value = 'network'
  openDrawer('settings')
  nextTick(() => document.getElementById('connection-settings')?.scrollIntoView({ block: 'nearest' }))
}
function toggleDrawer(tab) {
  if (drawerOpen.value && drawerTab.value === tab) {
    drawerOpen.value = false
  } else {
    openDrawer(tab)
  }
}
watch(drawerOpen, (open) => {
  if (open) return
  const opener = drawerOpener
  drawerOpener = null
  // Closing the opt-in Tab shortcut must return to a real tab stop.
  // Returning to body would immediately reopen the notebook on the next Tab.
  if (drawerTab.value === 'book' && tabKeys.value &&
      (opener === document.body || opener === document.documentElement)) {
    document.querySelector('.note-dock')?.focus()
  } else if (opener && typeof opener.focus === 'function') opener.focus()
})

// ---- 底部抽屉手势：下拉把手 dismiss（仅 ≤1199 的 bottom-sheet 形态）----
// 真机移动交互，不是 CSS 缩放：手指拖把手实时跟手，松手过阈值则关闭、否则回弹。
const sheetDrag = ref(0)
let sheetStartY = 0
let sheetPointerId = null
let sheetDragging = false
const SHEET_DISMISS_PX = 80

const drawerStyle = computed(() => {
  if (isMedium.value && drawerOpen.value && sheetDrag.value > 0) {
    return { transform: `translateY(${sheetDrag.value}px)`, transition: 'none' }
  }
  return null
})
function onSheetDown(e) {
  if (!isMedium.value || !drawerOpen.value || e.isPrimary === false) return
  sheetDragging = true
  sheetPointerId = e.pointerId
  sheetStartY = e.clientY
  e.currentTarget.setPointerCapture(e.pointerId)
}
function onSheetMove(e) {
  if (!sheetDragging || e.pointerId !== sheetPointerId) return
  sheetDrag.value = Math.max(0, e.clientY - sheetStartY)
}
function onSheetUp(e) {
  if (!sheetDragging || (e && e.pointerId !== sheetPointerId)) return
  sheetDragging = false
  const dy = sheetDrag.value
  sheetDrag.value = 0 // 归零后交还 CSS transition：过阈值→收起，否则→回弹
  if (dy > SHEET_DISMISS_PX) drawerOpen.value = false
}

// ---- P2：远端屏幕共享跟踪（replaceVideoTrack 模型下，共享内容走共享者本人磁贴）----
const sharingPeerId = ref(null)

// ---- 互动批注（设计文档 §5.5）----
const boardSupported = ref(false)
const boardOpen = ref(false)
const boardUnread = ref(false)
const whiteboard = ref(null)
function toggleBoard() {
  boardOpen.value = !boardOpen.value
  if (boardOpen.value) {
    annoEnabled.value = false
    drawerOpen.value = false
    boardUnread.value = false
  }
}
function sendBoard(data) {
  sfuClient?.send({ type: 'board', data })
}
const annoEnabled = ref(false)
const localInk = shallowRef(createAnnotationSession())
const remoteInk = shallowRef(createAnnotationSession())
const inkSupported = ref(false)
const blurSent = ref(false)
const blurReports = ref(new Map())
const feedbackLabel = computed(() => {
  if (!localInk.value.share) return ''
  const reports = [...blurReports.value.values()]
  if (!reports.length) return ' · 远端画质未知'
  const dims = reports.filter(r => r.width && r.height).sort((a,b) => a.width - b.width)
  return ' · '+reports.length+' 人看不清 · '+(dims.length ? '最低实收 '+dims[0].width+'×'+dims[0].height : '远端画质未知')
})
watch(currentScreenShare, () => {
  blurReports.value.clear()
  localInk.value = createAnnotationSession(inkSupported.value && currentScreenShare.value ? crypto.randomUUID() : '')
}, {flush:'sync'})
watch(sharingPeerId, () => {
  remoteInk.value = createAnnotationSession()
  blurSent.value = false
}, {flush:'sync'})
const sfuPeerId = ref('me')
function sendInk(ink,type,payload = {}, except) {
  deviceHub.value?.relay({stroke:{type,...payload},from:sfuPeerId.value}, except)
  sfuClient?.broadcast(type, ink.share ? {...payload,share:ink.share,rev:ink.rev} : payload)
}
function broadcastAnno(type, payload) {
  sendInk(currentScreenShare.value ? localInk.value : remoteInk.value, type, payload)
}
function broadcastRemoteAnno(type,payload) { sendInk(remoteInk.value, type, payload) }
function broadcastFullscreenAnno(type,payload) {
  if (!frozenInk.value) sendInk(fsInk.value,type,payload)
}
function reportBlur() {
  const v = fsVideoRef.value
  if (!remoteInk.value.share || !v) return
  sendInk(remoteInk.value,'anno-feedback',{width:v.videoWidth,height:v.videoHeight})
  blurSent.value = true
}
function routeAnno(data,from = sfuPeerId.value) {
  if (data.type === 'anno-feedback') {
    if (data.share && data.share === localInk.value.share) blurReports.value.set(from,data)
    return
  }
  const target = currentScreenShare.value && (data.share || '') === localInk.value.share
    ? localInk.value : sharingPeerId.value && remoteInk.value
  if (!target || (data.share || '') !== target.share || (target.share && data.rev !== target.rev)) return
  target.receive(data,from)
  deviceHub.value?.relay({stroke:{...data,share:''},from})
}

// ---- P1 状态系统（设计文档 5.2 状态表）----
const connState = ref('connecting') // connecting | connected | reconnecting | failed
const micDenied = ref(false)
const permissionLost = ref(false)
const failureTitle = ref('连接已断开')
const failureDetail = ref('多次重连未成功，请检查网络后重试')
const connHint = ref(null)
// 只有实际影响使用的故障才占横幅：媒体静默（状态机已保证存在预期发送者）与
// 非安全上下文（麦克风被浏览器禁采）。技术性提示收进顶栏「连接详情」入口。
const passiveHint = computed(() => {
  const code = connHint.value?.code
  if (code === 'insecure_context' || code === 'media_silent') {
    return connHint.value
  }
  return null
})
const techHint = computed(() => {
  const code = connHint.value?.code
  if (code === 'ice_config' || code === 'websocket_dropped') {
    return connHint.value
  }
  return null
})
const micHint = computed(() => {
  const code = connHint.value?.code
  if (code === 'permission_denied' || code === 'device_missing' || code === 'device_busy' || code === 'device_failed') {
    return `${connHint.value.title}。${connHint.value.detail}`
  }
  return '无法使用麦克风：请在浏览器地址栏允许权限后重试'
})

// 屏幕共享能力降级（设计文档铁律 2：状态可见，不静默藏按钮）
const screenShareBlocked = computed(() => !!caps.screenShareBlock)
const screenBlockText = computed(() => {
  switch (caps.screenShareBlock) {
    case 'mobile': return '手机浏览器不开放主动共享屏幕；你仍可观看他人共享并批注，发起共享请用桌面端'
    case 'insecure': return '屏幕共享需要 HTTPS 安全连接，请改用 HTTPS 访问'
    case 'unsupported': return '此浏览器不支持屏幕共享（getDisplayMedia 不可用）'
    default: return ''
  }
})

// 网格布局算法（设计文档 5.2 布局表）
const tileCount = computed(
  () => 1 + participants.value.length + (currentScreenShare.value ? 1 : 0)
)
const gridClass = computed(() => {
  // 本地或远端任一共享激活 → 主讲视图（共享磁贴占主区）
  if (currentScreenShare.value || sharingPeerId.value) return 'layout-presenter'
  const n = tileCount.value
  if (n <= 1) return 'layout-1'
  if (n === 2) return 'layout-2'
  if (n <= 4) return 'layout-4'
  if (n <= 9) return 'layout-9'
  return 'layout-many'
})
// 10+ 人时只渲染前 9 个远端，其余进 +N 角标
const visiblePeople = computed(() => {
  if (gridClass.value !== 'layout-many') return participants.value
  return participants.value.slice(0, 9)
})
const hiddenRemoteCount = computed(
  () => participants.value.length - visiblePeople.value.length
)
const isAlone = computed(
  () => participants.value.length === 0 && !currentScreenShare.value
)

const screenVideoRef = ref(null)

// ---- 全屏观看共享画面（修复接收端缩放损失：磁贴仅 ~883 CSS px，全屏按视口原生呈现）----
const fullscreenShare = ref(null) // null | { kind: 'local' | 'remote' }
const fsVideoRef = ref(null)
const fsOverlayRef = ref(null)
const view = useShareView()
const {stage:shareStage,still,scale,planeStyle,frozenInk,elapsed} = view
const fsInk = computed(() => fullscreenShare.value?.kind === 'local' ? localInk.value : remoteInk.value)
watch(fsInk, () => view.close(), {flush:'sync'})
watch(frozenInk, (next, previous) => {
  // 切回直播时，不能把刚才只在本机使用的画笔变成公开画笔。
  if (previous && !next) annoEnabled.value = false
}, {flush:'sync'})
function toggleFreeze() {
  try {
    view.freeze(fsVideoRef.value)
    if (frozenInk.value) fsInk.value.pin()
  }
  catch (e) { showShot('画面未就绪') }
}
const fullscreenStream = computed(() => {
  if (!fullscreenShare.value) return null
  return fullscreenShare.value.kind === 'local'
    ? currentScreenShare.value
    : (sharingPeerId.value ? remoteStreams.value[sharingPeerId.value] : null)
})
const fullscreenTitle = computed(() =>
  fullscreenShare.value?.kind === 'local'
    ? '我的屏幕共享'
    : `${getParticipantName(sharingPeerId.value)}的共享画面`
)
async function openFullscreen(kind) {
  if (kind === 'local' ? !currentScreenShare.value : !sharingPeerId.value) return
  fullscreenShare.value = { kind }
  await nextTick()
  if (fsVideoRef.value && fullscreenStream.value) {
    attachPlayback('fs-screen', fsVideoRef.value, fullscreenStream.value, { muted: routeMuted('fullscreen') })
  }
  // 尽力原生全屏（Android Chrome 支持）；不支持时 CSS 覆盖层兜底，仍是视口级呈现
  try { await fsOverlayRef.value?.requestFullscreen?.() } catch (_) {}
}
function closeFullscreen() {
  if (!fullscreenShare.value) return
  view.close()
  detachPlayback('fs-screen')
  if (fsVideoRef.value) fsVideoRef.value.srcObject = null
  fullscreenShare.value = null
  try { if (document.fullscreenElement) document.exitFullscreen() } catch (_) {}
}
// 全屏期间共享源切换/结束：跟随最新流；源消失则退出全屏
watch(fullscreenStream, (s) => {
  if (!fullscreenShare.value) return
  if (!s) { closeFullscreen(); return }
  if (fsVideoRef.value) attachPlayback('fs-screen', fsVideoRef.value, s, { muted: routeMuted('fullscreen') })
})
// 原生全屏被系统/Esc 退出时同步关闭覆盖层
function onFullscreenChange() {
  if (!document.fullscreenElement && fullscreenShare.value) closeFullscreen()
}

// ---- 共享画质档位（克制的设置入口：自动/清晰/流畅；默认 auto 自适应）----
const SHARE_PROFILES = [
  { key: 'auto', label: '自动', hint: '1080p · 保清晰，自适应网络' },
  { key: 'clear', label: '清晰', hint: '文档和代码优先，最高 2560 × 1600、30 帧/秒' },
  { key: 'smooth', label: '流畅', hint: '1080p · 动态演示优先，最高 30 帧/秒' }
]
const shareProfile = ref('auto')
const changingProfile = ref(false)
async function setShareProfile(key) {
  if (changingProfile.value || key === shareProfile.value) return
  changingProfile.value = true
  try {
    if (await sfuClient?.setScreenShareProfile(key)) shareProfile.value = key
  } catch {
    if (isScreenSharing.value) toast.warning('当前共享源无法切换画质，已保留原设置')
  } finally {
    changingProfile.value = false
  }
}

// ---- 主持式会议：发言权 / 共享权（契约 docs/product/floor-control.md）----
// 三个独立概念：发言权（可发布音频 ≠ 已开麦）、共享权（可发布视频 ≠ 已采集）、
// 静音（成员信令，非授权）。获权绝不自动开麦/采集；撤销/让出则停止本地采集。
const floor = ref(null)
const backendParticipants = ref([]) // 后端名单：participantId → displayName/state（解析持有者姓名/转交目标）
const hostedMicOn = ref(false)      // 主持式本地麦克风采集态（获权后由用户显式开）
const handBusy = ref(false)
const modeBusy = ref(false)
const mode = computed(() => floor.value?.mode || room.value?.mode || 'open')
const isHosted = computed(() => mode.value === 'hosted')
const you = computed(() => floor.value?.you || {})
const holdsFloor = computed(() => isHosted.value && !!you.value.holdsFloor)
const holdsScreen = computed(() => isHosted.value && !!you.value.holdsScreen)
const handRaised = computed(() => !!you.value.handRaised)
const screenRequested = computed(() => !!you.value.screenRequested)
const floorHolderId = computed(() => floor.value?.floorParticipantId ?? null)
const screenHolderId = computed(() => floor.value?.screenParticipantId ?? null)
const hands = computed(() => floor.value?.hands || [])
const screenRequests = computed(() => floor.value?.screenRequests || [])
const mediaApplied = computed(() => floor.value?.mediaApplied !== false)
const pendingApprovals = computed(() => (isHost.value ? hands.value.length + screenRequests.value.length : 0))
const rosterNames = computed(() => {
  const m = {}
  for (const p of backendParticipants.value) m[p.id] = p.displayName
  return m
})
function holderName(pid) {
  if (pid == null) return null
  if (Number(pid) === Number(participantId.value)) return displayName.value
  return rosterNames.value[pid] || '成员'
}
const floorHolderName = computed(() => holderName(floorHolderId.value))
const screenHolderName = computed(() => holderName(screenHolderId.value))
// 转交目标：后端名单中除我以外、未离开的成员（participantId 直接可用，无需 peer 映射）
const transferTargets = computed(() =>
  backendParticipants.value.filter(p => Number(p.id) !== Number(participantId.value) && p.state !== 'LEFT')
)
// 本地麦克风是否真的在采集发声：开放模式=未静音；主持式=已开麦
const micLive = computed(() => (isHosted.value ? hostedMicOn.value : !isMuted.value))
const riskActions = computed(() => feedbackRiskActions({
  micLive: micLive.value,
  speakerMuted: speakerMuted.value
}))
const micTitle = computed(() => {
  if (isHosted.value && !holdsFloor.value) {
    if (isHost.value) return '开始发言'
    return handRaised.value ? '取消举手' : '举手发言'
  }
  return micLive.value ? '静音' : '取消静音'
})
const inputDeviceText = ref('下次开麦：跟随系统/浏览器默认')
function refreshInputDevice() {
  const preference = sfuClient?.preference?.() || loadMicPreference(localStorage)
  const capture = sfuClient?.captureTrack?.()
  const sent = sfuClient?.localStream?.getAudioTracks?.().find((t) => t.readyState === 'live')
  const track = capture && sent
    ? { enabled: sent.enabled, readyState: capture.readyState, label: capture.label || sent.label }
    : sent
  inputDeviceText.value = micStatusLine({ preference, track }).text
}

function muteOnAttach() {
  return routeMuted('remote-audio') || watchMode.value || companionAudio.value || transferring.value ||
    speakerMuted.value || outputLost.value || output.selected !== 'default'
}

function syncRemoteAudio() {
  const next = remoteAudioElement({
    speakerMuted: speakerMuted.value,
    watchMode: watchMode.value,
    howlGain: howlGain.value
  })
  for (const el of Object.values(audioEls)) {
    if (!el) continue
    el.muted = next.muted || companionAudio.value || transferring.value || outputLost.value || routing.has(el)
    el.volume = next.volume
  }
  recountPlayback()
  sfuClient?.setSendGain?.(watchMode.value ? 1 : howlGain.value)
}

function leaveWatchForMic() {
  if (!watchMode.value) return
  watchMode.value = false
  syncRemoteAudio()
}

function toggleSpeaker() {
  if (outputLost.value) return openOutput()
  if (watchMode.value) return toast.info('请先退出仅观看模式')
  if (companionAudio.value || transferring.value || receiving.value) return toast.info('请先在通用设置收回音频')
  speakerMuted.value = !speakerMuted.value
  syncRemoteAudio()
  if (speakerMuted.value) clearRemoteRisk()
}

function publishRisk() {
  const next = feedbackRisk.status()
  const prev = riskView.value
  if (
    prev.alert === next.alert &&
    prev.suspected === next.suspected &&
    prev.dismissed === next.dismissed &&
    prev.hz === next.hz &&
    prev.reason === next.reason &&
    prev.sourceId === next.sourceId
  ) return
  riskView.value = next
  if (!next.alert) riskWhyOpen.value = false
}

function clearRemoteRisk() {
  for (const peerId of Object.keys(remoteStreams.value)) {
    feedbackRisk.clearSource(`remote:${peerId}`, { reason: 'muted', playback: 'muted' })
  }
  publishRisk()
}

function ensureSpeakerMuted() {
  if (speakerMuted.value) return
  speakerMuted.value = true
  syncRemoteAudio()
  clearRemoteRisk()
}

async function revertMicOpen() {
  if (isHosted.value) await sfuClient?.disableMic()
  else sfuClient?.toggleMute(true)
  isMuted.value = true
  hostedMicOn.value = false
  sfuClient?.broadcast('mute', {})
  refreshInputDevice()
}

async function ensureMicClosed() {
  const token = audioGate.close()
  if (isHosted.value) await sfuClient?.disableMic()
  else sfuClient?.toggleMute(true)
  if (!audioGate.current(token)) return
  isMuted.value = true
  hostedMicOn.value = false
  sfuClient?.broadcast('mute', {})
  refreshInputDevice()
  feedbackRisk.clearSource('local')
  publishRisk()
}

async function onRiskAction(id) {
  if (id === 'dismiss') {
    feedbackRisk.dismiss()
    publishRisk()
    return
  }
  if (id === 'why') {
    riskWhyOpen.value = !riskWhyOpen.value
    return
  }
  const next = audioIntent({ speakerMuted: speakerMuted.value, micLive: micLive.value }, id)
  if (next.speakerMuted) ensureSpeakerMuted()
  if (!next.micLive) await ensureMicClosed()
}

async function onAudioProfile(profile) {
  audioProfile.value = saveAudioProfile(localStorage, profile)
  try {
    const stream = await sfuClient?.setAudioProfile?.(audioProfile.value)
    if (stream) onMicSwitched(stream)
  } catch (e) {
    toast.warning(e?.message || '没能切换通话音质')
  }
}

async function toggleWatch() {
  watchMode.value = !watchMode.value
  syncRemoteAudio()
  if (watchMode.value) { audioGate.close(); clearRemoteRisk() }
  if (!watchMode.value) return
  const live = (sfuClient?.localStream?.getAudioTracks?.() || []).some((track) => track.readyState === 'live')
  if (!live && isMuted.value && !hostedMicOn.value && !openingMic && !hostOpening && !micToggleBusy) return
  await sfuClient?.disableMic()
  if (isHosted.value) hostedMicOn.value = false
  isMuted.value = true
  sfuClient?.broadcast('mute', {})
  refreshInputDevice()
}
function onDevicesChanged() { refreshInputDevice() }

function deviceInk(type,payload,except) {
  if (pausedByHost.value) return
  const target = currentScreenShare.value ? localInk.value : remoteInk.value
  const data = {...payload,type,share:target.share,rev:target.rev}
  target.receive(data,sfuPeerId.value)
  sendInk(target,type,payload,except)
}
function deviceCanTalk() {
  return !watchMode.value && !pausedByHost.value && !needsApproval.value &&
    !transferring.value && !receiving.value && (!isHosted.value || holdsFloor.value)
}
async function silenceForDevice() {
  if (dictating.value || openingMic || hostOpening || micToggleBusy) throw new Error('请先结束本机音频操作')
  audioGate.close()
  ensureSpeakerMuted()
  await sfuClient.disableMic()
  isMuted.value = true
  hostedMicOn.value = false
  sfuClient.broadcast('mute', {})
}
async function deviceInput(track) {
  if (disposed || !sfuClient) return
  if (!track || !companionAudio.value || !deviceCanTalk()) {
    await sfuClient.disableMic()
    isMuted.value = true
    hostedMicOn.value = false
    sfuClient.broadcast('mute', {})
    return
  }
  const pc = sfuClient.pc
  if (pc?.connectionState !== 'connected') return
  const stream = sfuClient.localStream ||= new MediaStream()
  const { audioSender } = await applyOpenMic({
    audioSender:sfuClient.audioSender, pc, localStream:stream,
    open:async () => track.clone(), renegotiate:() => sfuClient.renegotiate()
  })
  if (sfuClient.pc !== pc || disposed || !deviceCanTalk() || !companionAudio.value) {
    audioSender.track?.stop()
    return
  }
  sfuClient.audioSender = audioSender
  isMuted.value = false
  hostedMicOn.value = isHosted.value
  sfuClient.broadcast('unmute', {})
  return true
}
function handover(state) {
  if (disposed) return
  if (state === 'start') {
    transferring.value = true
    sfuClient.suppressReconnect()
  } else if (state === 'moved') {
    participantId.value = null
    cleanup()
    toast.info('会议已转移到新设备')
    router.replace('/')
  } else if (transferring.value) {
    transferring.value = false
    if (!sfuClient.resumeAfterHandover()) manualReconnect()
  }
}
let confirmingTransfer = false
async function confirmTransfer() {
  // The same receiving page may reconnect while an earlier reply is pending.
  if (confirmingTransfer) return
  confirmingTransfer = true
  const unavailable = e => ['ERR_NETWORK','ECONNABORTED','ETIMEDOUT'].includes(e?.code) || e?.response?.status >= 500
  for (let n = 0; !disposed && receiving.value; n++) {
    const verifyOnly = n >= 10
    let result
    try {
      result = await deviceExchange(verifyOnly ? 'status' : 'complete',{ room:roomId.value })
    } catch (error) {
      if (disposed || !receiving.value) return
      // The commit may have reached the server and released the old device.
      // Stop submitting after ten tries. While ownership is uncertain keep
      // both audio directions closed and only poll status until we know.
      if (verifyOnly) {
        if (!unavailable(error)) break
        if (n === 10) toast.warning('暂时无法确认接管结果，正在重试。请保持此页打开。')
      } else if (unavailable(error)) {
        result = await deviceExchange('status',{ room:roomId.value }).catch(() => null)
      }
    }
    if (disposed || !receiving.value) return
    if (result?.state === 'primary') {
      receiving.value = false
      toast.info('接管成功，麦克风和扬声器已关闭，请按需开启')
      return
    }
    if (result?.state === 'moved') break
    await new Promise(resolve => setTimeout(resolve, verifyOnly ? 3000 : 600))
  }
  if (disposed || !receiving.value) return
  cleanup()
  toast.warning('交接未完成，请返回原设备')
  router.replace('/')
}
const shareLabel = computed(() => shareDockLabel({
  sharing: isScreenSharing.value,
  narrow: isCompact.value,
  hosted: isHosted.value,
  holdsScreen: holdsScreen.value,
  isHost: isHost.value,
  requested: screenRequested.value,
  blocked: screenShareBlocked.value,
  blockText: screenBlockText.value
}))
function onChatSend(message) {
  let result = { status: 'superseded', clientMessageId: message.clientMessageId, scope: message.scope }
  if (sfuClient?.ws?.readyState === WebSocket.OPEN) {
    try {
      result = sfuClient.sendChat(message)
    } catch {
      // The socket can close while the user is composing.
    }
  }
  if (result.status !== 'sent') chatPanel.value?.result(result)
}

function onChatAck(message) {
  sfuClient?.sendChatAck(message)
}

const pausedByHost = computed(() => floor.value?.interactionPaused === true && !isHost.value)
watch(pausedByHost, paused => {
  if (!paused) return
  if (!frozenInk.value) annoEnabled.value = false
  audioGate.close()
  isMuted.value = true
  hostedMicOn.value = false
  sfuClient?.toggleMute(true)
  void sfuClient?.disableMic()
  sfuClient?.broadcast('mute', {})
  shareEpoch++
  dropPendingCapture()
  if (isScreenSharing.value) enqueueShare(stopScreenShare)
}, {flush:'sync'})
watch(floor, snapshot => {
  applyPublicPopupStyle(snapshot)
  if (typeof snapshot?.you?.host === 'boolean') isHost.value = snapshot.you.host
}, { flush: 'sync' })

let floorRequest = 0
function applyFloor(snap) {
  if (!snap || disposed) return false
  const current = floor.value
  if (current && (snap.floorGen < current.floorGen || snap.screenGen < current.screenGen)) return false
  if (snap.floorGen < announcedFloorGen.value) return false
  floor.value = snap
  return true
}
async function refreshFloor() {
  const request = ++floorRequest
  try {
    const next = await meetingStore.getFloor(roomId.value)
    if (request === floorRequest) applyFloor(next)
  } catch (_) { /* 未入会/已结束：保留上一份 */ }
}
async function refreshParticipants() {
  try { backendParticipants.value = (await meetingStore.getParticipants(roomId.value)) || [] } catch (_) {}
}
async function refreshFloorAndNames() {
  await refreshFloor()
  await refreshParticipants()
}
// 动作方信任本次 HTTP 快照，再拉名单解析持有者姓名
async function floorAct(subpath, body) {
  const snap = await meetingStore.floorPost(roomId.value, subpath, body)
  if (!applyFloor(snap)) return floor.value
  if (isHosted.value) refreshParticipants()
  return snap
}
async function guard(fn) {
  try { await fn() } catch (e) { toast.error(e.message || '操作失败') }
}
function toggleHand() {
  if (handBusy.value) return
  handBusy.value = true
  guard(() => floorAct(handRaised.value ? 'floor/hand/cancel' : 'floor/hand')).finally(() => { handBusy.value = false })
}
function toggleScreenRequest() {
  if (handBusy.value) return
  handBusy.value = true
  guard(() => floorAct(screenRequested.value ? 'screen/request/cancel' : 'screen/request')).finally(() => { handBusy.value = false })
}
function grantFloorTo(pid) { return guard(() => floorAct('floor/grant', { participantId: pid })) }
function denyFloorTo(pid) { return guard(() => floorAct('floor/deny', { participantId: pid })) }
function revokeFloor() { return guard(() => floorAct('floor/revoke')) }
function grantScreenTo(pid) { return guard(() => floorAct('screen/grant', { participantId: pid })) }
function denyScreenTo(pid) { return guard(() => floorAct('screen/deny', { participantId: pid })) }
function revokeScreen() { return guard(() => floorAct('screen/revoke')) }
function yieldFloorTo(pid) { return guard(() => floorAct('floor/yield', pid ? { participantId: pid } : {})) }
function yieldScreenTo(pid) { return guard(() => floorAct('screen/yield', pid ? { participantId: pid } : {})) }

// 主持式麦克风：获权后由用户显式开/关，绝不在获权时自动采集。
// 房主在发言权空闲时点麦克风即自获合法发言权并开麦（复用既有 floor/grant，服务端
// 只校验主持人+目标在会，不禁止授给自己）；他人持有需明确确认接管。普通成员仍举手。
let hostOpening = false
async function toggleHostedMic() {
  if (!hostedMicOn.value && (watchMode.value || pausedByHost.value || companionAudio.value || transferring.value || receiving.value)) return toast.info('当前设备无法发言，请检查音频设置或主持权限')
  if (dictating.value || hostOpening) return
  hostOpening = true
  try { await changeHostedMic() } finally { hostOpening = false }
}
async function changeHostedMic() {
  if (hostedMicOn.value) {
    const token = audioGate.close()
    await sfuClient?.disableMic()
    if (!audioGate.current(token)) return
    hostedMicOn.value = false
    isMuted.value = true
    sfuClient?.broadcast('mute', {})
    refreshInputDevice()
    return
  }
  if (!holdsFloor.value && !isHost.value) { toggleHand(); return }
  const token = audioGate.open()
  if (!holdsFloor.value) {
    const otherHolds = floorHolderId.value != null && Number(floorHolderId.value) !== Number(participantId.value)
    if (otherHolds && !(await confirmTakeover('floor', floorHolderName.value))) return
    if (!audioGate.current(token)) return
    try {
      await floorAct('floor/grant', { participantId: participantId.value })
    } catch (e) { toast.error(e.message || '无法获取发言权'); return }
    if (!audioGate.current(token)) return
  }
  leaveWatchForMic()
  try {
    await sfuClient.enableMic()
    if (!audioGate.current(token)) {
      await revertMicOpen()
      return
    }
    hostedMicOn.value = true
    micDenied.value = false
    if (['permission_denied', 'device_missing', 'device_busy', 'device_failed'].includes(connHint.value?.code)) connHint.value = null
    attachLocalMeter(sfuClient.localStream)
    armMicEndedWatch()
    sfuClient?.broadcast('unmute', {})
    refreshInputDevice()
  } catch (e) {
    micDenied.value = true
    if (e.diagnostic) connHint.value = e.diagnostic
    toast.warning(e.diagnostic?.title || '无法打开麦克风')
  }
}
function onMicButton() {
  if (pausedByHost.value) return toast.info('主持人已暂停互动')
  if (watchMode.value) return toast.info('请先退出仅观看模式')
  if (companionAudio.value || transferring.value || receiving.value) return toast.info('请先在通用设置收回音频')
  if (dictating.value) { toast.warning('请先结束随记听写'); return }
  if (isHosted.value) { toggleHostedMic(); return }
  // 开放模式：本地无 live 音轨时（如主持式切回后采集已停），显式按键才重新采集，
  // 绝不因模式变化自动开麦；有轨则沿用静音/取消静音。
  const live = (sfuClient?.localStream?.getAudioTracks?.() || []).some(t => t.readyState === 'live')
  if (!live) { openMicFromStopped(); return }
  toggleMute()
}
let openingMic = false
async function openMicFromStopped() {
  if (openingMic || dictating.value) return
  const token = audioGate.open()
  openingMic = true
  leaveWatchForMic()
  try {
    await sfuClient.enableMic()
    if (!audioGate.current(token)) {
      await revertMicOpen()
      return
    }
    isMuted.value = false
    micDenied.value = false
    if (['permission_denied', 'device_missing', 'device_busy', 'device_failed'].includes(connHint.value?.code)) connHint.value = null
    attachLocalMeter(sfuClient.localStream)
    armMicEndedWatch()
    sfuClient?.broadcast('unmute', {})
    refreshInputDevice()
  } catch (e) {
    micDenied.value = true
    if (e.diagnostic) connHint.value = e.diagnostic
    toast.warning(e.diagnostic?.title || '无法打开麦克风')
  } finally {
    openingMic = false
  }
}
function onShareButton() {
  if (pausedByHost.value && !isScreenSharing.value) return toast.info('主持人已暂停互动')
  if (screenShareBlocked.value) { toast.warning(screenBlockText.value); return }
  if (isHosted.value && !holdsScreen.value) {
    if (isHost.value) { hostAcquireScreen(); return }
    toggleScreenRequest(); return
  }
  // 启停决策延迟到队列执行时：同一 tick 内两次点击串行成「启动→停止」，而非点击时
  // 都读到 isScreenSharing=false 双双启动——快速双击不留共享态、不泄漏采集轨。
  enqueueShare(() => (isScreenSharing.value ? stopScreenShare() : startScreenShare()))
}

// 房主接管他人权利需明确确认（复用 confirmBox，取消则不动）。
async function confirmTakeover(kind, holderName) {
  try {
    await confirmBox({
      title: kind === 'screen' ? '接管屏幕共享？' : '接管发言权？',
      message: `${holderName || '另一位成员'}正在${kind === 'screen' ? '共享屏幕' : '发言'}，接管后对方将停止。`,
      confirmText: '接管', cancelText: '取消', danger: true
    })
    return true
  } catch (_) { return false }
}

// 房主自获共享权：空闲直接获取并开始共享；他人持有需确认接管。
// 取消确认不会授权。确认的是当时那一位持有者：采集返回后若已换成别人，放弃，
// 不把这一次点击变成对第三方的接管。getDisplayMedia 仍在这次手势里。
async function hostAcquireScreen() {
  const otherHolds = screenHolderId.value != null && Number(screenHolderId.value) !== Number(participantId.value)
  if (otherHolds && !(await confirmTakeover('screen', screenHolderName.value))) return
  const expectHolder = otherHolds ? Number(screenHolderId.value) : null
  await enqueueShare(() => startScreenShare({ selfGrant: true, expectHolder }))
}

// 撤销/让出 → 停止本地采集（获权 → 不动，等用户显式开麦/共享）。
// 仅在仍处主持式时收束：hosted→open 时 holdsFloor/holdsScreen 因 isHosted 变 false
// 而翻假，但契约允许正在说话/共享的人继续，不能据此停采集。
watch(holdsFloor, (held) => {
  if (!held && isHosted.value && hostedMicOn.value) {
    sfuClient?.disableMic()
    hostedMicOn.value = false
    sfuClient?.broadcast('mute', {})
  }
})
watch(holdsScreen, (held) => {
  if (!held && isHosted.value && isScreenSharing.value) enqueueShare(() => stopScreenShare())
})

// 运行时模式切换的媒体收束（docs/product/floor-control.md）：
// open→hosted 停掉非自己持有的发送轨（服务端也会丢）；被沿用为发言者/共享者则保持
// 现有采集，不自动新建。hosted→open 绝不自动开麦，只把开放态静音标记对齐到实际采集态。
watch(isHosted, (hosted, was) => {
  if (hosted === was || !sfuClient) return
  const live = (sfuClient.localStream?.getAudioTracks?.() || []).some(t => t.readyState === 'live')
  if (hosted) {
    if (!holdsFloor.value) {
      sfuClient.disableMic()
      hostedMicOn.value = false
      isMuted.value = true
    } else {
      // 沿用为发言者：本地已在采集且未静音才记为已开麦，否则等用户显式开
      hostedMicOn.value = live && !isMuted.value
    }
    if (!holdsScreen.value && isScreenSharing.value) enqueueShare(() => stopScreenShare())
  } else {
    isMuted.value = !(sfuClient.localStream?.getAudioTracks() || []).some(t => t.readyState === 'live' && t.enabled)
    hostedMicOn.value = false
    // 成员在 open 下没有发言权页：若正停在该页，退回参与者，避免空抽屉
    if (!hosted && drawerTab.value === 'floor') drawerTab.value = 'settings'
  }
})

// 主持人运行时切换模式（服务端 c1124e0 已落地）。动作方信任 HTTP 快照；服务端拒绝
// （403 非主持人 / 409 自由讨论容量上限）时如实提示，模式不变，不新建房间、不让人重进。
async function switchMode(target) {
  if (modeBusy.value || target === mode.value) return
  modeBusy.value = true
  try {
    const snap = await meetingStore.setRoomMode(roomId.value, target)
    if (!applyFloor(snap)) return
    room.value = await meetingStore.getRoom(roomId.value)
    await refreshParticipants()
    if (snap && snap.mediaApplied === false) {
      toast.info(target === 'hosted' ? '已切换为主持会议，策略同步中…' : '已切换为自由讨论，策略同步中…')
    } else {
      toast.success(target === 'hosted' ? '已切换为主持会议' : '已切换为自由讨论')
    }
  } catch (e) {
    toast.error(e.message || '切换失败')
  } finally { modeBusy.value = false }
}


let sfuClient = null
let disposed = false
const notesRecording = ref(false)
const notesPhase = ref('idle')
const captionRows = ref([])
const captionState = ref('')
const captionInterrupted = ref(false)
watch(captionState, state => {
  if (state === 'on') captionInterrupted.value = false
})
const noteState = ref(null)
const progress = ref({})
const approvalDialog = ref(null)
const needsApproval = computed(() => noteState.value?.state === 'active' && !noteState.value.owner && !noteState.value.accepted)
const recordingLabel = computed(() => ({ idle:'开始转录', requesting:'正在开启', recording:'停止转录', closing:'整理逐字稿中' })[notesPhase.value])
const bundled = import.meta.env.VITE_PACKAGED === '1'
let capture, pendingNonce, noteTimer, startTimer, captionTimer, hasArchive = false
function notesExitMessage() {
  return hasArchive || capture ? '逐字稿将保存在此设备的「我的会议」中。整理完成前请保持页面打开。' : ''
}
watch(needsApproval, pending => {
  const dialog = approvalDialog.value
  if (pending && dialog && !dialog.open) dialog.showModal()
  if (!pending && dialog?.open) dialog.close()
}, { flush: 'post' })
function showRows(rows) {
  clearTimeout(captionTimer)
  captionRows.value = rows.slice(-2)
  if (rows.length) captionTimer = setTimeout(() => { captionRows.value = [] }, 10000)
}
function noteCommand(op, id = noteState.value?.id) {
  if (id && sfuClient?.ws?.readyState === WebSocket.OPEN && sfuClient.localPeerId === sfuPeerId.value) {
    sfuClient.send({ type: 'note-consent', data: { op, id } })
  }
}
function acceptNotes() {
  if (needsApproval.value) noteCommand('join-recording')
}
function declineNotes() {
  if (!needsApproval.value) return
  sfuClient?.suppressReconnect()
  cleanup()
  router.push('/')
}
function toggleTranscript() {
  if (notesRecording.value) return stopTranscript()
  if (!isHost.value || connState.value !== 'connected' || notesPhase.value !== 'idle') return
  pendingNonce = crypto.randomUUID()
  notesPhase.value = 'requesting'
  noteCommand('record', pendingNonce)
  startTimer = setTimeout(() => {
    if (!pendingNonce) return
    stopTranscript()
    toast.error('会议服务未确认开启转录，请重试。')
  }, 10000)
}
function stopTranscript(reason = '') {
  clearTimeout(startTimer)
  clearInterval(noteTimer)
  noteTimer = null
  if (pendingNonce) noteCommand('abort-request', pendingNonce)
  pendingNonce = null
  const state = noteState.value
  noteState.value = null
  if (state?.owner) noteCommand('cancel',state.id)
  const current = capture
  capture = null
  notesRecording.value = false
  if (!current) {
    if (notesPhase.value === 'requesting') notesPhase.value = 'idle'
    return
  }
  notesPhase.value = 'closing'
  void current.stop(reason).then(doc => {
    notesPhase.value = 'idle'
    if (disposed) return
    if (doc.warning) toast.error(doc.warning)
    else toast.success('逐字稿已整理，可在「我的会议」中查看。')
  })
}
let pendingConsent = null
function receiveConsent(data) {
  if (joined.value && ['connecting', 'reconnecting'].includes(connState.value)) {
    pendingConsent = data
    return
  }
  if (!data.id || connState.value !== 'connected') return
  if (data.state !== 'active') {
    if (noteState.value?.id === data.id) stopTranscript(data.owner ? '转录已中断。' : '')
    return
  }
  if (data.owner && data.nonce !== pendingNonce && noteState.value?.id !== data.id) {
    noteCommand('cancel',data.id)
    return
  }
  const same = data.id === noteState.value?.id
  noteState.value = { ...data, received: performance.now() }
  if (same) return
  clearInterval(noteTimer)
  noteTimer = setInterval(() => {
    if (!noteState.value || performance.now() - noteState.value.received >= 9000) stopTranscript('连接中断，已保存完成的发言。')
    else noteCommand('check')
  }, 3000)
  if (!data.owner) return
  clearTimeout(startTimer)
  pendingNonce = null
  if (!isHost.value || notesPhase.value !== 'requesting') return stopTranscript()
  progress.value = {}
  const current = capture = meetingRecorder({
    account: authStore.userId, room: roomId.value, name: room.value?.roomName || '会议',
    peer: sfuPeerId.value, read: () => approvedTurns(meetingTurns(false), noteState.value),
    report: value => { if (current === capture) progress.value = value },
    interrupt: () => { if (current === capture) stopTranscript('音频中断，已保存完成的发言。') }
  })
  hasArchive = true
  notesRecording.value = true
  notesPhase.value = 'recording'
  void refreshFloorAndNames()
  current.begin().catch(() => {
    if (capture === current) stopTranscript('音频处理不可用，请检查浏览器后重试。')
  })
}
watch([connState, sfuPeerId], () => stopTranscript('会议连接已变化，转录已停止。'), { flush:'sync' })
watch(isHost, host => { if (!host && capture) stopTranscript('主持人已变更。') })
function closeTranscript() { stopTranscript('页面已关闭。') }
window.addEventListener('pagehide', closeTranscript)
onUnmounted(() => {
  clearTimeout(captionTimer)
  window.removeEventListener('pagehide', closeTranscript)
})

const announcedFloorGen = ref(0)
// The SFU broadcasts a grant before Spring marks the outbox row sent.
// A GET racing that acknowledgement can report mediaApplied=false even
// after RTP starts. Never infer permission from packets or the broadcast.
watch(() => {
  const f = floor.value
  if (connState.value !== 'connected') return null
  // A dropped GET must not leave the old holder capturing until another
  // grant arrives. Retry even if recording is off or the last seat was vacant.
  if (announcedFloorGen.value > (f?.floorGen ?? 0)) return 'grant/' + announcedFloorGen.value
  if (!notesRecording.value && !captionState.value) return null
  if (f?.mode === 'open') {
    const missing = [participantId.value, ...participants.value.map(p => p.participantId)].filter(id =>
      !backendParticipants.value.some(p => p.id === id && p.state === 'CONNECTED' && !p.leaveTime))
    return missing.length ? 'open/' + missing.join(',') : null
  }
  if (!f?.floorParticipantId) return null
  const present = backendParticipants.value.some(p =>
    p.id === f.floorParticipantId && p.state === 'CONNECTED' && !p.leaveTime)
  if (f.mediaApplied === true && present) return null
  return [f.floorGen, f.screenGen, f.floorParticipantId].join('/')
}, (pending, _, onCleanup) => {
  if (pending) onCleanup(retryNotesSync(refreshFloorAndNames))
})

function personalTurns() { return meetingTurns(true) }
function meetingTurns(personal) {
  if (disposed || (!personal && !isHost.value) || connState.value !== 'connected' ||
      !sfuClient || sfuClient.localPeerId !== sfuPeerId.value ||
      sfuClient.ws?.readyState !== WebSocket.OPEN || floor.value?.floorGen < announcedFloorGen.value) return []
  const sources = (isHosted.value ? resolveTurn : openTurns)({
    personal,
    floor: floor.value, localId: participantId.value, localPeer: sfuPeerId.value,
    pc: sfuClient.pc, sender: micLive.value ? sfuClient.audioSender : null,
    peers: participants.value, members: backendParticipants.value, streams: remoteStreams.value
  })
  return Array.isArray(sources) ? sources : sources ? [sources] : []
}

onMounted(async () => {
  inputDeviceText.value = micStatusLine({ preference: loadMicPreference(localStorage), track: null }).text
  authStore.initAuth()
  window.addEventListener('online', onNetworkReturn)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('keyup', keys.keyup)
  window.addEventListener('blur', keys.cancel)
  document.addEventListener('pointerdown', onQualityPointer)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pageshow', onPageShow)
  window.addEventListener('pointerdown', resumeLevelCtx) // autoplay 策略唤醒电平引擎
  navigator.mediaDevices?.addEventListener?.('devicechange', onDevicesChanged)
  window.addEventListener('keydown', resumeLevelCtx)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  await initMeeting()
})

onUnmounted(() => {
  output.dispose()
  window.removeEventListener('online', onNetworkReturn)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('keyup', keys.keyup)
  window.removeEventListener('blur', keys.cancel)
  keys.cancel()
  document.removeEventListener('pointerdown', onQualityPointer)
  window.removeEventListener('pagehide', onPageHide)
  window.removeEventListener('pageshow', onPageShow)
  window.removeEventListener('pointerdown', resumeLevelCtx)
  window.removeEventListener('keydown', resumeLevelCtx)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  navigator.mediaDevices?.removeEventListener?.('devicechange', onDevicesChanged)
  view.close()
  detachPlayback('fs-screen')
  cleanup()
})

let unloadGeneration = null
// 刷新和关页都会触发 pagehide。后端等待重连并核对连接代次，主动离会仍立即处理。
function onPageHide(event) {
  if (event?.persisted || transferring.value || receiving.value || !participantId.value) return
  if (speakerMuted.value || companionAudio.value || outputLost.value || output.selected !== 'default') {
    try { sessionStorage.setItem(muteOnReloadKey,'1') } catch {}
  }
  const token = authStore.token
  try {
    fetch('/api/meeting/leave', {
      method: 'POST',
      keepalive: true,
      headers: {
        ...deviceHeaders,
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({ participantId: participantId.value, unloadGeneration: unloadGeneration ?? undefined })
    }).catch(() => {})
  } catch (_) { /* 卸载路径尽力而为，后端读时 reconcile 兜底 */ }
}

// 从 bfcache 恢复：立刻唤醒电平引擎（媒体播放重试由 useMediaPlayback 的 pageshow 监听负责，
// SFU 断线重连由其 ws.onclose 退避机制负责，这里不重复触发）。
function onPageShow(event) {
  if (event?.persisted) resumeLevelCtx()
}

function onNetworkReturn() { sfuClient?.networkAvailable() }
const preparing = ref(false)
let prepDone = false
function cancelPrep() {
  preparing.value = false
  if (!waiting.value) router.push('/')
}
async function enterPrepared({companion, outputId}) {
  if (checkingSchedule.value || (waiting.value && !due.value)) return
  prepDone = true
  watchMode.value = !!companion
  preparing.value = false
  if (outputId && outputId !== 'default') await chooseOutput(outputId)
  if (!disposed) await initMeeting()
}
const waiting = ref(false)
const due = ref(false)
const checkingSchedule = ref(false)
// A waiting page has no media connection to receive meeting-ended.
// Recheck on returning to the tab and while it stays visible, without joining.
watch(waiting, (active, _, onCleanup) => {
  if (!active) return
  let fetching = false
  async function refresh() {
    if (document.hidden || checkingSchedule.value || fetching) return
    fetching = true
    try {
      const latest = await meetingStore.getRoom(roomId.value)
      if (disposed || !waiting.value || checkingSchedule.value) return
      if (latest.status === 0) {
        toast.info(latest.startTime ? '会议已结束' : '预定已取消')
        router.replace('/')
      } else if (latest.status === 1) {
        due.value = true
      }
    } catch {
      // A transient failure leaves the meeting details available for retry.
    } finally {
      fetching = false
    }
  }
  const poll = setInterval(refresh, 30000)
  const clock = setInterval(() => {
    if (Date.now() >= room.value.scheduledAt) {
      due.value = true
      clearInterval(clock)
    }
  }, 1000)
  document.addEventListener('visibilitychange', refresh)
  window.addEventListener('focus', refresh)
  onCleanup(() => {
    clearInterval(poll)
    clearInterval(clock)
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('focus', refresh)
  })
})

async function cancelSchedule() {
  if (checkingSchedule.value || !isHost.value) return
  try {
    await confirmBox({ title: '取消预定会议？', message: '会议号和已发出的邀请将失效。', confirmText: '取消预定', cancelText: '保留会议', danger: true })
  } catch { return }
  checkingSchedule.value = true
  try {
    await meetingStore.cancelSchedule(roomId.value)
    toast.success('已取消预定')
    router.replace('/')
  } catch (e) {
    toast.error(e.message || '暂时无法取消预定')
  } finally {
    checkingSchedule.value = false
  }
}

async function initMeeting() {
  if (checkingSchedule.value) return
  checkingSchedule.value = true
  try {
    // 获取会议室信息（已结束的房间直接拒入——主持人主动结束的会议号即失效）
    room.value = await meetingStore.getRoom(roomId.value)
    if (disposed) return
    if (room.value?.status === 2 && room.value.scheduledAt > Date.now()) {
      isHost.value = Number(authStore.userId) === Number(room.value.hostId)
      waiting.value = true
      due.value = false
      return
    }
    waiting.value = false
    if (room.value?.status !== 1 && room.value?.status !== 2) {
      toast.error(room.value?.scheduledAt && !room.value.startTime ? '预定已取消' : '会议已结束')
      router.push('/')
      return
    }
    // userId 从 localStorage 恢复是字符串，hostId 是数字——统一转 Number 再比
    isHost.value = Number(authStore.userId) === Number(room.value?.hostId)
    displayName.value = authStore.displayName || '参会者'

    if (!receiving.value && !prepDone && route.query.prepare === '1') {
      preparing.value = true
      return
    }
    // 私密会议：先过密码门，过了才 join（不过门不占参会名额）；主持人本人免密（后端同样放行）
    if (!receiving.value && room.value?.hasPassword && !isHost.value) {
      pwGate.value = true
      nextTick(() => pwInputRef.value?.focus())
      return
    }
    await joinAndConnect(null)
  } catch (e) {
    if (disposed || showFailure(e)) return
    toast.error(joinErrorText(e))
    router.push('/')
  } finally {
    checkingSchedule.value = false
  }
}

async function submitPw() {
  if (!pwInput.value || pwJoining.value) return
  pwJoining.value = true
  pwError.value = ''
  try {
    await joinAndConnect(pwInput.value)
    pwGate.value = false
  } catch (e) {
    pwError.value = joinErrorText(e)
  } finally {
    pwJoining.value = false
  }
}

async function joinAndConnect(password) {
  // 加入会议（私密会议带密码）
  const joinResult = receiving.value
    ? await meetingStore.reissueTicket(roomId.value)
    : await meetingStore.joinRoom(roomId.value, displayName.value, password)
  if (disposed) {
    if (!receiving.value && joinResult.participantId && router.currentRoute.value.params.roomId !== roomId.value) {
      meetingStore.leaveMeeting(joinResult.participantId).catch(() => {})
    }
    return
  }
  deviceEnabled.value = joinResult.deviceVersion === 1
  joinToken.value = joinResult.joinToken
  participantId.value = joinResult.participantId
  unloadGeneration = joinResult.unloadGeneration
  if (joinResult.displayName) {
    displayName.value = joinResult.displayName
  }

  // 初始化 SFU Client
  await initSFUClient()


}

// 服务端关房是唯一的拆会广播：没有 from，data 只有 type 与 source=sfu。
// 缺 source、多字段、或带 peer id，都当普通消息留下。
function isServerMeetingEnded(from, data) {
  if (from) return false
  if (!data || typeof data !== 'object') return false
  if (data.type !== 'meeting-ended' || data.source !== 'sfu') return false
  return Object.keys(data).length === 2
}

async function initSFUClient() {
  sfuClient = new SFUClient({
    bindMeter: (stream) => attachLocalMeter(stream),
    roomId: roomId.value,
    name: displayName.value,
    ticket: joinToken.value,
    refreshTicket: async () => {
      const view = await meetingStore.reissueTicket(roomId.value)
      joinToken.value = view.joinToken
      unloadGeneration = view.unloadGeneration
      return view.joinToken
    },
    // 预期音频发送者 = 在会名单 ∩ 已订阅 live 音轨 ∩ 未静音 ∩ 有发言权。
    // 主持式：SFU 只订阅当前发言权持有者，故 canSpeak 以「存在持有者」为门；
    // 单人房间、成员未发布媒体、全员静音/无持有者时计数为 0，媒体观测不会误报。
    onAdapt: level => { adaptLevel.value = level },
    onProgress: report => { progressInfo.value = report },
    audioEligible: id => {
      const p = participants.value.find(p => p.userId === id)
      return !!p && !p.muted && !playbackBlocked('a-'+id) && !speakerMuted.value && !watchMode.value &&
        (!isHosted.value || Number(p.participantId) === Number(floorHolderId.value))
    },
    expectedAudioSenders: () => countExpectedAudioSenders(
      participants.value.map(p => ({
        hasAudioTrack: (remoteStreams.value[p.userId]?.getAudioTracks?.() || []).some(t => t.readyState === 'live'),
        muted: !!p.muted,
        canSpeak: isHosted.value ? (floorHolderId.value != null) : p.canSpeak
      }))
    ),
    // sfuUrl 缺省走同源 /sfu/ws（vite 代理到 SFU）

    onJoined: async (data) => {
      if (disposed) return
      const wasRejoining = connState.value === 'reconnecting'
      const epoch = rosterSession.begin()
      const selfId = data.peer_id || sfuClient.localPeerId
      sfuPeerId.value = selfId || 'me'
      chatSupported.value = data.chat === 1
      boardSupported.value = data.board === 1
      inkSupported.value = data.ink === 1
      sharingPeerId.value = null
      if (currentScreenShare.value && !isHosted.value) {
        localInk.value = createAnnotationSession(inkSupported.value ? crypto.randomUUID() : '')
        sendInk(localInk.value,'screen-share-start')
      }
      if (!boardSupported.value) boardOpen.value = false
      boardUnread.value = !boardOpen.value && data.boardCount > 0
      // 快照在第一个 await 之前归一化。之后到达的加入/离开改这份名单，
      // 旧连接恢复后若 epoch 已变，不得再写回。
      participants.value = rosterFromSnapshot(data.participants, selfId, participants.value)
      remoteStreams.value = {}
      pendingConsent = null
      joined.value = true
      if (wasRejoining) {
        finishChatRecovery(data.catchup)
        for (const item of data.catchup?.messages || []) {
          if (item.scope === 'room') chatPanel.value?.receive({...item, replay:true})
        }
      }

      // 先取发言权快照，决定入会即采集（open）还是默认收听（hosted）
      await refreshFloorAndNames()
      if (!rosterSession.isCurrent(epoch)) return

      // 初始化本地流并通过唯一 PC 发布（重连时本地流仍在，直接重发）
      try {
        if (isHosted.value) {
          // 主持式：默认收听，不建立发送轨。重连后也须用户自己再开麦/共享（获权不自动采集）。
          // 进行中的 capture→grant→publish 作废：不再授权，并停掉还没挂上的采集。
          shareEpoch += 1
          dropPendingCapture()
          if (sfuClient.localStream) {
            sfuClient.localStream.getTracks().forEach(t => t.stop())
            sfuClient.localStream = null
          }
          hostedMicOn.value = false
          if (isScreenSharing.value) {
            detachPlayback('local-screen')
            if (screenVideoRef.value) screenVideoRef.value.srcObject = null
          }
          isScreenSharing.value = false
          currentScreenShare.value = null
          screenStream.value = null
          // 空 offer：仍须建立订阅，才能收到当前发言者/共享者（SFU 在首个 answer 后订阅）
          await sfuClient.publish()
          if (!rosterSession.isCurrent(epoch)) return
        } else {
          // 首次入会只收听；重连只复用已经打开的轨道，不按新的约束再采集一次。
          const plan = rejoinAudioPlan((sfuClient.localStream?.getAudioTracks?.() || []).length)
          if (plan === 'capture') return
          await sfuClient.publish()
          if (!rosterSession.isCurrent(epoch)) return

          if (isMuted.value) sfuClient.broadcast('mute', {})

          // 本地电平常驻：空房时是引导卡的麦克风测试，有人时是磁贴上的说话电平柱
          attachLocalMeter(sfuClient.localStream)
          armMicEndedWatch()

        }
        refreshInputDevice()
      } catch (e) {
        console.error('Failed to get local stream:', e)
        if (!isHosted.value && rosterSession.isCurrent(epoch)) {
          micDenied.value = true
          if (e.diagnostic) connHint.value = e.diagnostic
        }
      }
    },

    onPeerJoined: async (data) => {
      if (!data?.id || data.id === sfuClient?.localPeerId) return
      participants.value = rosterUpsert(participants.value, data)
      void refreshParticipants()
      toast.info(`${data.name} 加入了会议`)
      // 迟到者同步共享态：本地正在共享则补发一次 start（broadcast 无持久态）
      if (isScreenSharing.value && !localInk.value.share) {
        sendInk(localInk.value,'screen-share-start')
      }
      // 迟到者同步静音态：本地已静音则补发一次 mute，避免对方把静音者当预期发送者
      if (!micLive.value) {
        sfuClient?.broadcast('mute', {})
      }
    },

    onPeerLeft: (peerId) => {
      const p = participants.value.find(p => p.userId === peerId)
      if (p) {
        toast.info(`${p.displayName} 离开了会议`)
      }
      participants.value = rosterRemove(participants.value, peerId)
      delete remoteStreams.value[peerId]
      feedbackRisk.clearSource(`remote:${peerId}`)
      publishRisk()
      detachRemoteMeter(peerId)
      detachPlayback(`a-${peerId}`)
      detachPlayback(`v-${peerId}`)
      delete audioEls[peerId]
      delete videoEls[peerId]
      audioRefSetters.delete(peerId)
      videoRefSetters.delete(peerId)
      blurReports.value.delete(peerId)
      if (sharingPeerId.value === peerId) sharingPeerId.value = null
      // 主持人顺延感知：离开的可能是主持人（后端会把 host 顺延给最早在会者），
      // 延迟 800ms 再拉房间信息，给对端 leave API 落库留出时间
      setTimeout(async () => {
        try {
          room.value = await meetingStore.getRoom(roomId.value)
          isHost.value = Number(authStore.userId) === Number(room.value?.hostId)
        } catch (_) { /* 刷新失败下次有人离开时再试 */ }
      }, 800)
    },

    onRemoteStream: (peerId, stream) => {
      remoteStreams.value[peerId] = stream
      armRemoteAudio(peerId, stream)
      nextTick(() => {
        // 流更新（含 replaceTrack 后的共享切换）：重挂音频/视频输出并接管播放
        if (audioEls[peerId]) attachPlayback(`a-${peerId}`, audioEls[peerId], stream, { muted: muteOnAttach() })
        if (videoEls[peerId]) attachPlayback(`v-${peerId}`, videoEls[peerId], stream, { muted: routeMuted('remote-video') })
        syncRemoteAudio()
      })
    },

    onChatMessage: (data) => chatPanel.value?.receive(data),
    onChatResult: (data) => {
      if (data.status === 'unsupported') chatSupported.value = false
      chatPanel.value?.result(data)
    },
    onChatReceipt: (data) => chatPanel.value?.receipt(data),
    onBoard: (data) => {
      if (disposed) return
      if (boardOpen.value) whiteboard.value?.receive(data)
      else if (data.op === 'add' || data.op === 'edit') boardUnread.value = true
      else if (data.op === 'clear') boardUnread.value = false
    },

    onMessage: (from, data) => {
      if (disposed) return
      if (!from && data.source === 'sfu' && data.type === 'transcript-state') {
        receiveConsent(data)
      } else if (data.type === 'chat') {
        chatPanel.value?.legacy({ message: data.message, text: data.text, fromPeerId: from })
      } else if (data.type === 'mute' || data.type === 'unmute') {
        // 业务静音态：媒体观测据此排除预期发送者（from 由 SFU 覆写为真实 peerID，可信）
        updateParticipant(from, { muted: data.type === 'mute' })
      } else if (data.type === 'screen-share-start') {
        // 远端开始共享：其磁贴切入主讲视图（contain + amber 角标）
        sharingPeerId.value = from
        if (data.share && remoteInk.value.share !== data.share) {
          remoteInk.value = createAnnotationSession(data.share, data.snapshot)
          blurSent.value = false
          if (data.snapshot?.truncated) toast.info('只恢复了最近的批注')
        }
      } else if (data.type === 'screen-share-stop') {
        if (sharingPeerId.value === from && (data.share || '') === remoteInk.value.share) {
          sharingPeerId.value = null
          annoEnabled.value = false // 共享结束，批注随之退出
        }
      } else if (data.type === 'floor-state') {
        // 发言权/共享权/模式变更广播：无 from、source=sfu，data 只携带模式与持有者/gen。
        // 客户端不信任广播体细节，统一重拉 GET floor 快照（成员无法伪造此消息）。
        if (from || data.source !== 'sfu') return
        // Stop attributing audio to the previous holder synchronously.
        // A broadcast alone never authorizes capture of a new turn.
        if (Number.isSafeInteger(data.floorGen)) {
          announcedFloorGen.value = Math.max(announcedFloorGen.value, data.floorGen)
        }
        // 代数单调：比已展示快照更旧的 floorGen/screenGen 是乱序通知，忽略，免得把
        // 模式或持有者切回旧态（契约：SFU 按代数丢掉更旧的快照）。
        const cur = floor.value
        if (cur && (Number(data.floorGen) < Number(cur.floorGen) || Number(data.screenGen) < Number(cur.screenGen))) return
        refreshFloorAndNames()
      } else if (data.type === 'meeting-ended') {
        if (!isServerMeetingEnded(from, data) || endingMeeting) return
        // 主持人结束了会议：先停掉重连，再拆连接。否则服务端关插座会触发重连。
        sfuClient?.suppressReconnect()
        toast.info('主持人已结束会议', 'meeting-end')
        cleanup()
        router.push('/')
      } else if (data.type?.startsWith('anno-')) {
        routeAnno(data,from)
      }
    },

    onError: (error) => {
      console.error('SFU Error:', error)
      const found = error.diagnostic
      if (found) {
        failureTitle.value = found.title
        failureDetail.value = found.detail
        if (found.fatal) connState.value = 'failed'
        toast.error(found.title)
        return
      }
      toast.error(error.message || '连接错误')
    },

    onMicPreference: () => refreshInputDevice(),

    onDiagnostic: (found) => {
      // null = 媒体恢复/预期归零的主动清除，只针对 media_silent，不动其他提示
      if (!found) {
        if (connHint.value?.code === 'media_silent') connHint.value = null
        return
      }
      connHint.value = found
    },

    onLeft: () => {
      console.log('Left SFU room')
      if (transferring.value) {
        // A replacement may have already joined while the HTTP status
        // response is still in flight. Stop the old capture immediately.
        shareEpoch++
        dropPendingCapture()
        if (isScreenSharing.value) enqueueShare(stopScreenShare)
      }
      meetingStore.isConnected = false
      joined.value = false
    },

    onReconnecting: () => {
      // onLeft may unmount the captions drawer before the next peer arrives.
      if (captionState.value) captionInterrupted.value = true
      if (sfuClient?.localPeerId) disconnectedAt ??= new Date()
      shareEpoch++
      dropPendingCapture()
      audioGate.close()
      meetingStore.isConnected = false
      pendingConsent = null
      connState.value = 'reconnecting'
      feedbackRisk.reset()
      publishRisk()
    },

    onMediaConnected: () => {
      if (receiving.value) void confirmTransfer()
      meetingStore.isConnected = true
      connState.value = 'connected'
      if (pendingConsent) receiveConsent(pendingConsent)
      pendingConsent = null
    },

    onReconnected: () => {
      toast.success('已重新连接')
      // 断线期间权利可能已变更（撤销/让出/顺延）：重拉快照恢复正确状态
      refreshFloorAndNames()
    },

    onReconnectFailed: (stage) => {
      if (stage === 'permission') {
        permissionLost.value = true
        audioGate.close()
        isMuted.value = true
        hostedMicOn.value = false
        joined.value = false
        shareEpoch++
        dropPendingCapture()
        stopCaptureTracks(screenStream.value)
        currentScreenShare.value = null
        screenStream.value = null
        isScreenSharing.value = false
        remoteStreams.value = {}
        participants.value = []
        sfuClient?.disconnect()
        failureTitle.value = '入会权限已失效'
        failureDetail.value = '请返回首页确认身份或联系主持人。'
        connState.value = 'failed'
        boardOpen.value = false
        return
      }
      failureTitle.value = stage === 'media' ? '媒体连接未恢复' : '信令重连没有成功'
      failureDetail.value = stage === 'media'
        ? '已进入会议，但音频通道未建立。请检查网络后重新连接。'
        : '多次重连未成功。请检查 WebSocket 地址、证书和网络后再试。'
      connState.value = 'failed'
      boardOpen.value = false
    }
  })

  await sfuClient.connect()
  if (!disposed) window.__sfu = sfuClient // 测试/调试钩子（e2e 断言用）
}

function updateParticipant(userId, data) {
  const index = participants.value.findIndex(p => p.userId === userId)
  if (index !== -1) {
    participants.value[index] = { ...participants.value[index], ...data }
  }
}

function getParticipantName(userId) {
  const participant = participants.value.find(p => p.userId === userId)
  return participant?.displayName || '未知'
}

// 视频元素只负责画面（静音），声音统一走每个 peer 的音频元素，
// 避免纯音频↔共享切换时声音断档或双重播放。
function setVideoRef(userId, el) {
  if (el) {
    if (videoEls[userId] === el) return // 幂等：同一元素重复 patch 不重挂
    videoEls[userId] = el
    const stream = remoteStreams.value[userId]
    if (stream) attachPlayback(`v-${userId}`, el, stream, { muted: routeMuted('remote-video') })
  } else {
    if (!videoEls[userId]) return
    delete videoEls[userId]
    detachPlayback(`v-${userId}`)
  }
}

// 音频输出元素：每个远端 peer 常驻（含纯音频发布者），这是听到对方的唯一通路。
function setAudioRef(userId, el) {
  if (el) {
    if (audioEls[userId] === el) return // 幂等：同一元素重复 patch 不重挂
    audioEls[userId] = el
    if (output.selected !== 'default') {
      routing.add(el)
      Promise.resolve(output.apply(el)).finally(() => { routing.delete(el); syncRemoteAudio() })
    }
    const stream = remoteStreams.value[userId]
    if (stream) attachPlayback(`a-${userId}`, el, stream, { muted: muteOnAttach() })
    syncRemoteAudio()
  } else {
    if (!audioEls[userId]) return
    delete audioEls[userId]
    detachPlayback(`a-${userId}`)
  }
}

let micToggleBusy = false
async function toggleMute() {
  if (micToggleBusy) return
  const nextMuted = !isMuted.value
  const token = nextMuted ? audioGate.close() : audioGate.open()
  micToggleBusy = true
  try {
    if (nextMuted) {
      sfuClient?.toggleMute(true)
    } else if (sfuClient?.needsReopen?.()) {
      leaveWatchForMic()
      await sfuClient.reopenMic()
    } else {
      leaveWatchForMic()
      sfuClient?.toggleMute(false)
    }
    if (!audioGate.current(token)) {
      if (!nextMuted) await revertMicOpen()
      return
    }
    isMuted.value = nextMuted
    sfuClient?.broadcast(nextMuted ? 'mute' : 'unmute', {})
    refreshInputDevice()
  } catch (e) {
    micDenied.value = true
    if (e.diagnostic) connHint.value = e.diagnostic
    toast.warning(e.diagnostic?.title || '无法打开麦克风')
  } finally {
    micToggleBusy = false
  }
}

async function copyRoomId() {
  if (await copyText(String(roomId.value))) {
    flashCopied(roomIdCopied)
    toast.success('会议号已复制')
  } else {
    toast.info('复制失败，请选择弹层里的会议号')
  }
}

function reloadPage() {
  location.reload()
}

// 自动重连耗尽后的手动恢复：原地重进房（保留会中视图与本地流），
// 比整页 reload 更轻——移动端不必重新走权限/导航。失败会再次回到 failed 态。
function manualReconnect() {
  if (!sfuClient) { reloadPage(); return }
  connState.value = 'reconnecting'
  sfuClient.reconnect()
}

function avatarChar(name) {
  return (name || '游').trim().charAt(0).toUpperCase()
}

// 远端流是否含视频轨（纯音频发布者渲染头像占位，而非黑屏）
function hasVideo(stream) {
  return !!stream && stream.getVideoTracks().length > 0
}
function hasLiveAudio(peerId) {
  const stream = remoteStreams.value[peerId]
  return !!stream && stream.getAudioTracks().some((track) => track.readyState === 'live' && track.enabled)
}

// ---- P1：邀请入口（顶栏「邀请」→ 弹层展示会议号/链接/复制）+ 空房等待态音柱 ----
const inviteOpen = ref(false)
const inviteButton = ref(null)
const inviteComposer = ref(null)
const inviteLink = ref('')
const inviteCopied = ref(false)
const roomIdCopied = ref(false)
const inviteFriends = ref([])
const inviteFriendsCursor = ref(null)
const inviteFriendsLoading = ref(false)
const inviteSending = ref(false)
const inviteError = ref('')
function flashCopied(flag) {
  flag.value = true
  setTimeout(() => (flag.value = false), 1500)
}
function openInvite() {
  if (inviteSending.value || inviteOpen.value) return
  inviteOpen.value = true
  if (!inviteLink.value) {
    loadPublicConfig().then(config => { inviteLink.value = inviteUrl(roomId.value, config) })
  }
  loadInviteFriends()
}
function closeInvite() {
  inviteOpen.value = false
  nextTick(() => inviteButton.value?.focus({ preventScroll: true }))
}

async function loadInviteFriends(cursor) {
  if (inviteFriendsLoading.value) return
  inviteFriendsLoading.value = true
  inviteError.value = ''
  try {
    const { data } = await api.get('/friends', { params: { limit: PAGE_LIMIT, cursor } })
    const { items, nextCursor } = data.data
    inviteFriends.value = cursor ? [...inviteFriends.value, ...items] : items
    inviteFriendsCursor.value = nextCursor
  } catch (error) {
    inviteError.value = error?.message || '无法加载好友'
  } finally {
    inviteFriendsLoading.value = false
  }
}

async function sendFriendInvite(payloads) {
  if (inviteSending.value) return
  inviteSending.value = true
  inviteError.value = ''
  try {
    const { sent, failures } = await sendInvitations(api, payloads)
    if (!failures.length) {
      if (inviteOpen.value) closeInvite()
      toast.success(`已邀请 ${sent} 位好友`)
    } else if (inviteOpen.value) {
      inviteComposer.value?.keepFailed(failures)
      inviteError.value = `${sent ? '已邀请 ' + sent + ' 人，' : ''}${failures.length} 人发送失败，请重试`
    } else {
      toast.warning(`${failures.length} 位好友邀请失败，请重新邀请`)
    }
  } finally {
    inviteSending.value = false
  }
}
function joinErrorText(error) {
  if (error?.diagnostic?.title) return error.diagnostic.title
  if (!error?.response) {
    const found = classifyApiError(error)
    if (found.code === 'api_unreachable' || found.code === 'api_timeout') return found.title
  }
  return error?.message || '加入会议失败'
}

async function copyInvite() {
  const link = inviteLink.value || inviteUrl(roomId.value, await loadPublicConfig())
  if (await copyText(link)) {
    flashCopied(inviteCopied)
    toast.success('邀请链接已复制')
  } else {
    toast.info('复制失败，请选择弹层里的链接')
  }
}

// ---- 电平引擎（抽出到 useAudioLevels，行为不变：共享 AudioContext + 50ms setInterval RMS）----
const {
  micLevel, micPeak, remoteLevels, diagCtx, diagTrack, diagDevice,
  ensureLevelCtx, resumeLevelCtx, attachLocalMeter, attachRemoteMeter,
  detachRemoteMeter, resetPeak, tapSnapshot
} = useAudioLevels({
  diagnostics: audioDiagnostics,
  getLocalTrack: () => sfuClient?.captureTrack?.() || sfuClient?.localStream?.getAudioTracks?.()[0],
  onLocalSpectrum: (frame, now) => {
    const decision = howlGuard.push(frame, 100)
    howlEffect.value = {
      ducked: Boolean(decision.ducked),
      gain: decision.gain,
      notches: decision.notches || []
    }
    sfuClient?.setFeedbackTargets?.(watchMode.value ? [] : decision.notches)
    if (decision.gain !== howlGain.value) {
      howlGain.value = decision.gain
      syncRemoteAudio()
    }
    if (micLive.value) {
      const metadata = audioDiagnostics ? { playback: 'playing', protection: howlEffect.value } : {}
      feedbackRisk.push({ id: 'local', ...frame, ...metadata, playing: true }, 100, now)
    } else {
      feedbackRisk.clearSource('local', { reason: 'muted', playback: 'muted' })
    }
    publishRisk()
  },
  onRemoteSpectrum: (peerId, frame, now) => {
    const id = `remote:${peerId}`
    if (!remotePlaying(peerId)) {
      if (!audioDiagnostics) feedbackRisk.clearSource(id)
      else {
        const blocked = playbackBlocked(`a-${peerId}`)
        const muted = speakerMuted.value || watchMode.value
        feedbackRisk.clearSource(id, {
          reason: blocked ? 'autoplay-blocked' : muted ? 'muted' : 'not-playing',
          playback: blocked ? 'blocked' : muted ? 'muted' : 'paused'
        })
      }
    }
    else feedbackRisk.push({ id, ...frame, playing: true }, 100, now)
    publishRisk()
  }
})

function downloadAudioDiagnostics() {
  if (!audioDiagnostics) return
  const taps = tapSnapshot()
  const withoutDeviceId = ({ deviceId, label, ...tap }) => tap
  const report = {
    ...feedbackRisk.diagnostics(),
    taps: {
      context: taps.context,
      local: withoutDeviceId(taps.local),
      remotes: Object.fromEntries(Object.entries(taps.remotes).map(([id, tap]) => [id, withoutDeviceId(tap)]))
    }
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'flow-audio-diagnostics.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function remotePlaying(peerId) {
  if (speakerMuted.value || watchMode.value) return false
  const element = audioEls[peerId]
  return remoteAudible({
    element,
    track: liveAudioTrack(remoteStreams.value[peerId]),
    blocked: playbackBlocked(`a-${peerId}`)
  })
}

function armRemoteAudio(peerId, stream) {
  const kick = () => {
    const el = audioEls[peerId]
    if (el) nudgePlayback(`a-${peerId}`)
  }
  const refresh = () => {
    if (liveAudioTrack(stream)) attachRemoteMeter(peerId, stream)
    else {
      detachRemoteMeter(peerId)
      feedbackRisk.clearSource(`remote:${peerId}`)
      publishRisk()
    }
  }
  if (stream && !meteredStreams.has(stream)) {
    meteredStreams.add(stream)
    stream.addEventListener('addtrack', (event) => {
      if (event.track?.kind !== 'audio') return
      event.track.addEventListener('unmute', kick)
      event.track.addEventListener('ended', refresh)
      refresh()
      kick()
    })
    stream.addEventListener('removetrack', (event) => {
      if (event.track?.kind === 'audio') refresh()
    })
  }
  stream?.getAudioTracks?.().forEach((track) => {
    track.addEventListener('unmute', kick)
    track.addEventListener('ended', refresh)
  })
  refresh()
}

// 设备切换后由父组件重挂电平（枚举与 switchMic 在 DeviceTestPanel 内）
function onMicSwitched(stream) {
  feedbackRisk.clearSource('local', { reason: 'input-switched', playback: 'switched' })
  publishRisk()
  attachLocalMeter(stream)
  resetPeak()
  armMicEndedWatch()
  refreshInputDevice()

}

// 麦克风故障后的重试：单发送轨替换（有 sender 走 replaceTrack 不重协商，
// 无 sender 才 publish），旧采集由 sfu-client 释放，避免重复音轨与重复协商
async function retryMic() {
  if (watchMode.value || pausedByHost.value) return
  if (companionAudio.value || transferring.value || receiving.value) return
  if (dictating.value) return
  if (!micLive.value) {
    if (isHosted.value) return toggleHostedMic()
    return openMicFromStopped()
  }
  try {
    await sfuClient.retryMic()
    micDenied.value = false
    // 只清掉 mic 类提示，保留 insecure_context / media_silent 等被动提示
    if (['permission_denied', 'device_missing', 'device_busy', 'device_failed'].includes(connHint.value?.code)) {
      connHint.value = null
    }
    attachLocalMeter(sfuClient.localStream)
    armMicEndedWatch()
  } catch (e) {
    micDenied.value = true
    if (e.diagnostic) connHint.value = e.diagnostic
    toast.warning(e.diagnostic?.title || '无法使用麦克风')
  }
}

// 输入设备热拔出/系统中断会结束轨道（track.stop() 不触发 ended，故切换设备不会误报）。
// 轨道一结束人就静默了——给出可行动提示，复用 micDenied 横幅的"重试"出口，而非无声失败。
function armMicEndedWatch() {
  const track = sfuClient?.localStream?.getAudioTracks?.()[0]
  if (!track) return
  const ended = () => {
    if (disposed || !sfuClient?.localStream?.getAudioTracks().includes(track)) return
    audioGate.close()
    isMuted.value = true
    hostedMicOn.value = false
    sfuClient.toggleMute(true)
    sfuClient.broadcast('mute', {})
    void sfuClient.disableMic()
    connHint.value = problem(
      'device_missing',
      '麦克风已断开',
      '输入设备被移除或连接中断。点"重试"重新连接，或在测试面板换一个输入设备。',
      false
    )
    micDenied.value = true
  }
  track.onended = ended
  const raw = sfuClient.captureTrack()
  if (raw && raw !== track) raw.onended = ended
}

// Editable controls and the invitation dialog own their keystrokes.
watch([micLive, connState, needsApproval, watchMode, companionAudio, transferring, receiving], () => {
  if (dictating.value && !canDictate()) book.value?.cancel()
}, { flush:'sync' })
const keys=notebookKeys({
  enabled(target) {
    if(!target?.matches || !tabKeys.value || !book.value || inviteOpen.value || needsApproval.value || qualityOpen.value ||
       document.querySelector('dialog[open], [aria-modal="true"]:not(.drawer)') ||
       (drawerOpen.value && drawerTab.value!=='book')) return false
    return target.matches('.book > textarea, .note-dock') ||
      !target.closest('input,select,textarea,[contenteditable],button,a,summary,[role="button"]')
  },
  previous() {
    const options=Array.from(document.querySelectorAll('button:not([disabled]),a[href],input,textarea,select'))
    options.reverse().find(el=>el.getClientRects().length && !el.closest('[inert]'))?.focus()
  },
  open(hold) {
    if(hold && dictating.value) return false
    if(fullscreenShare.value) closeFullscreen()
    if(hold) openDrawer('book')
    else toggleDrawer('book')
    nextTick(()=>{
      if(!drawerOpen.value || hold?.aborted) return
      book.value?.focus()
      if(hold) book.value?.toggleVoice(hold)
    })
  },
  release(discard) {book.value?.endHold(discard)}
})
function onKeydown(e) {
  if (preparing.value || pwGate.value || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
  if (e.target?.closest?.('dialog[open]') || document.querySelector('[role="alertdialog"]')) return
  if (waiting.value) {
    if (e.key === 'Escape' && inviteOpen.value) closeInvite()
    return
  }
  if(e.key==='Escape') keys.cancel()
  if (e.key === 'Tab' && e.target?.closest?.('button, a, select, summary, [role=button]')) return
  if(keys.keydown(e)) return
  if (book.value?.modal?.open) return
  if (needsApproval.value || e.repeat || e.isComposing) return
  const key = e.key.toLowerCase()
  if (e.target?.closest?.('input, select, textarea, [contenteditable=true]') && !e.target.closest('.book') && key !== 'escape') return
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !inviteOpen.value && book.value &&
      ['KeyN','KeyV','KeyX'].includes(e.code)) {
    e.preventDefault()
    if (e.code === 'KeyX') { book.value.snap(); return }
    if (fullscreenShare.value) closeFullscreen()
    if (e.code === 'KeyN') toggleDrawer('book')
    else openDrawer('book')
    nextTick(() => {
      if (drawerOpen.value) book.value?.focus()
      if (e.code === 'KeyV') book.value?.toggleVoice()
    })
    return
  }
  if (e.altKey || e.ctrlKey || e.metaKey) return
  if (key === 'escape') {
    if (qualityOpen.value) { qualityOpen.value = false; return }
    if (inviteOpen.value) closeInvite()
    else if (fullscreenShare.value) closeFullscreen()
    else if (boardOpen.value && !drawerOpen.value) boardOpen.value = false
    else if (annoEnabled.value) annoEnabled.value = false
    else drawerOpen.value = false
    return
  }
  if (inviteOpen.value || e.target?.closest?.('input, textarea, select, [contenteditable]')) return
  switch (key) {
    case 'm':
      onMicButton()
      break
    case 's':
      onShareButton()
      break
    case 'p':
      toggleDrawer('participants')
      break
    case 'i':
      openInvite()
      break
  }
}

// 共享启停串行队列：toggle 在执行时（而非点击时）判定状态，ended 回调把停止排队。
// 消除快速启停并发与协商异步窗口内的竞态；页面是共享结束策略的唯一责任方。
let shareQueue = Promise.resolve()
// 离开或主持式重连加一。进行中的采集在每个等待之后发现代际变了，就只释放轨道。
let shareEpoch = 0
// publish=false 时轨道还不在 localStream 上，断线清理看不见它。挂在这里，离开时停掉。
let pendingScreenCapture = null
function enqueueShare(op) {
  const run = shareQueue.then(op, op)
  shareQueue = run.then(() => {}, () => {})
  return run
}
function dropPendingCapture() {
  const pending = pendingScreenCapture
  pendingScreenCapture = null
  stopCaptureTracks(pending)
}
function stopCaptureTracks(stream) {
  try {
    stream?.getTracks?.().forEach(t => {
      try { t.onended = null } catch (_) {}
      t.stop()
    })
  } catch (_) {}
}
function shareAborted(epoch) {
  return epoch !== shareEpoch || !participantId.value
}

async function startScreenShare({ selfGrant = false, expectHolder = null } = {}) {
  // 同一队列里的下一次点击看到的是已经开始的共享，必须变成停止，而不是再采集一次。
  if (isScreenSharing.value) {
    await stopScreenShare()
    return
  }
  const epoch = shareEpoch
  let stream = null
  try {
    // 房主自获权：先在手势内采集（不发布），再读快照、自获授权，最后发布。
    // 取消选择器、授权失败、切出主持式、离会，都停在发布之前。
    stream = await sfuClient.startScreenShare({
      profile: shareProfile.value,
      // 原生停止栏 / 系统中断：停止排队执行，不与进行中的启动竞态
      onEnded: () => { enqueueShare(() => stopScreenShare()) },
      publish: false
    })
    pendingScreenCapture = stream
    if (shareAborted(epoch)) {
      await releaseCapturedScreen(stream)
      return
    }
    if (selfGrant) {
      await refreshFloor()
      if (shareAborted(epoch) || !isHosted.value || !isHost.value) {
        await releaseCapturedScreen(stream)
        return
      }
      const holder = screenHolderId.value == null ? null : Number(screenHolderId.value)
      const me = Number(participantId.value)
      if (holder != null && holder !== me && holder !== expectHolder) {
        await releaseCapturedScreen(stream)
        toast.info('另一位成员已获得共享权')
        return
      }
      let snap
      try {
        snap = await floorAct('screen/grant', { participantId: participantId.value })
      } catch (e) {
        await releaseCapturedScreen(stream)
        toast.error(e.message || '无法获取共享权')
        return
      }
      // 轨道已死、人已离开、或响应没有把共享权交给自己：不发布。
      // mediaApplied=false 仍发布。SFU 在快照落地后会挂上已有的轨；
      // 同一份快照让界面写「策略同步中」，不把限制说成已经生效。
      if (shareAborted(epoch) || !snap?.you?.holdsScreen || !stream.getVideoTracks().some(t => t.readyState === 'live')) {
        await releaseCapturedScreen(stream)
        return
      }
      try {
        await sfuClient.replaceVideoTrack(stream.getVideoTracks()[0])
      } catch (e) {
        await releaseCapturedScreen(stream)
        throw e
      }
    } else {
      if (pausedByHost.value || (isHosted.value && !holdsScreen.value)) {
        await releaseCapturedScreen(stream)
        return
      }
      await sfuClient.replaceVideoTrack(stream.getVideoTracks()[0])
    }
    if (shareAborted(epoch) || (isHosted.value && selfGrant && !holdsScreen.value)) {
      await releaseCapturedScreen(stream)
      return
    }
    if (pendingScreenCapture === stream) pendingScreenCapture = null
    screenStream.value = stream

    // 先置状态让 v-if 磁贴渲染，下一帧 ref 就绪后再挂预览（否则 srcObject 永远挂不上）
    currentScreenShare.value = stream
    sendInk(localInk.value,'screen-share-start')
    isScreenSharing.value = true
    await nextTick()
    if (shareAborted(epoch)) {
      await stopScreenShare()
      return
    }
    // 本地显示屏幕共享（静音防回授；本地声音不经扬声器回放）
    if (screenVideoRef.value) {
      attachPlayback('local-screen', screenVideoRef.value, stream, { muted: routeMuted('local-screen') })
    }
  } catch (e) {
    if (stream && screenStream.value !== stream) await releaseCapturedScreen(stream)
    const info = mediaErrorInfo(e, 'screen')
    if (info.canceled) {
      toast.info(info.title) // 用户取消系统选择器不是故障
    } else {
      console.error('Screen share failed:', e)
      toast.error(info.title)
    }
  }
}

// 获权失败/采集已死/人已离开：释放刚采集的屏幕轨道并撤下发送轨，不留共享态。
async function releaseCapturedScreen(stream) {
  if (pendingScreenCapture === stream) pendingScreenCapture = null
  stopCaptureTracks(stream)
  try { await sfuClient?.stopScreenShare() } catch (_) {}
}

async function stopScreenShare() {
  // 幂等：重复 ended / 快速启停只释放与通知一次
  if (!screenStream.value) return
  screenStream.value.getTracks().forEach(track => track.stop())
  detachPlayback('local-screen')
  if (screenVideoRef.value) screenVideoRef.value.srcObject = null
  screenStream.value = null
  sendInk(localInk.value,'screen-share-stop')
  currentScreenShare.value = null
  isScreenSharing.value = false
  annoEnabled.value = false // 共享结束，批注随之退出

  // 无摄像头（§1 决策）：共享结束即回到无视频发布状态
  try {
    await sfuClient.stopScreenShare()
  } catch (e) {
    console.error('Failed to stop screen share:', e)
  }
}

async function leaveMeeting() {
  try {
    await confirmBox({
      title: '离开会议',
      message: notesExitMessage() || '确定要离开会议吗？',
      confirmText: '离开',
      cancelText: '取消'
    })
  } catch {
    return
  }

  cleanup()
  router.push(hasArchive ? '/history' : '/')
}

let endingMeeting = false
async function endMeeting() {
  if (endingMeeting) return
  try {
    await confirmBox({
      title: '结束会议',
      message: '结束后所有人将被请出会议。' + notesExitMessage(),
      confirmText: '结束会议',
      cancelText: '取消',
      danger: true
    })
  } catch {
    return
  }

  try {
    if (endingMeeting) return
    endingMeeting = true
    stopTranscript()
    sfuClient?.suppressReconnect()
    await meetingStore.endMeeting(roomId.value)
    toast.success('会议已结束', 'meeting-end')
  } catch (e) {
    endingMeeting = false
    toast.error(e.message || '未能确认会议结束，请重试')
    if (!sfuClient?.resumeAfterHandover()) manualReconnect()
    await refreshFloorAndNames()
    return
  }

  cleanup()
  router.push(hasArchive ? '/history' : '/')
}

function cleanup() {
  book.value?.cancel()
  disposed = true
  stopTranscript()
  feedbackRisk.reset()
  publishRisk()
  shareEpoch += 1
  dropPendingCapture()
  if (screenStream.value) {
    stopCaptureTracks(screenStream.value)
    screenStream.value = null
    currentScreenShare.value = null
    isScreenSharing.value = false
  }

  // 登记离开：后端在最后一人离开时自动结束会议（防幽灵会议）。
  // 不 await——cleanup 也可能跑在卸载路径上，失败静默（对账由后端读时 reconcile 兜底）
  if (participantId.value && !transferring.value && !receiving.value) {
    meetingStore.leaveMeeting(participantId.value).catch(() => {})
    participantId.value = null
  }

  sfuClient?.disconnect()
  meetingStore.reset()
}
</script>

<style scoped>
.mp {
  width: 100%;
  height: 100vh;            /* 旧浏览器回退 */
  height: 100dvh;           /* 动态视口：iOS 工具栏收起/展开不遮挡 */
  height: var(--vvh, 100dvh); /* visualViewport 实测（含软键盘收缩），由 useViewport 写入 */
  display: flex;
  flex-direction: column;
  background: var(--ink-1);
  color: var(--text-1);
  overflow: hidden;
}
.mp .onair-dot { animation: none; box-shadow: none; }

/* ---- 顶栏 ---- */
.topbar {
  height: calc(58px + env(safe-area-inset-top, 0px));
  padding: env(safe-area-inset-top, 0px) 20px 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--line-soft);
  position: relative;
  z-index: 5;
}
.tb-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
.room-name {
  font-family: var(--font-display);
  font-weight: 600;
  font-size: 15px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tb-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.icon-btn {
  position: relative;
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}
.icon-btn:hover { background: var(--ink-3); color: var(--text-1); }
.tb-count { font-size: 12px; font-weight: 650; font-variant-numeric: tabular-nums; }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.conn-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  color: var(--text-2);
  border-radius: 6px;
  padding: 4px 6px;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.conn-status:hover { background: var(--ink-3); color: var(--text-1); }
.conn-status.reconnecting,
.conn-status.failed,
.conn-status.unstable,
.conn-status.playback-blocked,
.conn-status.background { color: var(--amber); }
.nq-wrap { position: relative; flex-shrink: 0; }
.nq {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 14px;
}
.nq-bar {
  width: 3px;
  border-radius: 0;
  background: #c5ccd4;
}
.nq-bar:nth-child(1) { height: 5px; }
.nq-bar:nth-child(2) { height: 9px; }
.nq-bar:nth-child(3) { height: 13px; }
.nq-bar.on.green { background: var(--green); }
.nq-bar.on.amber { background: var(--amber); }
.nq-bar.on.red { background: #dc2626; }
.nq-pop {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  z-index: 40;
  width: min(260px, calc(100vw - 24px));
  padding: 12px 14px;
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: var(--dock-shadow);
}
.nq-pop-title {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 650;
}
.nq-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 3px 0;
  font-size: 12px;
  color: var(--text-3);
}
.nq-row span:last-child {
  font-family: var(--font-mono);
  color: var(--text-1);
}
.nq-more {
  width: 100%;
  margin-top: 10px;
  min-height: 36px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: transparent;
  color: var(--text-1);
  font: inherit;
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
}
.nq-more:hover { border-color: var(--text-3); }

/* ---- 视频区 ---- */
.stage {
  flex: 1;
  position: relative;
  /* 底部留出控制坞悬浮空间 + 安全区；左右避开刘海/圆角 */
  padding: 18px calc(20px + env(safe-area-inset-right, 0px)) calc(96px + env(safe-area-inset-bottom, 0px)) calc(20px + env(safe-area-inset-left, 0px));
  overflow-y: auto;
  overscroll-behavior: contain; /* 会中滚动不触发整页下拉刷新 */
  z-index: 1;
  transition: filter 0.25s, opacity 0.25s;
}
.stage.dimmed .grid {
  filter: grayscale(0.5);
  opacity: 0.55;
}
.grid {
  display: grid;
  gap: 14px;
  max-width: 1400px;
  margin: 0 auto;
  justify-content: center;
}
/* 布局算法档位（设计文档 5.2） */
.layout-1 { grid-template-columns: minmax(280px, 480px); }
.layout-2 { grid-template-columns: repeat(2, minmax(320px, 640px)); }
.layout-4 { grid-template-columns: repeat(2, minmax(280px, 480px)); }
.layout-9 { grid-template-columns: repeat(3, minmax(240px, 400px)); }
.layout-many { grid-template-columns: repeat(4, minmax(200px, 320px)); }
.layout-presenter {
  grid-template-columns: 2.6fr 1fr;
  grid-auto-rows: minmax(120px, auto);
  max-width: 1400px;
}
.layout-presenter .tile.screen {
  /* 显式占主列：远端共享者磁贴 DOM 序在本地磁贴之后，靠显式定位保证它进 2.6fr 主区 */
  grid-column: 1;
  grid-row: 1 / span 3;
  aspect-ratio: auto;
}
@media (max-width: 900px) {
  .layout-2, .layout-4, .layout-9, .layout-many { grid-template-columns: 1fr; }
  .layout-presenter { grid-template-columns: 1fr; }
  .layout-presenter .tile.screen { grid-row: auto; order:-1 }
}
.tile {
  position: relative;
  aspect-ratio: 16 / 10;
  background: var(--ink-0);
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-m);
  overflow: hidden;
}
.tile video { width: 100%; height: 100%; object-fit: cover; }
.tile.screen video { object-fit: contain; background: #000; }
.fallback {
  position: absolute; inset: 0;
  display: flex; align-items: center; justify-content: center;
  background: var(--ink-2);
}
.avatar {
  width: 64px; height: 64px;
  border-radius: 50%;
  background: var(--ink-4);
  border: 1px solid var(--line);
  display: flex; align-items: center; justify-content: center;
  font-size: 24px;
  font-family: var(--font-display);
  font-weight: 600;
  color: var(--text-2);
}
.tag {
  position: absolute;
  left: 10px; bottom: 10px;
  display: flex; align-items: center; gap: 6px;
  background: rgba(6, 8, 11, 0.62);
  backdrop-filter: blur(8px);
  border-radius: 7px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--text-1);
}
.tag-ico { color: var(--signal); font-size: 13px; }

/* 屏幕共享角标（amber，右上） */
.share-badge {
  position: absolute;
  top: 10px; right: 10px;
  background: var(--amber);
  color: #1a1405;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  border-radius: 6px;
  padding: 3px 8px;
  z-index: 2;
}

/* Keep the transcript readable over both light and dark video. */
.meeting-captions {
  position: absolute;
  bottom: calc(var(--dock-height, 72px) + 30px + env(safe-area-inset-bottom, 0px));
  left: 50%;
  transform: translateX(-50%);
  width: min(680px, calc(100% - 32px));
  max-height: 36dvh;
  display: flex;
  flex-direction: column;
  justify-content: safe flex-end;
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  padding: 14px 20px;
  border: 1px solid #ffffff2b;
  border-radius: 14px;
  background: rgb(14 19 25 / 94%);
  color: #f7fafc;
  box-shadow: 0 6px 24px #0003;
  --caption-warning: #ffcf88;
  z-index: 12;
}
.meeting-captions :deep(.translated) { color: #9ef0d2 }
.meeting-captions :deep(article) { flex: none }
@media (max-width: 680px), (max-height: 520px) {
  .meeting-captions { padding: 9px 12px; max-height: 34dvh; font-size: 14px }
  .meeting-captions :deep(article:not(:last-child)) { display: none }
  .meeting-captions :deep(article:last-child) { margin: 0; padding: 0; border: 0 }
}
.approval-dialog { border:0; color:var(--text-1); background:var(--paper,#fff); border-radius:20px; padding:24px; width:min(410px,calc(100vw - 36px)); margin:auto; box-sizing:border-box; box-shadow:0 16px 64px #14254233 }
.approval-dialog::backdrop { background:#14233d66 }
.approval-dialog h2 { margin:0 0 14px; font-size:19px }
.approval-dialog p { margin:0 0 10px; line-height:1.65; font-size:14px; color:var(--text-2) }
.approval-dialog div { margin-top:20px; display:flex; gap:10px; flex-wrap:wrap }
.approval-dialog button { font-weight:600; cursor:pointer; flex:1 0 auto; padding:10px 16px; border:0; border-radius:12px; min-height:44px; color:var(--text-1); background:var(--ink-4) }
.approval-dialog .agree { color:#fff; background:var(--signal) }
.note-permission, .notes-status { flex-wrap:wrap; height:auto; white-space:normal }
.note-permission span { flex:1 1 240px; line-height:1.5 }
/* ---- 状态横幅 ---- */
.banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 8px 16px;
  font-size: 13px;
  z-index: 15;
  position: relative;
}
.banner-amber {
  background: var(--amber);
  color: #1a1405;
}
.banner-amber .onair-dot { background: #1a1405; animation: none; }
.banner-signal {
  background: var(--signal);
  color: #fff;
}
.banner-btn {
  margin-left: 10px;
  background: rgba(255, 255, 255, 0.18);
  border: 1px solid rgba(255, 255, 255, 0.5);
  color: #fff;
  border-radius: 6px;
  padding: 3px 12px;
  font-size: 12px;
  cursor: pointer;
}
.banner-btn:hover { background: rgba(255, 255, 255, 0.3); }
.note-permission .banner-btn, .notes-status .banner-btn {
  margin-left: 0;
  background: #fff9ed;
  border-color: #6b360c4a;
  color: #502803;
  font-weight: 600;
  min-height: 32px;
}
.note-permission .banner-btn:hover, .notes-status .banner-btn:hover { background: white }
@media (max-width: 768px) {
  .note-permission .banner-btn, .notes-status .banner-btn { min-height: 44px }
  .note-permission span { flex:1 1 140px }
}
.banner-signal { align-items: flex-start; }
.banner-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; text-align: left; }
.banner-title { font-size: 13px; font-weight: 600; }
.banner-detail { font-size: 12px; opacity: 0.92; }
.banner-action { font-size: 11.5px; opacity: 0.82; line-height: 1.45; }
.banner-signal .banner-btn { margin-left: auto; flex-shrink: 0; align-self: center; }
.banner-risk {
  justify-content: flex-start;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 8px 16px;
  background: #fff7ed;
  color: #7c2d12;
  border-bottom: 1px solid #fed7aa;
  text-align: left;
}
.risk-copy { margin: 0; flex: 1 1 280px; font-size: 13px; line-height: 1.45; }
.risk-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.risk-btn {
  min-height: 32px;
  border: 1px solid #fdba74;
  background: #fff;
  color: #9a3412;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.risk-btn:hover { background: #ffedd5; }
.risk-why { flex-basis: 100%; margin: 0; font-size: 12px; line-height: 1.5; }
.howl-note { margin: 0 8px 12px; font-size: 12px; line-height: 1.5; color: var(--text-3); }

/* ---- 空房等待态（克制，无营销按钮）---- */
.guide {
  position: relative;
  margin: 18px auto 0;
  width: min(480px, 100%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
  z-index: 2;
}
.guide-title { font-size: 15px; font-weight: 600; }
.guide-sub { font-size: 12.5px; color: var(--text-2); }

/* ---- 邀请弹层（点击顶栏「邀请」后出现）---- */
.invite-overlay {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(15, 23, 42, 0.28);
  backdrop-filter: blur(3px);
  animation: fade-in 0.18s ease both;
}
.invite-dialog {
  width: min(460px, 100%);
  max-width: 100%;
  max-height: calc(var(--vvh, 100dvh) - 40px);
  min-width: 0;
  overflow-y: auto;
  background: var(--ink-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.22);
  padding: 20px 22px 18px;
  animation: rise-in 0.25s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.invite-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.invite-title { font-family: var(--font-display); font-size: 16px; font-weight: 600; color: var(--text-1); }
.invite-x {
  display: grid; place-items: center;
  width: 30px; height: 30px;
  border: 1px solid var(--line); border-radius: 8px;
  background: var(--ink-2); color: var(--text-2);
  cursor: pointer; transition: background 0.15s, color 0.15s;
}
.invite-x:hover { background: var(--ink-3); color: var(--text-1); }
.invite-row { display: flex; align-items: center; gap: 10px; padding: 11px 0; border-top: 1px solid var(--line-soft); }
.ir-label { font-size: 12px; color: var(--text-3); width: 56px; flex-shrink: 0; }
.ir-value { flex: 1; min-width: 0; font-size: 14px; color: var(--text-1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ir-value.mono { font-family: var(--font-mono); letter-spacing: 0.08em; }
.ir-value.link { font-size: 12.5px; color: var(--text-2); }
.ir-copy {
  display: flex; align-items: center; gap: 4px; flex-shrink: 0;
  background: var(--ink-3); border: 1px solid var(--line); color: var(--text-1);
  border-radius: var(--radius-s); padding: 7px 12px;
  font-size: 13px; font-weight: 600; cursor: pointer; transition: background 0.15s;
}
.ir-copy:hover { background: var(--signal-soft); color: var(--signal); }
.ir-copy:disabled { opacity: 0.5; cursor: default; }
.ir-copy.ok { background: var(--signal-soft); color: var(--signal); }
.invite-tip { margin-top: 12px; font-size: 12px; color: var(--text-3); line-height: 1.5; }
.invite-tip[role="alert"] { color: #b45309; }
.invite-friends { border-top: 1px solid var(--line-soft); padding-top: 12px; }
.invite-friends .ir-copy { margin-top: 8px; }
@keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
.mic-test {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}
.mic-test-label { font-size: 11px; color: var(--text-3); letter-spacing: 0.08em; }
.meter {
  width: 140px;
  height: 6px;
  background: var(--ink-1);
  border-radius: 3px;
  overflow: hidden;
}
.meter-fill {
  height: 100%;
  background: var(--green);
  border-radius: 3px;
  transition: width 0.08s linear;
}
.mic-test-hint { font-size: 11px; color: var(--text-3); }

/* ---- 重连失败 ---- */
.failed {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: var(--ink-1);
  z-index: 12;
}
.failed-title { font-size: 20px; font-weight: 600; font-family: var(--font-display); }
.failed-sub { font-size: 13px; color: var(--text-2); }
.failed-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; margin-top: 14px; }
.btn-primary {
  background: var(--signal);
  border: none;
  color: #fff;
  border-radius: var(--radius-s);
  padding: 11px 26px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.2s;
}
.btn-primary:hover { background: #3b74f0; }
.btn-ghost {
  background: transparent;
  border: 1px solid var(--line);
  color: var(--text-2);
  border-radius: var(--radius-s);
  padding: 11px 26px;
  font-size: 14px;
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s;
}
.btn-ghost:hover { color: var(--text-1); border-color: var(--text-3); }

/* ---- +N 角标磁贴 ---- */
.more-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  background: var(--ink-2);
  transition: background 0.2s;
}
.more-tile:hover { background: var(--ink-3); }
.more-num {
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 700;
  color: var(--text-2);
}
.more-text { font-size: 12px; color: var(--text-3); }

/* ---- 抽屉（参与者/转录共用） ---- */
.drawer {
  position: fixed;
  top: calc(58px + env(safe-area-inset-top, 0px)); right: 0; bottom: 0;
  width: min(360px, 100%);
  background: var(--ink-2);
  border-left: 1px solid var(--line);
  transform: translateX(100%);
  transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1); /* 设计文档：面板进出 ≤250ms */
  z-index: 20;
  display: flex;
  flex-direction: column;
}
.drawer.open { transform: translateX(0); }
/* 下拉把手：桌面侧栏形态隐藏，≤1199 bottom-sheet 形态显示（见响应式块） */
.drawer-grip { display: none; }
.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-2);
  border-bottom: 1px solid var(--line-soft);
  letter-spacing: 0.05em;
}
/* Tab 化（参与者/转录二合一） */
.drawer-tabs { display: flex; gap: 4px; }
.dtab {
  background: transparent;
  border: none;
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-3);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.dtab:hover { color: var(--text-1); }
.dtab.active { background: var(--signal-soft); color: var(--signal); }
.drawer-title { margin: 0; font-size: 16px; font-weight: 650; color: var(--text-1); letter-spacing: 0; flex: 1; }
.drawer-close { display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 8px; background: transparent; cursor: pointer; color: var(--text-3); font-size: 18px; }
.drawer-close:hover { color: var(--text-1); }
.drawer-list { flex: 1; overflow-x: hidden; overflow-y: auto; padding: 10px 14px 24px; }
.drawer-chat { min-height: 0; padding: 10px 8px 16px; }
.settings-nav { display: flex; gap: 4px; background: var(--ink-3); padding: 4px; border-radius: 9px; margin: 2px 2px 10px; }
.settings-nav button { flex: 1; border: 0; background: transparent; color: var(--text-2); padding: 9px 4px; border-radius: 6px; cursor: pointer; font: inherit; font-size: 13px; }
.settings-nav button.active { background: var(--ink-2); color: var(--text-1); font-weight: 650; box-shadow: 0 1px 4px #151b2710; }
.settings-panel .set-sec { padding: 4px 4px 16px; }
.set-note, .test-hint, .howl-note, .mode-note { overflow-wrap: anywhere; }
.p-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border-radius: var(--radius-s);
}
.p-row:hover { background: var(--ink-3); }
.p-row.me { background: var(--signal-soft); }
.p-avatar {
  width: 30px; height: 30px;
  border-radius: 50%;
  background: var(--ink-4);
  display: flex; align-items: center; justify-content: center;
  font-size: 13px;
  color: var(--text-2);
  flex-shrink: 0;
}
.p-name { flex: 1; font-size: 13.5px; }
.p-ico.on { color: var(--green); }
.p-ico.off { color: var(--signal); }
.t-item { padding: 10px; border-bottom: 1px solid var(--line-soft); }
.t-head { display: flex; justify-content: space-between; margin-bottom: 4px; }
.t-speaker { font-size: 12.5px; font-weight: 600; color: var(--signal); }
.t-time { font-size: 11.5px; color: var(--text-3); font-family: var(--font-mono); }
.t-text { font-size: 13.5px; line-height: 1.6; color: var(--text-2); }
.t-empty { text-align: center; color: var(--text-3); padding: 40px 0; font-size: 13px; }

/* ---- 主持式：模式标识 / 发言权面板（克制密度，沿用 ON AIR 语言）---- */
.mode-chip {
  font-size: 12px; font-weight: 600;
  padding: 2px 0; white-space: nowrap;
  color: var(--text-3); background: none; border: none;
}
.mode-chip.hosted { color: var(--signal); }
.icon-btn .tb-badge { position: absolute; top: 1px; right: 1px; margin-left: 0; }
.tb-badge, .dtab-badge {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 17px; height: 17px; padding: 0 5px; margin-left: 6px;
  border-radius: 999px; background: var(--signal); color: #fff;
  font-size: 11px; font-weight: 700; line-height: 1;
}
.floor-panel { display: flex; flex-direction: column; gap: 4px; }
.floor-sec { padding: 10px; border-bottom: 1px solid var(--line-soft); }
.floor-sec:last-child { border-bottom: none; }
.floor-sec-title {
  font-size: 11.5px; font-weight: 700; letter-spacing: 0.05em;
  color: var(--text-3); margin-bottom: 8px; display: flex; align-items: center; gap: 6px;
}
.floor-count { color: var(--signal); font-family: var(--font-mono); }
.floor-me { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.floor-state {
  font-size: 12px; font-weight: 600; padding: 3px 10px; border-radius: 999px;
  background: var(--ink-3); color: var(--text-2); border: 1px solid var(--line);
}
.floor-state.live { background: rgba(22, 163, 74, 0.12); color: var(--green); border-color: var(--green); }
.floor-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.mini-btn {
  border: 1px solid var(--line); background: var(--ink-4); color: var(--text-1);
  border-radius: 999px; padding: 6px 12px; font-size: 12.5px; font-weight: 600;
  cursor: pointer; transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.mini-btn:hover { background: var(--ink-3); }
.mini-btn.on { background: var(--signal-soft); color: var(--signal); border-color: var(--signal); }
.mini-btn.ghost { background: transparent; color: var(--text-2); }
.mini-btn.ghost:hover { background: var(--ink-3); color: var(--text-1); }
.mini-btn.danger { background: transparent; color: var(--signal); border-color: var(--signal); }
.mini-btn.danger:hover { background: var(--signal-soft); }
.floor-transfer { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }
.floor-transfer-label { font-size: 11.5px; color: var(--text-3); font-weight: 600; }
.floor-holder { display: flex; align-items: center; gap: 8px; padding: 5px 0; }
.fh-label {
  font-size: 11px; font-weight: 700; color: var(--text-3);
  background: var(--ink-3); border-radius: 5px; padding: 2px 7px; flex-shrink: 0;
}
.fh-name { flex: 1; font-size: 13px; color: var(--text-1); }
.floor-warn { font-size: 11.5px; color: var(--amber); margin-top: 6px; }
.floor-empty { font-size: 12.5px; color: var(--text-3); padding: 4px 0 8px; }
.floor-req { display: flex; align-items: center; gap: 6px; padding: 5px 0; }
.fr-name { flex: 1; font-size: 13px; color: var(--text-1); }
.mode-switch { display: flex; gap: 6px; }
.mode-opt {
  flex: 1; border: 1px solid var(--line); background: var(--ink-2); color: var(--text-2);
  border-radius: var(--radius-s); padding: 9px 10px; font-size: 13px; font-weight: 600;
  cursor: pointer; transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.mode-opt:hover:not(:disabled) { background: var(--ink-3); }
.mode-opt.on { background: var(--signal-soft); color: var(--signal); border-color: var(--signal); }
.mode-opt:disabled { opacity: 0.6; cursor: default; }
.mode-note { font-size: 12px; color: var(--text-3); line-height: 1.5; margin: 8px 0 0; }
.set-sec { padding: 4px 8px 16px; border-bottom: 1px solid var(--line-soft); }
.set-sec:last-child { border-bottom: none; }
.set-title { margin: 12px 0 8px; font-size: 13px; font-weight: 650; color: var(--text-1); }
.set-note { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--text-2); }
.set-row {
  margin-top: 10px;
  min-height: 40px;
  width: 100%;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--ink-2);
  color: var(--text-1);
  font-weight: 600;
  cursor: pointer;
}

/* ---- 控制坞 ---- */
.dock-wrap {
  position: fixed;
  left: 0; right: 0; bottom: calc(22px + env(safe-area-inset-bottom, 0px));
  display: flex;
  justify-content: center;
  z-index: 30;
  pointer-events: none;
  padding: 0 env(safe-area-inset-right, 0px) 0 env(safe-area-inset-left, 0px);
}
@media (min-width: 1200px) { .drawer-visible .dock-wrap { right: 360px; } }
.dock {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  background: rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(16px);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 10px 14px;
  box-shadow: var(--dock-shadow);
}
.dock-btn {
  width: 46px; height: 46px;
  border-radius: 50%;
  border: none;
  background: var(--ink-4);
  color: var(--text-1);
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
  transition: background 0.2s, transform 0.15s, color 0.2s;
}
.dock-btn:hover { background: var(--ink-3); transform: translateY(-2px); }
.dock-btn.live { background: #e7f6ee; color: #15803d; box-shadow: inset 0 0 0 1.5px #15803d; }
.dock-btn.off { background: var(--signal); color: #fff; }
.dock-btn.muted { background: #9a3412; color: #fff; }
.dock-btn.note-dock { font-size:13px; font-weight:650; white-space:nowrap }
.dock-btn.warn { background: var(--amber); color: #1a1405; }
.dock-btn.on { background: var(--signal-soft); color: var(--signal); }
.dock-btn.blocked { opacity: 0.45; }
.dock-btn.blocked:hover { transform: none; }
.dock-btn.record-action { width:auto; color:var(--text-1); font-size:13px; font-weight:650; padding:0 13px; border-radius:999px; white-space:nowrap }
.dock-btn.record-action.recording { color:#ae2419; background:#ffebe8 }
.dock-btn.record-action:disabled { opacity:.65; cursor:wait }
.dock-btn.caption-dock { width:auto; border-radius:999px; padding:0 13px; gap:6px; font-size:13px; font-weight:650; white-space:nowrap }
@media(max-width:900px) { .dock-btn.caption-dock { width:44px; padding:0 } .caption-dock span { display:none } }
.dock-btn.share-btn {
  width: auto;
  min-width: 46px;
  height: 46px;
  padding: 0 14px 0 12px;
  border-radius: 999px;
  gap: 6px;
}
.share-label { font-size: 13px; font-weight: 650; line-height: 1; white-space: nowrap; }
.chat-dock { position: relative; width: auto; min-width: 46px; border-radius: 999px; gap: 6px; padding: 0 12px; }
.chat-dock-label { font-size: 13px; font-weight: 650; white-space: nowrap; }
.chat-floats {
  position: fixed; z-index: 19; left: max(24px, env(safe-area-inset-left));
  bottom: calc(104px + env(safe-area-inset-bottom)); max-width: min(420px, calc(100vw - 48px));
  display: flex; flex-direction: column; align-items: flex-start; gap: 7px; pointer-events: none;
}
.chat-float-item {
  position: relative; display: flex; align-items: flex-start; max-width: 100%;
  min-width: 0; font-size: 13px; line-height: 1.55; transform-origin: left bottom;
}
.chat-float-copy { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.chat-float-copy strong {
  flex: 0 1 auto; max-width: 112px; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; font-size: 12px; font-weight: 650;
}
.chat-float-text {
  flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; display: -webkit-box;
  -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
}
/* A: subtle light surface, matching the meeting dock and blue accent. */
.chat-floats--glass .chat-float-item {
  background: rgba(255,255,255,.86); backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  border: 1px solid rgba(255,255,255,.66); border-radius: 18px;
  padding: 8px 14px; color: #19222e; box-shadow: 0 3px 14px #14243814;
}
.chat-floats--glass strong { color: #2563eb; }
/* C: small notification rail, independent of conversation-bubble shapes. */
.chat-floats--rail .chat-float-item {
  gap: 10px; padding: 8px 12px 8px 9px; color: #19222e;
  background: rgba(248,250,252,.95); border-radius: 7px;
  box-shadow: 0 2px 10px #1424381c; backdrop-filter: blur(10px);
}
.chat-floats--rail .chat-float-mark {
  align-self: stretch; width: 3px; flex: none; border-radius: 2px; background: #2563eb;
}
.chat-floats--rail .chat-float-copy { flex-direction: column; align-items: flex-start; gap: 1px; }
.chat-floats--rail strong { color: #69778b; font-size: 11px; }
.chat-float-enter-active { transition: transform .4s cubic-bezier(.2,.8,.2,1), opacity .3s ease; }
.chat-float-leave-active { position: absolute; left: 0; transition: transform .48s ease, opacity .48s ease; }
.chat-float-move { transition: transform .42s cubic-bezier(.2,.8,.2,1); }
.chat-float-enter-from { opacity: 0; transform: translateY(10px); }
.chat-float-leave-to { opacity: 0; transform: translateY(-8px); }
.popup-style-picker { margin-top: 10px; }
.popup-style-controls { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.popup-style-option {
  display: flex; align-items: center; justify-content: center; min-width: 0;
  padding: 4px; border: 1px solid transparent; border-radius: 9px;
  color: var(--text-1); background: transparent; cursor: pointer;
}
.popup-style-option.selected { border-color: var(--signal); }
.popup-style-option:focus-visible { outline: 2px solid var(--signal); outline-offset: 2px; }
.popup-style-option:disabled { cursor: default; }
.popup-style-example { display: flex; min-width: 0; max-width: 100%; }
.popup-style-example .chat-float-item { pointer-events: none; }
.popup-style-example .chat-float-copy { gap: 4px; }
.popup-style-example .chat-float-text { white-space: nowrap; font-size: 12px; }
.popup-style-example.chat-floats--glass .chat-float-item { padding: 8px; }
.setting-toggle { display: flex; align-items: center; justify-content: space-between; gap: 16px; font-size: 13px; color: var(--text-1); cursor: pointer; }
.setting-toggle small { display: block; margin-top: 4px; color: var(--text-3); font-size: 12px; }
.setting-toggle input { width: 36px; height: 20px; accent-color: var(--signal); flex-shrink: 0; }
@media (max-width: 768px) { .dock-btn.chat-dock { width: 44px; padding: 0; } .chat-dock-label { display: none; } .chat-floats { bottom: calc(142px + env(safe-area-inset-bottom)); left: 12px; max-width: calc(100vw - 24px); } .chat-float-copy strong { max-width: 88px; } }
@media (prefers-reduced-motion: reduce) { .chat-float-enter-active, .chat-float-leave-active, .chat-float-move { transition: none; } }
.chat-dock .chat-dock-badge { position: absolute; top: -3px; right: -3px; margin: 0; }
.dock-sep { width: 1px; height: 26px; background: var(--line); margin: 0 4px; }
.leave-btn {
  border: 1px solid var(--signal);
  background: transparent;
  color: var(--signal);
  border-radius: 999px;
  padding: 11px 20px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.2s, color 0.2s;
}
.leave-btn:hover { background: var(--signal-soft); }
.leave-btn.danger { background: #b42318; color: #fff; border-color: #b42318; }
.leave-btn.danger:hover { background: #912018; }

/* ---- 说话高亮：谁在说话，磁贴描边给出答案 ---- */
.tile.speaking { box-shadow: 0 0 0 2px var(--green); }

/* ---- 私密会议密码门（与登录页同一语言） ---- */
.output-select { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-block:12px; font-size:14px }
.output-select select { min-width:0; max-width:65%; padding:8px; border:1px solid var(--line); background:var(--ink-1); color:var(--text-1); border-radius:8px }
.gate {
  overflow-y:auto;
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(1100px 520px at 78% -12%, rgba(37, 99, 235, 0.08), transparent 60%),
    var(--ink-1);
  padding: 20px;
  /* 软键盘弹起时把密码卡上移，输入框不被键盘盖住（--kbd 由 useViewport 实测） */
  padding-bottom: calc(20px + var(--kbd, 0px));
  transition: padding-bottom 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.gate-card {
  margin-block:auto;
  width: 360px;
  max-width: 100%;
  background: rgba(255, 255, 255, 0.82);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  padding: 28px 28px 22px;
  backdrop-filter: blur(14px);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.12);
  animation: rise-in 0.25s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.booking { width: 408px; max-height: 100%; overflow: auto; overflow-wrap: anywhere; }
.booking-day { display: flex; align-items: center; gap: 7px; margin-bottom: 12px; color: var(--signal); font-size: 14px; font-weight: 600; }
.booking dl { display: grid; gap: 15px; padding: 18px 0; border-block: 1px solid var(--line); margin-bottom: 16px; }
.booking dl div, .booking-links { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.booking dt { font-size: 13px; color: var(--text-2); flex-shrink: 0; }
.booking dd { text-align: right; font-size: 15px; font-variant-numeric: tabular-nums; font-weight: 600; }
.booking dd button { border: 0; color: var(--signal); background: none; cursor: pointer; padding: 4px; }
.booking .btn + .btn { margin-top: 8px; }
.booking-links .gate-back { margin: 14px 0 0; min-height: 32px; }
.booking-links .gate-back:last-child:not(:only-child) { color: #ae2419; }
.gate .onair-text {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.3em;
  color: var(--signal);
}
.gate-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.gate-sub {
  margin: 8px 0 20px;
  color: var(--text-2);
  font-size: 13px;
}
.gate-err {
  margin: 10px 0 12px;
  padding: 10px 12px;
  border-radius: var(--radius-s);
  background: var(--signal-soft);
  color: var(--signal);
  font-size: 13px;
}
.gate-back {
  display: block;
  margin: 14px auto 0;
  background: none;
  border: none;
  padding: 0;
  font-size: 13px;
  color: var(--text-3);
  cursor: pointer;
}
.gate-back:hover { color: var(--text-1); }

.gate .fi {
  width: 100%;
  background: var(--ink-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  color: var(--text-1);
  padding: 13px 15px;
  font-size: 16px; /* ≥16px：防 iOS Safari 聚焦自动放大 */
  font-family: var(--font-body);
  outline: none;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.gate .fi::placeholder { color: var(--text-3); }
.gate .fi:focus {
  border-color: var(--signal);
  box-shadow: 0 0 0 3px var(--signal-soft);
}
.gate .fi.invalid { border-color: var(--signal); }
.gate .pw-wrap { position: relative; display: block; margin-bottom: 16px; }
.gate .fi.has-eye { padding-right: 46px; }
.gate .eye {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: var(--radius-s);
  color: var(--text-3);
  font-size: 17px;
  cursor: pointer;
  transition: color 0.2s, background 0.2s;
}
.gate .eye:hover { color: var(--text-1); background: var(--ink-3); }
.gate .btn {
  width: 100%;
  border: none;
  border-radius: var(--radius-s);
  padding: 13px 0;
  font-size: 15px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.2s, background 0.2s;
}
.gate .btn:disabled { opacity: 0.4; cursor: not-allowed; }
.gate .btn-primary { background: var(--signal); color: #fff; }
.gate .btn-primary:not(:disabled):hover {
  background: #3b74f0;
  box-shadow: 0 10px 26px rgba(37, 99, 235, 0.3);
  transform: translateY(-1px);
}
.gate .spinner {
  display: inline-block;
  width: 13px;
  height: 13px;
  margin-right: 7px;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: #fff;
  border-radius: 50%;
  vertical-align: -2px;
  animation: spin 0.7s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* ---- 响应式（设计文档 §6）：<1200 抽屉底部上拉；<768 真机移动布局 ---- */
@media (max-width: 1199px) {
  .drawer {
    top: auto; left: 0; right: 0; bottom: 0;
    width: 100%;
    height: min(50dvh, 420px);
    border-left: none;
    border-top: 1px solid var(--line);
    border-radius: var(--radius-m) var(--radius-m) 0 0;
    transform: translateY(100%);
    transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1);
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
  .drawer.open { transform: translateY(0); }
  .drawer.settings-open { height: min(75dvh, 560px); }
  .drawer.open.chat-open {
    /* A wrapped dock can cover the send button, especially at 320px. */
    z-index: 32;
    bottom: max(0px, calc(var(--kbd, 0px) - var(--vvtop, 0px)));
    height: min(86dvh, 560px, var(--vvh, 100dvh));
  }
  /* 抽屉为贴底全宽形态，控制坞（z-index 30）浮在其底部之上；
     列表预留坞高度，末尾内容（诊断复制按钮/最后一位参与者）可滚到坞上方，不被遮挡 */
  .drawer-list { padding-bottom: 96px; }
  /* The transcript has its own save controls. A wrapped call dock must
     not intercept those controls on narrow screens. */
  .drawer.open.notes-open { z-index: 32; height: min(86dvh, 720px); }
  .drawer.notes-open .settings-panel { padding-bottom: 24px; }
  .drawer.notes-open .drawer-close,
  .drawer.chat-open .drawer-close { width: 44px; height: 44px; }
  .drawer-chat { padding-bottom: 12px; }
  .drawer-grip {
    display: flex;
    justify-content: center;
    align-items: center;
    flex: 0 0 auto;
    height: 30px;
    touch-action: none; /* 拖把手时不触发页面滚动/下拉刷新 */
    cursor: grab;
  }
  .drawer-grip::before {
    content: "";
    width: 40px; height: 4px;
    border-radius: 999px;
    background: var(--line);
  }
  .drawer-grip:active { cursor: grabbing; }
}

@media (max-width: 768px) {
  .topbar { padding-left: 12px; padding-right: 12px; }
  .room-name { max-width: 96px; font-size: 13px; }
  .invite-dialog { padding: 18px 18px 16px; }
  .ir-label { width: 50px; }
  .tb-left { gap: 8px; }
  .tb-right { gap: 2px; }
  .icon-btn { width: 40px; height: 40px; }

  /* 控制坞：贴底全宽，触控目标 ≥44px；转录与个人字幕分开，窄屏换行 */
  .dock-wrap { bottom: calc(10px + env(safe-area-inset-bottom, 0px)); left: 8px; right: 8px; padding: 0; }
  .dock { width: 100%; max-width: 100%; justify-content: center; gap: 6px; padding: 8px 10px; }
  /* Keep animated controls on separate layers. Android Chrome can otherwise
     repeat the microphone tile over the leave button in the fixed toolbar. */
  .dock button { will-change: transform; }
  .dock-btn { width: 44px; height: 44px; }
  .dock-btn.share-btn { width: auto; height: 44px; padding: 0 10px 0 8px; }
  .share-quality { display: none; }
  .dock { flex-wrap: wrap; justify-content: center; border-radius:26px }
  .dock-sep { margin: 0 2px; height: 24px; }
  .leave-btn { padding: 11px 14px; font-size: 13px; }

  .stage { padding: 12px 12px calc(84px + env(safe-area-inset-bottom, 0px)); }
  .guide { margin-top: 12px; padding: 0 8px; }
  .grid { gap: 10px; }
  .avatar { width: 60px; height: 60px; font-size: 24px; }
}

/* Reserve both rows when host controls wrap on narrow screens. */
@media (max-width: 520px) {
  .mp .meeting-captions { --dock-height: 116px; }
}

/* 极窄屏（≤380，如 320px 设备）：再收紧坞间距与离开/结束按钮，保证不溢出 */
@media (max-width: 380px) {
  .dock { gap: 4px; padding: 8px 8px; }
  .leave-btn { padding: 11px 10px; font-size: 12px; }
  .room-name { max-width: 56px; }
  .conn-status { font-size: 11px; padding: 4px; }
  .nq-pop {
    position: fixed;
    top: calc(52px + env(safe-area-inset-top, 0px));
    left: 8px;
    right: 8px;
    width: auto;
  }
  .icon-btn { width: 36px; height: 36px; }
}

/* 横屏手机（高度受限）：压缩顶栏/舞台留白/引导卡，磁贴优先可见 */
@media (max-height: 500px) and (orientation: landscape) {
  .topbar { height: calc(46px + env(safe-area-inset-top, 0px)); }
  .stage { padding-top: 10px; padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px)); }
  .dock-wrap { bottom: calc(8px + env(safe-area-inset-bottom, 0px)); }
  .dock { padding: 6px 10px; }
  .guide { margin-top: 8px; }
  .drawer { height: min(72dvh, 320px); }
}

/* ---- 全屏观看按钮（磁贴右下，避开右上共享角标与左下姓名条）---- */
.fs-btn {
  position: absolute;
  right: 10px; bottom: 10px;
  z-index: 4;
  width: 30px; height: 30px;
  display: grid; place-items: center;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: rgba(6, 8, 11, 0.62);
  backdrop-filter: blur(8px);
  color: rgba(255, 255, 255, 0.92);
  cursor: pointer;
  transition: background 0.2s, color 0.2s;
}
.fs-btn:hover { background: var(--signal); color: #fff; }

/* ---- 共享画质档位（克制入口：仅共享中出现在控制坞；移动端不开放共享故不渲染）---- */
.share-quality {
  display: flex; align-items: center; gap: 2px;
  background: var(--ink-4);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 3px;
}
.sq-btn {
  border: none; background: transparent;
  color: var(--text-2);
  font-size: 12px; font-weight: 600;
  padding: 6px 10px;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.2s, color 0.2s;
}
.sq-btn:hover { color: var(--text-1); }
.sq-btn.on { background: var(--signal); color: #fff; }

/* ---- 全屏覆盖层：视口级呈现，消除磁贴缩放损失（object-fit:contain 保内容比例）---- */
.fs-overlay {
  position: fixed; inset: 0;
  z-index: 80;
  display: flex; flex-direction: column;
  background: #000;
}
.fs-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex; align-items: center; justify-content: center;
}
.fs-stage {overflow:hidden; touch-action:none}
.fs-stage:has(.anno.active) {touch-action:pan-x}
.fs-stage .still {position:absolute; inset:0}
.fs-stage .still,.fs-stage video { width: 100%; height: 100%; object-fit: contain; background: #000; }
.fs-bar {
  flex: 0 0 auto;
  display: flex; align-items: center; justify-content: space-between;
  gap: 12px;
  padding: 10px 16px calc(10px + env(safe-area-inset-bottom, 0px));
  background: rgba(6, 8, 11, 0.92);
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.fs-title { color: rgba(255, 255, 255, 0.92); font-size: 13px; font-weight: 600; }
.fs-actions { display: flex; align-items: center; gap: 8px; }
.fs-act {
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: transparent;
  color: rgba(255, 255, 255, 0.92);
  border-radius: 999px;
  padding: 8px 16px;
  font-size: 13px; font-weight: 600;
  cursor: pointer;
  min-height: 36px;
  transition: background 0.2s, color 0.2s;
}
.fs-act:disabled { opacity:.5 }
.fs-act:hover { background: rgba(255, 255, 255, 0.12); }
.fs-act.on { background: var(--signal); color: #fff; border-color: var(--signal); }
.fs-act.strong { background: var(--signal); color: #fff; border-color: var(--signal); }
.fs-act.strong:hover { background: #3b74f0; }

/* 触控设备：全屏操作与画质按钮命中区 ≥44px */
@media (pointer: coarse) {
  .fs-btn { width: 44px; height: 44px; }
  .fs-act { min-height: 44px; padding: 10px 18px; }
  .sq-btn { padding: 10px 12px; }
}
.fs-btn.snap-btn { right:62px; width:auto; padding:0 11px; font-size:13px }
.tile.screen .snap-btn { top:10px; bottom:auto; right:auto; left:10px; height:auto; min-height:36px; padding-block:4px }
.tile.screen:has(.anno.active) .snap-btn { bottom:10px; top:auto; right:62px; left:auto }
.tile.screen:has(.anno.active) .share-badge { visibility:hidden }
.tile.screen .tag { max-width:calc(100% - 76px); pointer-events:none }
.tile.screen:has(.anno.active) .tag { max-width:calc(100% - 156px) }
.tile.screen .tag-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
@media(max-width:580px), (pointer:coarse) {
  .tile.screen .snap-btn,.fs-act,.fs-btn { min-width:44px; min-height:44px }
}
.fs-bar { max-height:45dvh; overflow:auto; overscroll-behavior:contain }
.fs-actions { flex-wrap:wrap; justify-content:flex-end }
@media(max-width:1024px) { .fs-title { display:none } .fs-actions { gap:5px; justify-content:center } .fs-actions .fs-act { padding-inline:9px } .fs-bar {justify-content:center; padding-inline:6px} }
@media(max-width:580px) { .fs-title { display:none } .fs-bar { justify-content:center } .fs-actions .fs-act { padding-inline:10px } }
@media(min-width:769px) { .dock { flex-wrap:wrap; justify-content:center; border-radius:32px; max-width:100% } }
@media (min-width:1200px) and (max-width:1460px) {
  .drawer-visible .dock { gap:5px; padding-inline:8px }
  .drawer-visible .dock-btn.caption-dock { width:44px; padding:0 }
  .drawer-visible .caption-dock span { display:none }
  .drawer-visible .leave-btn { padding-inline:12px }
}
.dock-btn.board-dock { position: relative; width: auto; gap: 6px; padding: 0 12px; font-weight: 650; font-size: 13px; border-radius: 999px; white-space: nowrap; }
.board-dock.unread::after { content: ''; position: absolute; top: 2px; right: 2px; width: 9px; height: 9px; background: var(--signal); border-radius: 50%; border: 2px solid white; }
.board-visible .stage { padding: 12px 16px; min-height: 0; }
.board-visible .dock-wrap { position: relative; flex-shrink: 0; inset: auto; padding: 0 8px calc(12px + env(safe-area-inset-bottom, 0px)); }
@media (min-width: 1200px) {
  .drawer-visible.board-visible .stage, .drawer-visible.board-visible .dock-wrap { margin-right: 360px; }
}
@media (max-width: 1024px) {
  .dock-btn.board-dock { width: 44px; padding: 0; }
  .board-dock span { display: none; }
  .board-visible .stage { padding-inline: 10px; }
}
</style>
