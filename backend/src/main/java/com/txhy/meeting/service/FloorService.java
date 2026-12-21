package com.txhy.meeting.service;

import com.txhy.meeting.mapper.MeetingRoomMapper;
import com.txhy.meeting.mapper.ParticipantMapper;
import com.txhy.meeting.model.dto.FloorView;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.model.entity.ParticipantEntity;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.security.RateLimiter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * Spring is the only authority for who may publish. The room row is locked,
 * one holder column is written, and the generation moves in that same
 * transaction. The SFU is told after commit.
 */
@Service
public class FloorService {
    private final MeetingRoomMapper rooms;
    private final ParticipantMapper participants;
    private final MediaGrants grants;
    private final AuditService audit;
    private final TransactionTemplate tx;
    private final RateLimiter limiter;

    public FloorService(MeetingRoomMapper rooms, ParticipantMapper participants, MediaGrants grants,
                        AuditService audit, PlatformTransactionManager transactionManager,
                        @Value("${flow.rate-limit.floor-per-minute:120}") int floorPerMinute) {
        this.rooms = rooms;
        this.participants = participants;
        this.grants = grants;
        this.audit = audit;
        this.tx = new TransactionTemplate(transactionManager);
        this.limiter = new RateLimiter(floorPerMinute, Duration.ofMinutes(1));
    }

    public FloorView read(String roomCode, long userId) {
        MeetingRoomEntity room = requireLive(roomCode);
        ParticipantEntity self = participants.findActiveByRoomAndUserFresh(room.getId(), userId);
        if (!room.getHostId().equals(userId) && self == null) {
            throw new ApiException(403, "没有权限");
        }
        FloorView view = snapshot(room.getId(), userId);
        view.setMediaApplied(grants.synced(room.getRoomId()));
        return view;
    }

    /** Room-owned presentation setting, not a media grant. Reuse the existing
     * server-origin snapshot invalidation, without moving either media generation. */
    public FloorView setPublicPopupStyle(String roomCode, long userId, String style) {
        if (!List.of("rail", "glass").contains(style) || roomCode == null || roomCode.isBlank()) {
            throw new ApiException(400, "参数不合法");
        }
        if (!limiter.allow("floor:" + userId + ":" + roomCode)) {
            throw new ApiException(429, "尝试过多，请稍后再试");
        }
        FloorView view = tx.execute(status -> {
            MeetingRoomEntity room = lockLive(roomCode);
            if (!room.getHostId().equals(userId)) {
                throw new ApiException(403, "只有主持人可以设置消息样式");
            }
            if (!style.equals(room.getPublicPopupStyle())) {
                rooms.setPublicPopupStyle(room.getId(), style);
                // The existing SFU invalidation also broadcasts unchanged grants.
                grants.enqueue(rooms.findByIdFresh(room.getId()));
                audit.record(userId, "PUBLIC_POPUP_STYLE", room.getRoomId(), style);
            }
            return snapshot(room.getId(), userId);
        });
        grants.dispatchRoom(roomCode);
        view.setMediaApplied(grants.synced(roomCode));
        return view;
    }

    /**
     * The host changes the mode of this room. The meeting number stays.
     * Switching to open does not open anyone's microphone. Switching to
     * hosted keeps at most the chosen speaker and the chosen screen, and
     * the SFU drops every other publish path when the newer snapshot arrives.
     */
    public FloorView switchMode(String roomCode, long userId, String mode, Long floorPid, Long screenPid) {
        if (!"open".equals(mode) && !"hosted".equals(mode)) {
            throw new ApiException(400, "参数不合法");
        }
        if (roomCode == null || roomCode.isBlank()) {
            throw new ApiException(400, "参数不合法");
        }
        if (!limiter.allow("floor:" + userId + ":" + roomCode)) {
            throw new ApiException(429, "尝试过多，请稍后再试");
        }
        String[] code = new String[1];
        FloorView view = tx.execute(status -> {
            MeetingRoomEntity room = lockLive(roomCode);
            requireHost(room, userId);
            if (mode.equals(room.getMeetingMode())) {
                code[0] = room.getRoomId();
                return snapshot(room.getId(), userId);
            }
            Long nextFloor = room.getFloorPid();
            Long nextScreen = room.getScreenPid();
            if ("open".equals(mode)) {
                if (participants.countActiveFresh(room.getId()) > RoomCapacity.OPEN_VERIFIED) {
                    throw new ApiException(409, RoomCapacity.OPEN_VERIFIED_MESSAGE + "，当前房间不能切回");
                }
            } else {
                nextFloor = chooseHolder(room, floorPid, true);
                nextScreen = chooseHolder(room, screenPid, false);
            }
            rooms.switchMode(room.getId(), mode, nextFloor, nextScreen);
            MeetingRoomEntity fresh = rooms.findByIdFresh(room.getId());
            grants.enqueue(fresh);
            audit.record(userId, "MODE_SWITCH", room.getRoomId(), mode);
            code[0] = room.getRoomId();
            return snapshot(room.getId(), userId);
        });
        grants.dispatchRoom(code[0]);
        view.setMediaApplied(grants.synced(code[0]));
        return view;
    }

    public FloorView raiseHand(String roomCode, long userId) {
        return mutate(roomCode, userId, room -> {
            ParticipantEntity self = requireSelf(room, userId);
            if (holds(room.getFloorPid(), self.getId()) || self.getHandRaisedAt() != null) {
                return;
            }
            participants.raiseHand(self.getId());
            audit.record(userId, "FLOOR_HAND", room.getRoomId(), null);
            note();
        });
    }

    public FloorView cancelHand(String roomCode, long userId) {
        return mutate(roomCode, userId, room -> {
            ParticipantEntity self = requireSelf(room, userId);
            if (self.getHandRaisedAt() == null) {
                return;
            }
            participants.clearHand(self.getId());
            audit.record(userId, "FLOOR_HAND_CANCEL", room.getRoomId(), null);
            note();
        });
    }

    public FloorView grantFloor(String roomCode, long userId, long targetId) {
        return grant(roomCode, userId, targetId, true);
    }

    public FloorView denyFloor(String roomCode, long userId, long targetId) {
        return deny(roomCode, userId, targetId, true);
    }

    public FloorView revokeFloor(String roomCode, long userId) {
        return revoke(roomCode, userId, true);
    }

    public FloorView yieldFloor(String roomCode, long userId, Long targetId) {
        return pass(roomCode, userId, targetId, true);
    }

    public FloorView requestScreen(String roomCode, long userId) {
        return mutate(roomCode, userId, room -> {
            ParticipantEntity self = requireSelf(room, userId);
            if (holds(room.getScreenPid(), self.getId()) || self.getScreenRequestedAt() != null) {
                return;
            }
            participants.requestScreen(self.getId());
            audit.record(userId, "SCREEN_REQUEST", room.getRoomId(), null);
            note();
        });
    }

    public FloorView cancelScreenRequest(String roomCode, long userId) {
        return mutate(roomCode, userId, room -> {
            ParticipantEntity self = requireSelf(room, userId);
            if (self.getScreenRequestedAt() == null) {
                return;
            }
            participants.clearScreenRequest(self.getId());
            audit.record(userId, "SCREEN_REQUEST_CANCEL", room.getRoomId(), null);
            note();
        });
    }

    public FloorView grantScreen(String roomCode, long userId, long targetId) {
        return grant(roomCode, userId, targetId, false);
    }

    public FloorView denyScreen(String roomCode, long userId, long targetId) {
        return deny(roomCode, userId, targetId, false);
    }

    public FloorView revokeScreen(String roomCode, long userId) {
        return revoke(roomCode, userId, false);
    }

    public FloorView yieldScreen(String roomCode, long userId, Long targetId) {
        return pass(roomCode, userId, targetId, false);
    }

    /**
     * The caller already holds the room row lock. Leaving drops a grant.
     * Disconnect does not: the same participant may publish again after reconnect.
     */
    public void releaseParticipant(MeetingRoomEntity room, long participantId) {
        if (!hosted(room)) {
            return;
        }
        long floorGen = gen(room.getFloorGen());
        long screenGen = gen(room.getScreenGen());
        rooms.releaseHolder(room.getId(), participantId);
        participants.clearHand(participantId);
        participants.clearScreenRequest(participantId);
        MeetingRoomEntity fresh = rooms.findByIdFresh(room.getId());
        if (gen(fresh.getFloorGen()) != floorGen || gen(fresh.getScreenGen()) != screenGen) {
            grants.enqueue(fresh);
            audit.record(null, "MEDIA_RELEASE", room.getRoomId(), "pid=" + participantId);
        }
    }

    /** The caller already holds the room row lock. Ending the room clears both grants. */
    public void clearRoom(MeetingRoomEntity room) {
        if (!hosted(room)) {
            return;
        }
        long floorGen = gen(room.getFloorGen());
        long screenGen = gen(room.getScreenGen());
        rooms.clearHolders(room.getId());
        participants.clearRequests(room.getId());
        MeetingRoomEntity fresh = rooms.findByIdFresh(room.getId());
        if (gen(fresh.getFloorGen()) != floorGen || gen(fresh.getScreenGen()) != screenGen) {
            grants.enqueue(fresh);
            audit.record(null, "MEDIA_RELEASE", room.getRoomId(), "room");
        }
    }

    private FloorView grant(String roomCode, long userId, long targetId, boolean floor) {
        if (targetId <= 0) {
            throw new ApiException(400, "参数不合法");
        }
        return mutate(roomCode, userId, room -> {
            requireHost(room, userId);
            ParticipantEntity target = requireActive(room, targetId);
            Long current = floor ? room.getFloorPid() : room.getScreenPid();
            if (holds(current, targetId)) {
                return;
            }
            if (floor) {
                rooms.assignFloor(room.getId(), targetId);
                participants.clearHand(targetId);
                audit.record(userId, "FLOOR_GRANT", room.getRoomId(), "pid=" + targetId);
            } else {
                rooms.assignScreen(room.getId(), targetId);
                participants.clearScreenRequest(targetId);
                audit.record(userId, "SCREEN_GRANT", room.getRoomId(), "pid=" + targetId);
            }
        });
    }

    private FloorView deny(String roomCode, long userId, long targetId, boolean floor) {
        if (targetId <= 0) {
            throw new ApiException(400, "参数不合法");
        }
        return mutate(roomCode, userId, room -> {
            requireHost(room, userId);
            ParticipantEntity target = requireActive(room, targetId);
            if (floor) {
                if (target.getHandRaisedAt() == null) {
                    return;
                }
                participants.clearHand(targetId);
                audit.record(userId, "FLOOR_DENY", room.getRoomId(), "pid=" + targetId);
            } else {
                if (target.getScreenRequestedAt() == null) {
                    return;
                }
                participants.clearScreenRequest(targetId);
                audit.record(userId, "SCREEN_DENY", room.getRoomId(), "pid=" + targetId);
            }
            note();
        });
    }

    private FloorView revoke(String roomCode, long userId, boolean floor) {
        return mutate(roomCode, userId, room -> {
            requireHost(room, userId);
            if (floor) {
                if (room.getFloorPid() == null) {
                    return;
                }
                rooms.assignFloor(room.getId(), null);
                audit.record(userId, "FLOOR_REVOKE", room.getRoomId(), null);
            } else if (room.getScreenPid() == null) {
                return;
            } else {
                rooms.assignScreen(room.getId(), null);
                audit.record(userId, "SCREEN_REVOKE", room.getRoomId(), null);
            }
        });
    }

    private FloorView pass(String roomCode, long userId, Long targetId, boolean floor) {
        return mutate(roomCode, userId, room -> {
            ParticipantEntity self = requireSelf(room, userId);
            Long current = floor ? room.getFloorPid() : room.getScreenPid();
            if (!holds(current, self.getId())) {
                throw new ApiException(403, floor ? "你没有发言权" : "你没有共享权");
            }
            if (targetId == null) {
                if (floor) {
                    rooms.assignFloor(room.getId(), null);
                    audit.record(userId, "FLOOR_YIELD", room.getRoomId(), "release");
                } else {
                    rooms.assignScreen(room.getId(), null);
                    audit.record(userId, "SCREEN_YIELD", room.getRoomId(), "release");
                }
                return;
            }
            if (targetId <= 0 || targetId.equals(self.getId())) {
                throw new ApiException(400, "参数不合法");
            }
            requireActive(room, targetId);
            if (floor) {
                rooms.assignFloor(room.getId(), targetId);
                participants.clearHand(targetId);
                audit.record(userId, "FLOOR_YIELD", room.getRoomId(), "to=" + targetId);
            } else {
                rooms.assignScreen(room.getId(), targetId);
                participants.clearScreenRequest(targetId);
                audit.record(userId, "SCREEN_YIELD", room.getRoomId(), "to=" + targetId);
            }
        });
    }

    private interface Change {
        void apply(MeetingRoomEntity room);
    }

    /** Set when clients must hear about a change that did not move a generation. */
    private final ThreadLocal<Boolean> notify = ThreadLocal.withInitial(() -> false);

    private void note() {
        notify.set(true);
    }

    private FloorView mutate(String roomCode, long userId, Change change) {
        if (roomCode == null || roomCode.isBlank()) {
            throw new ApiException(400, "参数不合法");
        }
        if (!limiter.allow("floor:" + userId + ":" + roomCode)) {
            throw new ApiException(429, "尝试过多，请稍后再试");
        }
        notify.set(false);
        try {
            String[] code = new String[1];
            FloorView view = tx.execute(status -> {
                MeetingRoomEntity room = lockHosted(roomCode);
                long floorGen = gen(room.getFloorGen());
                long screenGen = gen(room.getScreenGen());
                change.apply(room);
                MeetingRoomEntity fresh = rooms.findByIdFresh(room.getId());
                if (gen(fresh.getFloorGen()) != floorGen || gen(fresh.getScreenGen()) != screenGen || notify.get()) {
                    grants.enqueue(fresh);
                }
                code[0] = room.getRoomId();
                return snapshot(room.getId(), userId);
            });
            grants.dispatchRoom(code[0]);
            view.setMediaApplied(grants.synced(code[0]));
            return view;
        } finally {
            notify.remove();
        }
    }

    private FloorView snapshot(long roomDbId, long userId) {
        MeetingRoomEntity room = rooms.findByIdFresh(roomDbId);
        FloorView view = new FloorView();
        view.setMode(room.getMeetingMode() == null ? "open" : room.getMeetingMode());
        view.setInteractionPaused(room.isInteractionPaused());
        view.setModeGen(gen(room.getModeGen()));
        view.setPublicPopupStyle("glass".equals(room.getPublicPopupStyle()) ? "glass" : "rail");
        view.setPublicPopupGen(gen(room.getPublicPopupGen()));
        view.setFloorParticipantId(room.getFloorPid());
        view.setFloorGen(gen(room.getFloorGen()));
        view.setScreenParticipantId(room.getScreenPid());
        view.setScreenGen(gen(room.getScreenGen()));
        List<FloorView.Hand> hands = new ArrayList<>();
        for (ParticipantEntity row : participants.handsFresh(roomDbId)) {
            FloorView.Hand hand = new FloorView.Hand();
            hand.setParticipantId(row.getId());
            hand.setUserId(row.getUserId() == null ? 0 : row.getUserId());
            hand.setDisplayName(row.getGuestName());
            hand.setRaisedAt(row.getHandRaisedAt());
            hands.add(hand);
        }
        List<FloorView.ScreenRequest> requests = new ArrayList<>();
        for (ParticipantEntity row : participants.screenRequestsFresh(roomDbId)) {
            FloorView.ScreenRequest request = new FloorView.ScreenRequest();
            request.setParticipantId(row.getId());
            request.setUserId(row.getUserId() == null ? 0 : row.getUserId());
            request.setDisplayName(row.getGuestName());
            request.setRequestedAt(row.getScreenRequestedAt());
            requests.add(request);
        }
        view.setHands(hands);
        view.setScreenRequests(requests);
        ParticipantEntity self = participants.findActiveByRoomAndUserFresh(roomDbId, userId);
        FloorView.You you = new FloorView.You();
        you.setHost(room.getHostId().equals(userId));
        if (self != null) {
            you.setParticipantId(self.getId());
            you.setHandRaised(self.getHandRaisedAt() != null);
            you.setScreenRequested(self.getScreenRequestedAt() != null);
            you.setHoldsFloor(holds(room.getFloorPid(), self.getId()));
            you.setHoldsScreen(holds(room.getScreenPid(), self.getId()));
        }
        view.setYou(you);
        return view;
    }

    private MeetingRoomEntity lockHosted(String roomCode) {
        MeetingRoomEntity room = lockLive(roomCode);
        if (!hosted(room)) {
            throw new ApiException(409, "当前会议不是主持模式");
        }
        return room;
    }

    private MeetingRoomEntity lockLive(String roomCode) {
        MeetingRoomEntity room = rooms.lockByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        if (room.getStatus() == null || room.getStatus() != 1) {
            throw new ApiException(403, "会议已结束");
        }
        return room;
    }

    private MeetingRoomEntity requireLive(String roomCode) {
        if (roomCode == null || roomCode.isBlank()) {
            throw new ApiException(400, "参数不合法");
        }
        MeetingRoomEntity room = rooms.findByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        if (room.getStatus() == null || room.getStatus() != 1) {
            throw new ApiException(403, "会议已结束");
        }
        return room;
    }

    private Long chooseHolder(MeetingRoomEntity room, Long requested, boolean floor) {
        if (requested != null) {
            if (requested <= 0) {
                throw new ApiException(400, "参数不合法");
            }
            requireActive(room, requested);
            return requested;
        }
        Long current = floor ? room.getFloorPid() : room.getScreenPid();
        if (current != null && stillHere(room, current)) {
            return current;
        }
        if (!floor) {
            return null;
        }
        ParticipantEntity host = participants.findActiveByRoomAndUserFresh(room.getId(), room.getHostId());
        if (host != null) {
            return host.getId();
        }
        return null;
    }

    private boolean stillHere(MeetingRoomEntity room, long participantId) {
        ParticipantEntity row = participants.findByIdFresh(participantId);
        return row != null && row.getLeaveTime() == null && room.getId().equals(row.getRoomId());
    }

    private static boolean hosted(MeetingRoomEntity room) {
        return "hosted".equals(room.getMeetingMode());
    }

    private static void requireHost(MeetingRoomEntity room, long userId) {
        if (!room.getHostId().equals(userId)) {
            throw new ApiException(403, "只有主持人可以批准或撤销");
        }
    }

    private ParticipantEntity requireSelf(MeetingRoomEntity room, long userId) {
        ParticipantEntity self = participants.findActiveByRoomAndUserFresh(room.getId(), userId);
        if (self == null) {
            throw new ApiException(403, "请先加入会议");
        }
        return self;
    }

    private ParticipantEntity requireActive(MeetingRoomEntity room, long participantId) {
        ParticipantEntity target = participants.findByIdFresh(participantId);
        if (target == null || target.getLeaveTime() != null || !room.getId().equals(target.getRoomId())) {
            throw new ApiException(400, "对方不在会议中");
        }
        return target;
    }

    private static boolean holds(Long holder, long participantId) {
        return holder != null && holder == participantId;
    }

    private static long gen(Long value) {
        return value == null ? 0 : value;
    }
}
