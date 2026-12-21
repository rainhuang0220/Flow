package com.txhy.meeting.service;

import com.txhy.meeting.mapper.AdmissionTicketMapper;
import com.txhy.meeting.mapper.MeetingRoomMapper;
import com.txhy.meeting.mapper.ParticipantMapper;
import com.txhy.meeting.mapper.UserMapper;
import com.txhy.meeting.model.dto.CreateRoomRequest;
import com.txhy.meeting.model.dto.EndView;
import com.txhy.meeting.model.dto.JoinView;
import com.txhy.meeting.model.dto.RoomView;
import com.txhy.meeting.model.entity.AdmissionTicket;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.model.entity.ParticipantEntity;
import com.txhy.meeting.model.entity.UserEntity;
import com.txhy.meeting.security.AdmissionTokens;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.security.Passwords;
import com.txhy.meeting.security.RateLimiter;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;

@Service
public class MeetingService {
    private static final int TICKET_TTL_SECONDS = 90;

    private final MeetingRoomMapper meetingRoomMapper;
    private final ParticipantMapper participantMapper;
    private final AdmissionTicketMapper ticketMapper;
    private final UserMapper userMapper;
    private final Passwords passwords;
    private final RateLimiter rateLimiter;
    private final RateLimiter passwordLimiter;
    private final AuditService auditService;
    private final MediaRevoker mediaRevoker;
    private final MediaGrants mediaGrants;
    private final FloorService floor;
    private final TransactionTemplate tx;
    private final TransactionTemplate readCommitted;
    private final String admissionSecret;
    private final RoomGovernance governance;
    /** Test seam. Null in production. Runs after the ownership read and before the room lock. */
    private volatile Runnable beforeLeaveLock;
    /** Test seam. Runs inside the business transaction after the revoke row is inserted. */
    private volatile Runnable afterRevokeEnqueue;
    /** Test seam. Commit the revoke row and do not call the SFU. */
    private volatile boolean skipMediaDispatch;

    public void setBeforeLeaveLock(Runnable beforeLeaveLock) {
        this.beforeLeaveLock = beforeLeaveLock;
    }

    public void setAfterRevokeEnqueue(Runnable afterRevokeEnqueue) {
        this.afterRevokeEnqueue = afterRevokeEnqueue;
    }

    public void setSkipMediaDispatch(boolean skipMediaDispatch) {
        this.skipMediaDispatch = skipMediaDispatch;
    }

    public MeetingService(MeetingRoomMapper meetingRoomMapper, ParticipantMapper participantMapper,
                          AdmissionTicketMapper ticketMapper, UserMapper userMapper, Passwords passwords,
                          @Qualifier("rateLimiter") RateLimiter rateLimiter, AuditService auditService,
                          MediaRevoker mediaRevoker, MediaGrants mediaGrants, FloorService floor,
                          PlatformTransactionManager transactionManager, RoomGovernance governance,
                          @Value("${flow.admission-secret}") String admissionSecret,
                          @Value("${flow.rate-limit.password-per-minute:5}") int passwordLimit) {
        this.meetingRoomMapper = meetingRoomMapper;
        this.participantMapper = participantMapper;
        this.ticketMapper = ticketMapper;
        this.userMapper = userMapper;
        this.passwords = passwords;
        this.rateLimiter = rateLimiter;
        this.passwordLimiter = new RateLimiter(passwordLimit, Duration.ofMinutes(1));
        this.auditService = auditService;
        this.mediaRevoker = mediaRevoker;
        this.mediaGrants = mediaGrants;
        this.floor = floor;
        this.governance = governance;
        this.tx = new TransactionTemplate(transactionManager);
        this.readCommitted = new TransactionTemplate(transactionManager);
        this.readCommitted.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        this.admissionSecret = admissionSecret;
    }

    public RoomView createRoom(CreateRoomRequest request, long hostId) {
        MeetingRoomEntity room = new MeetingRoomEntity();
        room.setRoomName(request.getRoomName().trim());
        room.setHostId(hostId);
        String rawPassword = request.getPassword();
        room.setPassword(rawPassword == null || rawPassword.isBlank() ? null : passwords.hash(rawPassword));
        String mode = request.getMode() == null ? "open" : request.getMode();
        int max = request.getMaxParticipants() != null
                ? request.getMaxParticipants()
                : RoomCapacity.defaultMax(mode);
        if ("open".equals(mode) && max > RoomCapacity.OPEN_VERIFIED) {
            throw new ApiException(400, RoomCapacity.OPEN_VERIFIED_MESSAGE);
        }
        room.setMaxParticipants(max);
        room.setMeetingMode(mode);
        room.setIsRecording(0);
        Long scheduledAt = request.getScheduledAt();
        if (scheduledAt != null && scheduledAt <= System.currentTimeMillis()) {
            throw new ApiException(400, "预定时间必须晚于当前时间");
        }
        room.setScheduledAt(scheduledAt);
        room.setWaitingRoom(request.isWaitingRoom());
        room.setStatus(scheduledAt == null ? 1 : 2);
        for (int attempt = 0; attempt < 8; attempt++) {
            room.setRoomId(String.format("%09d", ThreadLocalRandom.current().nextInt(1_000_000_000)));
            try {
                meetingRoomMapper.insert(room);
                auditService.record(hostId, "ROOM_CREATE", room.getRoomId(), room.getMeetingMode());
                return RoomView.from(meetingRoomMapper.findByRoomId(room.getRoomId()));
            } catch (DuplicateKeyException ignored) {
                // room_id collision; try another
            }
        }
        throw new ApiException(500, "暂时无法分配会议号");
    }

    public RoomView getRoom(String roomCode) {
        MeetingRoomEntity room = meetingRoomMapper.findByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        return RoomView.from(room);
    }

    public JoinView join(String roomCode, String password, long userId, String ip) {
        return join(roomCode, password, userId, ip, null);
    }

    public JoinView join(String roomCode, String password, long userId, String ip, String device) {
        if (roomCode == null || roomCode.isBlank()) {
            throw new ApiException(400, "参数不合法");
        }
        // Authenticated user, not the source address. People behind one proxy
        // must not share a bucket. ip is unused on purpose.
        if (!rateLimiter.allow("join:" + userId + ":" + roomCode)) {
            throw new ApiException(429, "尝试过多，请稍后再试");
        }
        // Both issuance paths lock the room first, serializing seat and ticket
        // changes within it. At REPEATABLE READ, revokeOpen can gap-lock the
        // same empty index range across rooms before both try to insert.
        JoinView joined = readCommitted.execute(status -> joinLocked(roomCode, password, userId, device));
        if (joined == null) throw new ApiException(428, "正在等候主持人批准");
        if (!skipMediaDispatch && joined.getRoom().getHostId() == userId) mediaGrants.dispatchRoom(roomCode);
        return joined;
    }

    public JoinView reissue(String roomCode, long userId) {
        return reissue(roomCode, userId, null);
    }

    public JoinView reissue(String roomCode, long userId, String device) {
        return readCommitted.execute(status -> {
            MeetingRoomEntity room = lockActive(roomCode);
            ParticipantEntity participant = participantMapper.findActiveByRoomAndUser(room.getId(), userId);
            if (participant == null) {
                throw new ApiException(403, "请重新加入会议");
            }
            discardExpiredTransfer(participant);
            DeviceSessions.checkTicket(participant, device);
            UserEntity user = userMapper.findById(userId);
            if ("GUEST".equals(user.getRole())) governance.validateGuest(room,userId);
            return issue(room, participant, user.getDisplayName(), userId);
        });
    }

    public void cancelScheduled(String roomCode, long userId) {
        tx.executeWithoutResult(status -> {
            MeetingRoomEntity room = meetingRoomMapper.lockByRoomId(roomCode);
            if (room == null) throw new ApiException(404, "会议室不存在");
            if (!room.getHostId().equals(userId)) throw new ApiException(403, "只有主持人可以取消预定");
            if (meetingRoomMapper.cancelScheduled(room.getId()) != 1) {
                throw new ApiException(409, "会议已开始或已取消");
            }
            auditService.record(userId, "ROOM_CANCEL", roomCode, "scheduled");
        });
    }

    public EndView end(String roomCode, long userId) {
        String code = tx.execute(status -> {
            MeetingRoomEntity room = meetingRoomMapper.lockByRoomId(roomCode);
            if (room == null) {
                throw new ApiException(404, "会议室不存在");
            }
            if (!room.getHostId().equals(userId)) {
                throw new ApiException(403, "只有主持人可以结束会议");
            }
            if (Integer.valueOf(2).equals(room.getStatus())) {
                throw new ApiException(409, "会议尚未开始，请使用取消预定");
            }
            finishRoom(room, userId, "ROOM_END", "host");
            enqueueRoom(room.getRoomId());
            return room.getRoomId();
        });
        return new EndView(dispatch(code));
    }

    /**
     * Ends the room only when the admission sequence is still the one observed
     * before the SFU snapshot, and nobody has touched the room since the idle cutoff.
     */
    public boolean endIfIdle(long roomDbId, String roomCode, long observedSeq, LocalDateTime cutoff) {
        Boolean ended = readCommitted.execute(status -> {
            MeetingRoomEntity room = meetingRoomMapper.lockById(roomDbId);
            if (room == null || room.getStatus() == null || room.getStatus() != 1) {
                return false;
            }
            if (room.getAdmitSeq() == null || room.getAdmitSeq() != observedSeq) {
                return false;
            }
            LocalDateTime activity = participantMapper.lastActivityFresh(room.getId());
            if (activity != null && !activity.isBefore(cutoff)) {
                return false;
            }
            // Allow a full idle window even if the early attendee waited for
            // longer than that. Keep the SFU drift probe independent of exits.
            if (room.getScheduledAt() != null) {
                LocalDateTime lastLeave = participantMapper.lastLeaveFresh(roomDbId);
                if (lastLeave != null && !lastLeave.isBefore(cutoff)) return false;
            }
            finishRoom(room, null, "RECONCILE_END", "idle_and_sfu_empty");
            enqueueRoom(roomCode);
            return true;
        });
        if (Boolean.TRUE.equals(ended)) {
            dispatch(roomCode);
            return true;
        }
        return false;
    }

    public void leave(long participantId, long userId) {
        leaveFromDevice(participantId, userId, null);
    }

    public void leaveFromDevice(long participantId, long userId, String device) {
        leaveFromDevice(participantId, userId, device, null);
    }

    // Browsers send pagehide on refresh as well as close. Hold at most one
    // hint per active seat. Explicit leave is immediate. A lost hint falls
    // back to ordinary SFU presence and room reconciliation.
    private record Unload(long userId, String device, long generation, long due) {}
    private final ConcurrentHashMap<Long, Unload> unloads = new ConcurrentHashMap<>();

    public void deferUnload(long pid, long uid, String device, Long generation) {
        ParticipantEntity p = participantMapper.findById(pid);
        if (p == null || !Long.valueOf(uid).equals(p.getUserId())) throw new ApiException(403, "不能替他人离开");
        if (p.getLeaveTime() != null || generation == null || !generation.equals(p.getConnGen())
                || DeviceSessions.pending(p) || !DeviceSessions.owns(p, device)) return;
        var hint = new Unload(uid, DeviceSessions.protectedSeat(p) ? device : null,
                generation, System.nanoTime() + Duration.ofSeconds(12).toNanos());
        unloads.compute(pid, (key, old) -> old == null || old.generation < generation ? hint : old);
    }

    @Scheduled(fixedDelay = 1000)
    public void flushUnloads() {
        unloads.forEach((pid, hint) -> {
            if (System.nanoTime() - hint.due >= 0 && unloads.remove(pid, hint)) {
                leaveFromDevice(pid, hint.userId, hint.device, hint.generation);
            }
        });
    }

    private void leaveFromDevice(long participantId, long userId, String device, Long unloadGeneration) {
        // READ COMMITTED, and every decision read happens after the room lock.
        // A plain read before the lock would pin a REPEATABLE READ snapshot that
        // cannot see a join or leave committed while this transaction waited.
        LeaveEffect effect = readCommitted.execute(status -> {
            ParticipantEntity existing = participantMapper.findById(participantId);
            if (existing == null || existing.getUserId() == null || !existing.getUserId().equals(userId)) {
                throw new ApiException(403, "不能替他人离开");
            }
            Runnable gate = beforeLeaveLock;
            if (gate != null) {
                gate.run();
            }
            MeetingRoomEntity room = meetingRoomMapper.lockById(existing.getRoomId());
            if (room == null || room.getStatus() == null || room.getStatus() != 1) {
                return null;
            }
            ParticipantEntity current = participantMapper.findByIdFresh(participantId);
            if (current == null || current.getLeaveTime() != null || current.getUserId() == null
                    || !current.getUserId().equals(userId)) {
                return null;
            }
            // A delayed unload from the previous primary must not tear down its successor.
            if (DeviceSessions.pending(current) || !DeviceSessions.owns(current, device)) return null;
            if (unloadGeneration != null && (!unloadGeneration.equals(current.getConnGen())
                    || !"DISCONNECTED".equals(current.getState()) || ticketMapper.hasOpen(participantId))) return null;
            if (participantMapper.bumpConnGen(participantId) != 1) {
                return null;
            }
            long gen = participantMapper.connGen(participantId);
            int updated = participantMapper.leaveIfActive(participantId, userId);
            if (updated == 0) {
                return null;
            }
            governance.departed(room,participantId,userId);
            boolean empty = participantMapper.countActiveFresh(room.getId()) == 0;
            // A scheduled meeting may start with only early attendees. Keep its link
            // alive until the host joins or the normal idle reconciler confirms expiry.
            boolean waitingForHost = empty && room.getScheduledAt() != null
                    && participantMapper.countByRoomAndUser(room.getId(), room.getHostId()) == 0;
            if (empty && !waitingForHost) {
                finishRoom(room, userId, "ROOM_END", "last_leave");
                enqueueRoom(room.getRoomId());
                return new LeaveEffect(room.getRoomId(), participantId, gen, true);
            }
            floor.releaseParticipant(room, participantId);
            if (room.getHostId().equals(userId)) {
                if (!governance.succeed(room,false)) {
                    finishRoom(room,userId,"ROOM_END","only_guests");
                    enqueueRoom(room.getRoomId());
                    return new LeaveEffect(room.getRoomId(), participantId, gen, true);
                }
            }
            auditService.record(userId, "ROOM_LEAVE", room.getRoomId(), "gen=" + gen);
            enqueueParticipant(room.getRoomId(), participantId, gen);
            return new LeaveEffect(room.getRoomId(), participantId, gen, false);
        });
        if (effect == null) {
            return;
        }
        dispatch(effect.roomCode);
    }

    private void enqueueRoom(String roomCode) {
        mediaRevoker.enqueueRoom(roomCode);
        Runnable hook = afterRevokeEnqueue;
        if (hook != null) {
            hook.run();
        }
    }

    private void enqueueParticipant(String roomCode, long participantId, long generation) {
        mediaRevoker.enqueueParticipant(roomCode, participantId, generation);
        Runnable hook = afterRevokeEnqueue;
        if (hook != null) {
            hook.run();
        }
    }

    private boolean dispatch(String roomCode) {
        if (skipMediaDispatch) {
            return false;
        }
        mediaGrants.dispatchRoom(roomCode);
        return mediaRevoker.dispatchRoom(roomCode);
    }

    public void markDisconnected(String roomCode, long participantId, long generation) {
        if (generation <= 0) {
            return;
        }
        tx.executeWithoutResult(status -> {
            MeetingRoomEntity room = meetingRoomMapper.findByRoomId(roomCode);
            ParticipantEntity participant = participantMapper.findById(participantId);
            if (room == null || participant == null || !room.getId().equals(participant.getRoomId())) {
                return;
            }
            participantMapper.markDisconnected(participantId, generation);
        });
    }

    public void confirmConnected(String roomCode, long participantId, long generation) {
        if (generation <= 0) {
            return;
        }
        tx.executeWithoutResult(status -> {
            MeetingRoomEntity room = meetingRoomMapper.lockByRoomId(roomCode);
            if (room == null || room.getStatus() == null || room.getStatus() != 1) {
                return;
            }
            ParticipantEntity participant = participantMapper.findById(participantId);
            if (participant == null || !room.getId().equals(participant.getRoomId()) || participant.getLeaveTime() != null) {
                return;
            }
            participantMapper.markConnected(participantId, generation);
        });
    }

    public boolean canHostNotes(String room, long pid, long gen) {
        return room != null && pid > 0 && gen > 0 && participantMapper.isNotesHost(room, pid, gen);
    }

    public Admission verifyTicket(String ticket) {
        AdmissionTokens.Claims claims = AdmissionTokens.parse(admissionSecret, ticket);
        return tx.execute(status -> {
            MeetingRoomEntity room = meetingRoomMapper.lockByRoomId(claims.room);
            if (room == null || room.getStatus() == null || room.getStatus() != 1) {
                auditService.record(claims.uid, "ADMISSION_DENY", claims.room, "room_inactive");
                throw new ApiException(403, "会议已结束或不存在");
            }
            AdmissionTicket row = ticketMapper.lock(claims.jti);
            if (row == null || row.getRevokedAt() != null || row.getConsumedAt() != null
                    || !room.getId().equals(row.getRoomDbId())
                    || !Long.valueOf(claims.uid).equals(row.getUserId())
                    || !Long.valueOf(claims.pid).equals(row.getParticipantId())
                    || row.getExpiresAt() == null || !row.getExpiresAt().isAfter(LocalDateTime.now())) {
                auditService.record(claims.uid, "ADMISSION_DENY", claims.room, "ticket_rejected");
                throw new ApiException(403, "入会凭证无效");
            }
            ParticipantEntity participant = participantMapper.findById(claims.pid);
            if (participant == null || participant.getLeaveTime() != null) {
                throw new ApiException(403, "已离开会议");
            }
            UserEntity user = userMapper.findById(claims.uid);
            if (user == null) throw new ApiException(403, "成员无效");
            if ("GUEST".equals(user.getRole())) governance.validateGuest(room,claims.uid);
            if (participant.getPendingDevice() != null && !DeviceSessions.pending(participant)) {
                throw new ApiException(403, "交接已超时，请重新申请入会凭据");
            }
            if (ticketMapper.consume(claims.jti) != 1) {
                throw new ApiException(403, "入会凭证无效");
            }
            meetingRoomMapper.bumpAdmitSeq(room.getId());
            if (participantMapper.bumpConnGen(participant.getId()) != 1) {
                throw new ApiException(403, "已离开会议");
            }
            long gen = participantMapper.connGen(participant.getId());
            String mode = room.getMeetingMode() == null ? "open" : room.getMeetingMode();
            var host = participantMapper.findActiveByRoomAndUserFresh(room.getId(),room.getHostId());
            return new Admission(gen, participant.getId(), room.getRoomId(), mode,
                    room.getFloorPid(), room.getFloorGen() == null ? 0 : room.getFloorGen(),
                    room.getScreenPid(), room.getScreenGen() == null ? 0 : room.getScreenGen(),
                    room.isInteractionPaused(),host == null ? null : host.getId());
        });
    }

    public record Admission(long gen, long pid, String room, String mode,
                            Long floorPid, long floorGen, Long screenPid, long screenGen,
                            boolean interactionPaused, Long hostPid) {
    }

    private record LeaveEffect(String roomCode, long participantId, long generation, boolean roomEnded) {
    }

    public void assertCanRead(long roomDbId, long userId) {
        MeetingRoomEntity room = meetingRoomMapper.findById(roomDbId);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        if (room.getHostId().equals(userId)) {
            return;
        }
        if (participantMapper.countByRoomAndUser(roomDbId, userId) > 0) {
            return;
        }
        throw new ApiException(403, "没有权限");
    }

    private JoinView joinLocked(String roomCode, String password, long userId, String device) {
        MeetingRoomEntity room = meetingRoomMapper.lockByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        // The first successful join starts the meeting under the same lock as
        // cancellation. A failed password or capacity check rolls this back.
        if (Integer.valueOf(2).equals(room.getStatus())) {
            if (room.getScheduledAt() == null || room.getScheduledAt() > System.currentTimeMillis()) {
                throw new ApiException(409, "还未到预定时间");
            }
        } else if (room.getStatus() == null || room.getStatus() != 1) {
            throw new ApiException(403, "会议已结束");
        }
        boolean host = room.getHostId().equals(userId);
        if (!host && room.getPassword() != null && !room.getPassword().isBlank()) {
            String pwKey = "pw:" + userId + ":" + room.getRoomId();
            if (passwordLimiter.isBlocked(pwKey)) {
                auditService.record(userId, "ADMISSION_DENY", room.getRoomId(), "password_locked");
                throw new ApiException(429, "尝试过多，请稍后再试");
            }
            if (password == null || password.isBlank() || !passwords.matches(password, room.getPassword())) {
                boolean allowed = passwordLimiter.allow(pwKey);
                auditService.record(userId, "ADMISSION_DENY", room.getRoomId(), allowed ? "bad_room_password" : "password_locked");
                if (!allowed) {
                    throw new ApiException(429, "尝试过多，请稍后再试");
                }
                if (password == null || password.isBlank()) {
                    throw new ApiException(403, "这是私密会议，请输入密码");
                }
                throw new ApiException(403, "会议密码错误");
            }
            if (!passwords.bcrypt(room.getPassword())) {
                meetingRoomMapper.updatePassword(room.getId(), passwords.hash(password));
            }
        }
        UserEntity user = userMapper.findById(userId);
        if (user == null) {
            throw new ApiException(401, "请先登录");
        }
        ParticipantEntity participant = participantMapper.findActiveByRoomAndUser(room.getId(), userId);
        if (participant != null) {
            discardExpiredTransfer(participant);
            // Only an explicit join (after room password validation) can recover a
            // crashed browser. Automatic ticket refresh always requires the owner.
            if (device != null && !"GUEST".equals(user.getRole()) && !DeviceSessions.owns(participant, device)
                    && room.getStatus() == 1 && !DeviceSessions.pending(participant)) {
                String key = DeviceSessions.key(device);
                if (participantMapper.recoverDevice(participant.getId(), key) == 1) {
                    participant.setJoinToken(key);
                    auditService.record(userId, "DEVICE_RECOVER", roomCode, "disconnected");
                }
            }
            DeviceSessions.check(participant, device);
        }
        if (!governance.enter(room,user,participant)) return null;
        if (room.getStatus()==2) {
            if (meetingRoomMapper.startScheduled(room.getId()) != 1)
                throw new ApiException(409, "会议状态已变更，请重试");
            room.setStatus(1);
        }
        boolean created = false;
        if (participant == null) {
            int active = participantMapper.countActiveByRoomId(room.getId());
            String mode = room.getMeetingMode() == null ? "open" : room.getMeetingMode();
            int roomMax = room.getMaxParticipants() == null ? RoomCapacity.CONFIG_MAX : room.getMaxParticipants();
            if ("open".equals(mode) && active >= RoomCapacity.OPEN_VERIFIED) {
                throw new ApiException(400, RoomCapacity.OPEN_VERIFIED_MESSAGE);
            }
            if (active >= roomMax) {
                throw new ApiException(400, "会议室人数已满");
            }
            participant = new ParticipantEntity();
            participant.setRoomId(room.getId());
            participant.setUserId(userId);
            participant.setGuestName(user.getDisplayName());
            participant.setJoinToken(device == null ? newJti() : DeviceSessions.key(device));
            participantMapper.insert(participant);
            created = true;
        }
        // A scheduled room may already have an SFU snapshot with no host.
        // Equal-generation changes are rejected, so advance both counters.
        if (created && host && (room.isInteractionPaused() || room.getAdmitSeq() > 0)) {
            governance.refreshPolicy(room.getId());
            room = meetingRoomMapper.findByIdFresh(room.getId());
        }
        JoinView view = issue(room, participant, user.getDisplayName(), userId);
        auditService.record(userId, "ROOM_JOIN", room.getRoomId(), created ? "new" : "rejoin");
        return view;
    }

    private void discardExpiredTransfer(ParticipantEntity participant) {
        if (participant.getPendingDevice() != null && !DeviceSessions.pending(participant)) {
            participantMapper.finishTransfer(participant.getId(), participant.getJoinToken());
            participant.setPendingDevice(null);
            ticketMapper.revokeOpen(participant.getId());
        }
    }

    private JoinView issue(MeetingRoomEntity room, ParticipantEntity participant, String displayName, long userId) {
        meetingRoomMapper.bumpAdmitSeq(room.getId());
        ticketMapper.revokeOpen(participant.getId());
        String jti = newJti();
        LocalDateTime expires = LocalDateTime.now().plusSeconds(TICKET_TTL_SECONDS);
        AdmissionTicket ticket = new AdmissionTicket();
        ticket.setJti(jti);
        ticket.setRoomDbId(room.getId());
        ticket.setUserId(userId);
        ticket.setParticipantId(participant.getId());
        ticket.setExpiresAt(expires);
        ticketMapper.insert(ticket);
        AdmissionTokens.Claims claims = new AdmissionTokens.Claims();
        claims.exp = expires.atZone(ZoneId.systemDefault()).toEpochSecond();
        claims.jti = jti;
        claims.name = displayName == null || displayName.isBlank() ? "参会者" : displayName;
        claims.pid = participant.getId();
        claims.room = room.getRoomId();
        claims.uid = userId;
        String signed = AdmissionTokens.sign(admissionSecret, claims);
        JoinView view = new JoinView();
        // Redemption under the same room lock increments conn_gen exactly once.
        view.setUnloadGeneration(participantMapper.connGen(participant.getId()) + 1);
        if (DeviceSessions.protectedSeat(participant)) view.setDeviceVersion(1);
        view.setJoinToken(signed);
        view.setTicket(signed);
        view.setParticipantId(participant.getId());
        view.setDisplayName(claims.name);
        MeetingRoomEntity fresh = meetingRoomMapper.findById(room.getId());
        view.setRoom(RoomView.from(fresh));
        return view;
    }

    private void finishRoom(MeetingRoomEntity room, Long actorId, String action, String detail) {
        floor.clearRoom(room);
        meetingRoomMapper.endIfActive(room.getId());
        participantMapper.leaveAllByRoomId(room.getId());
        ticketMapper.revokeRoom(room.getId());
        auditService.record(actorId, action, room.getRoomId(), detail);
    }

    private MeetingRoomEntity lockActive(String roomCode) {
        MeetingRoomEntity room = meetingRoomMapper.lockByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        if (room.getStatus() == null || room.getStatus() != 1) {
            throw new ApiException(403, "会议已结束");
        }
        return room;
    }

    private static String newJti() {
        return UUID.randomUUID().toString().replace("-", "");
    }
}
