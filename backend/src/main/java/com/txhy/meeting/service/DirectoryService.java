package com.txhy.meeting.service;

import com.txhy.meeting.mapper.DirectoryReplayMapper;
import com.txhy.meeting.mapper.FriendshipMapper;
import com.txhy.meeting.mapper.InvitationMapper;
import com.txhy.meeting.mapper.ParticipantMapper;
import com.txhy.meeting.mapper.UserMapper;
import com.txhy.meeting.model.dto.ContactCard;
import com.txhy.meeting.model.dto.ContactRow;
import com.txhy.meeting.model.dto.CreateRoomRequest;
import com.txhy.meeting.model.dto.CursorPage;
import com.txhy.meeting.model.dto.FriendCard;
import com.txhy.meeting.model.dto.FriendLookup;
import com.txhy.meeting.model.dto.HistoryMeetingView;
import com.txhy.meeting.model.dto.InboxItem;
import com.txhy.meeting.model.dto.InvitationCard;
import com.txhy.meeting.model.dto.RoomView;
import com.txhy.meeting.model.entity.DirectoryReplayEntity;
import com.txhy.meeting.model.entity.FriendshipEntity;
import com.txhy.meeting.model.entity.InvitationEntity;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.model.entity.UserEntity;
import com.txhy.meeting.security.ApiException;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.SQLException;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/**
 * Friend pairs and in-app meeting invitations.
 * Acceptance does not join the room. {@link MeetingService#join} still checks
 * the password, the seat count, and admission.
 */
@Service
public class DirectoryService {
    static final String FRIEND_REQUEST = "friend_request";
    static final String MEETING_INVITE = "meeting_invite";
    private static final String HISTORY_ACTION = "history-meeting";
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss");
    private static final Pattern CLIENT_ID = Pattern.compile("[A-Za-z0-9._-]{1,64}");

    private final FriendshipMapper friendshipMapper;
    private final InvitationMapper invitationMapper;
    private final DirectoryReplayMapper replayMapper;
    private final UserMapper userMapper;
    private final ParticipantMapper participantMapper;
    private final com.txhy.meeting.mapper.MeetingRoomMapper meetingRoomMapper;
    private final MeetingService meetingService;
    private final ApplicationEventPublisher events;
    private final TransactionTemplate tx;

    public DirectoryService(FriendshipMapper friendshipMapper, InvitationMapper invitationMapper,
                            DirectoryReplayMapper replayMapper, UserMapper userMapper,
                            ParticipantMapper participantMapper,
                            com.txhy.meeting.mapper.MeetingRoomMapper meetingRoomMapper,
                            MeetingService meetingService, PlatformTransactionManager transactions,
                            ApplicationEventPublisher events) {
        this.friendshipMapper = friendshipMapper;
        this.invitationMapper = invitationMapper;
        this.replayMapper = replayMapper;
        this.userMapper = userMapper;
        this.participantMapper = participantMapper;
        this.meetingRoomMapper = meetingRoomMapper;
        this.meetingService = meetingService;
        this.events = events;
        this.tx = new TransactionTemplate(transactions);
        this.tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    }

    public static int clampLimit(Integer requested) {
        if (requested == null) {
            return 20;
        }
        if (requested < 1) {
            throw new ApiException(400, "参数不合法");
        }
        return Math.min(requested, 50);
    }

    public FriendLookup lookup(long me, String rawUsername) {
        String username = normalizeUsername(rawUsername);
        UserEntity other = userMapper.findByUsername(username);
        if (other == null || other.getId() == null) {
            throw new ApiException(404, "用户不存在");
        }
        if (other.getId() == me) {
            throw new ApiException(400, "不能添加自己");
        }
        FriendshipEntity row = friendshipMapper.findPair(
                Math.min(me, other.getId()), Math.max(me, other.getId()));
        if (row == null) {
            return new FriendLookup(null, "NONE", other.getUsername(), other.getDisplayName(), "none");
        }
        FriendCard card = friendCard(row, me);
        return new FriendLookup(card.friendshipId(), card.status(), card.username(),
                card.displayName(), card.direction());
    }

    public FriendCard request(long me, String rawUsername) {
        String username = normalizeUsername(rawUsername);
        return retry(() -> tx.execute(status -> requestLocked(me, username)));
    }

    public FriendCard acceptRequest(long me, long id) {
        return retry(() -> tx.execute(status -> {
            FriendshipEntity row = requireFriend(me, id);
            if ("ACCEPTED".equals(row.getStatus())) {
                return friendCard(row, me);
            }
            if (is(row.getRequesterId(), me)) {
                throw new ApiException(403, "不能接受自己的申请");
            }
            if ("REJECTED".equals(row.getStatus())) {
                throw new ApiException(409, "申请已拒绝");
            }
            if ("REMOVED".equals(row.getStatus())) {
                throw new ApiException(409, "申请已取消");
            }
            if (!"PENDING".equals(row.getStatus()) || friendshipMapper.acceptIfPendingFromOther(id, me) != 1) {
                FriendshipEntity fresh = friendshipMapper.lockById(id);
                if (fresh != null && "ACCEPTED".equals(fresh.getStatus()) && party(fresh, me)) {
                    return friendCard(fresh, me);
                }
                throw new ApiException(409, "请重试");
            }
            row.setStatus("ACCEPTED");
            return friendCard(row, me);
        }));
    }

    public FriendCard rejectRequest(long me, long id) {
        return retry(() -> tx.execute(status -> {
            FriendshipEntity row = requireFriend(me, id);
            if ("REJECTED".equals(row.getStatus())) {
                return friendCard(row, me);
            }
            if (is(row.getRequesterId(), me)) {
                throw new ApiException(403, "不能拒绝自己的申请");
            }
            if ("ACCEPTED".equals(row.getStatus())) {
                throw new ApiException(409, "已经是好友");
            }
            if (!"PENDING".equals(row.getStatus()) || friendshipMapper.rejectIfPending(id, me) != 1) {
                throw new ApiException(409, "请重试");
            }
            row.setStatus("REJECTED");
            return friendCard(row, me);
        }));
    }

    public FriendCard cancelRequest(long me, long id) {
        return retry(() -> tx.execute(status -> {
            FriendshipEntity row = requireFriend(me, id);
            if ("REMOVED".equals(row.getStatus())) {
                return friendCard(row, me);
            }
            if (!is(row.getRequesterId(), me)) {
                throw new ApiException(403, "没有权限");
            }
            if ("ACCEPTED".equals(row.getStatus())) {
                throw new ApiException(409, "申请已接受");
            }
            if ("REJECTED".equals(row.getStatus())) {
                throw new ApiException(409, "申请已拒绝");
            }
            if (!"PENDING".equals(row.getStatus()) || friendshipMapper.cancelIfPending(id, me) != 1) {
                throw new ApiException(409, "请重试");
            }
            row.setStatus("REMOVED");
            return friendCard(row, me);
        }));
    }

    public FriendCard removeFriend(long me, long id) {
        return retry(() -> tx.execute(status -> {
            FriendshipEntity row = requireFriend(me, id);
            if ("REMOVED".equals(row.getStatus())) {
                return friendCard(row, me);
            }
            if (!"ACCEPTED".equals(row.getStatus()) || friendshipMapper.removeIfAccepted(id, me) != 1) {
                throw new ApiException(409, "还不是好友");
            }
            invitationMapper.expireBetween(row.getUserLow(), row.getUserHigh());
            row.setStatus("REMOVED");
            return friendCard(row, me);
        }));
    }

    public CursorPage<FriendCard> friends(long me, String rawCursor, int limit) {
        Long cursor = parseIdCursor(rawCursor, "fr");
        int fetch = limit + 1;
        List<FriendshipEntity> rows = cursor == null
                ? friendshipMapper.pageAccepted(me, fetch)
                : friendshipMapper.pageAcceptedAfter(me, cursor, fetch);
        return idPage(cards(rows, me), limit, "fr", FriendCard::friendshipId);
    }

    public CursorPage<FriendCard> requests(long me, String box, String rawCursor, int limit) {
        Long cursor = parseIdCursor(rawCursor, "rq");
        int fetch = limit + 1;
        List<FriendshipEntity> rows = switch (box == null ? "" : box) {
            case "inbound" -> cursor == null
                    ? friendshipMapper.pageInbound(me, fetch)
                    : friendshipMapper.pageInboundAfter(me, cursor, fetch);
            case "outbound" -> cursor == null
                    ? friendshipMapper.pageOutbound(me, fetch)
                    : friendshipMapper.pageOutboundAfter(me, cursor, fetch);
            default -> throw new ApiException(400, "参数不合法");
        };
        return idPage(cards(rows, me), limit, "rq", FriendCard::friendshipId);
    }

    public InvitationCard send(long me, String roomCode, String rawUsername, String rawClientRequestId) {
        String username = normalizeUsername(rawUsername);
        String requestId = normalizeClientId(rawClientRequestId);
        String room = normalizeRoom(roomCode);
        return retry(() -> tx.execute(status -> sendLocked(me, room, username, requestId)));
    }

    public InvitationCard getInvitation(long me, long id) {
        return tx.execute(status -> mutateInvite(me, id, "read"));
    }

    public record InviteResolved(long recipient) {}

    public InvitationCard acceptInvitation(long me, long id) {
        return retry(() -> {
            AtomicReference<ApiException> error = new AtomicReference<>();
            InvitationCard card = tx.execute(status -> {
                try {
                    return mutateInvite(me, id, "accept");
                } catch (ApiException ex) {
                    error.set(ex);
                    return null;
                }
            });
            ApiException failure = error.get();
            if (failure != null) {
                throw failure;
            }
            return card;
        });
    }

    public InvitationCard rejectInvitation(long me, long id) {
        return retry(() -> tx.execute(status -> mutateInvite(me, id, "reject")));
    }

    public InvitationCard cancelInvitation(long me, long id) {
        return retry(() -> tx.execute(status -> mutateInvite(me, id, "cancel")));
    }

    public CursorPage<InvitationCard> invitations(long me, String box, String rawCursor, int limit) {
        Long cursor = parseIdCursor(rawCursor, "iv");
        return tx.execute(status -> {
            int fetch = limit + 1;
            List<InvitationEntity> rows = switch (box == null ? "" : box) {
                case "inbound" -> cursor == null
                        ? invitationMapper.pageInbound(me, fetch)
                        : invitationMapper.pageInboundAfter(me, cursor, fetch);
                case "outbound" -> cursor == null
                        ? invitationMapper.pageOutbound(me, fetch)
                        : invitationMapper.pageOutboundAfter(me, cursor, fetch);
                default -> throw new ApiException(400, "参数不合法");
            };
            List<InvitationCard> cards = new ArrayList<>();
            for (InvitationEntity row : rows) {
                cards.add(present(row, true));
            }
            return idPage(cards, limit, "iv", InvitationCard::id);
        });
    }

    public CursorPage<InboxItem> inbox(long me, String rawCursor, int limit) {
        InboxCursor cursor = parseInbox(rawCursor);
        int fetch = limit + 1;
        List<InboxItem> merged = new ArrayList<>();
        merged.addAll(friendInbox(me, cursor, fetch));
        merged.addAll(inviteInbox(me, cursor, fetch));
        merged.sort(DirectoryService::newerFirst);
        if (merged.size() > limit) {
            List<InboxItem> page = new ArrayList<>(merged.subList(0, limit));
            return new CursorPage<>(page, inboxCursor(page.get(page.size() - 1)), limit);
        }
        return new CursorPage<>(merged, null, limit);
    }

    public List<ContactCard> contacts(long me, String rawRoomCode) {
        MeetingRoomEntity room = requireHistoryRoom(me, normalizeRoom(rawRoomCode));
        List<ContactCard> cards = new ArrayList<>();
        for (ContactRow row : friendshipMapper.contacts(me, room.getId())) {
            if (row.getFriendshipId() == null) {
                continue;
            }
            cards.add(new ContactCard(row.getFriendshipId(), row.getUsername(), row.getDisplayName()));
        }
        return cards;
    }

    public HistoryMeetingView openFromHistory(long me, String rawSourceRoomId, String rawRoomName, String password,
                                             Integer maxParticipants, List<String> rawUsernames, String rawClientRequestId) {
        String clientRequestId = normalizeClientId(rawClientRequestId);
        String sourceRoomId = normalizeRoom(rawSourceRoomId);
        String roomName = rawRoomName == null ? "" : rawRoomName.trim();
        if (roomName.isEmpty() || roomName.length() > 100) {
            throw new ApiException(400, "参数不合法");
        }
        List<String> usernames = normalizeNames(rawUsernames);
        String secret = password == null || password.isBlank() ? null : password;
        return retry(() -> tx.execute(status -> openLocked(
                me, sourceRoomId, roomName, secret, maxParticipants, usernames, clientRequestId)));
    }

    private FriendCard requestLocked(long me, String username) {
        UserEntity other = userMapper.findByUsername(username);
        if (other == null || other.getId() == null) {
            throw new ApiException(404, "用户不存在");
        }
        if (other.getId() == me) {
            throw new ApiException(400, "不能添加自己");
        }
        long low = Math.min(me, other.getId());
        long high = Math.max(me, other.getId());
        for (int attempt = 0; attempt < 3; attempt++) {
            FriendshipEntity row = friendshipMapper.lockPair(low, high);
            if (row == null) {
                FriendshipEntity created = new FriendshipEntity();
                created.setUserLow(low);
                created.setUserHigh(high);
                created.setRequesterId(me);
                try {
                    friendshipMapper.insert(created);
                } catch (RuntimeException ex) {
                    if (!duplicate(ex)) {
                        throw ex;
                    }
                    continue;
                }
                row = friendshipMapper.lockPair(low, high);
                if (row == null) {
                    continue;
                }
            }
            FriendCard card = applyRequest(row, me);
            if (card != null) {
                return card;
            }
        }
        throw new ApiException(409, "请重试");
    }

    private FriendCard applyRequest(FriendshipEntity row, long me) {
        if ("ACCEPTED".equals(row.getStatus())) {
            return friendCard(row, me);
        }
        if ("PENDING".equals(row.getStatus())) {
            if (is(row.getRequesterId(), me)) {
                return friendCard(row, me);
            }
            if (friendshipMapper.acceptIfPendingFromOther(row.getId(), me) == 1) {
                row.setStatus("ACCEPTED");
                return friendCard(row, me);
            }
            return null;
        }
        if ("REJECTED".equals(row.getStatus()) || "REMOVED".equals(row.getStatus())) {
            if (friendshipMapper.reopen(row.getId(), me) == 1) {
                row.setStatus("PENDING");
                row.setRequesterId(me);
                return friendCard(row, me);
            }
        }
        return null;
    }

    private InvitationCard sendLocked(long me, String roomCode, String username, String clientRequestId) {
        if (clientRequestId == null || clientRequestId.length() > 96) {
            throw new ApiException(400, "参数不合法");
        }
        UserEntity other = userMapper.findByUsername(username);
        if (other == null || other.getId() == null) {
            throw new ApiException(404, "用户不存在");
        }
        if (other.getId() == me) {
            throw new ApiException(400, "不能邀请自己");
        }
        long low = Math.min(me, other.getId());
        long high = Math.max(me, other.getId());
        FriendshipEntity friend = friendshipMapper.lockPair(low, high);
        if (friend == null || !"ACCEPTED".equals(friend.getStatus())) {
            throw new ApiException(403, "需要先成为好友");
        }
        MeetingRoomEntity room = meetingRoomMapper.lockByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        if (!acceptsInvites(room)) {
            throw new ApiException(403, "会议已结束");
        }
        if (!canInvite(room, me)) {
            throw new ApiException(403, "没有权限");
        }
        InvitationEntity replay = invitationMapper.findReplay(me, other.getId(), room.getId(), clientRequestId);
        if (replay != null) {
            return present(replay, true);
        }
        InvitationEntity pending = invitationMapper.lockPending(me, other.getId(), room.getId());
        if (pending != null) {
            return present(pending, true);
        }
        InvitationEntity created = new InvitationEntity();
        created.setRoomDbId(room.getId());
        created.setRoomCode(room.getRoomId());
        created.setInviterId(me);
        created.setInviteeId(other.getId());
        created.setClientRequestId(clientRequestId);
        created.setActiveSlot(activeSlot(me, other.getId(), room.getId()));
        try {
            invitationMapper.insert(created);
        } catch (RuntimeException ex) {
            if (!duplicate(ex)) {
                throw ex;
            }
            InvitationEntity raced = invitationMapper.findReplay(me, other.getId(), room.getId(), clientRequestId);
            if (raced == null) {
                raced = invitationMapper.lockPending(me, other.getId(), room.getId());
            }
            if (raced == null) {
                throw new ApiException(409, "请重试");
            }
            return present(raced, true);
        }
        events.publishEvent(new WebPushInvitations.InviteCreated(created.getId(), created.getInviteeId()));
        InvitationEntity stored = invitationMapper.lockById(created.getId());
        return present(stored == null ? created : stored, false);
    }

    private HistoryMeetingView openLocked(long me, String sourceRoomId, String roomName, String password,
                                         Integer maxParticipants, List<String> usernames, String clientRequestId) {
        MeetingRoomEntity source = requireHistoryRoom(me, sourceRoomId);
        if (acceptsInvites(source)) {
            throw new ApiException(409, "会议尚未结束");
        }
        List<UserEntity> targets = new ArrayList<>();
        for (String username : usernames) {
            UserEntity other = userMapper.findByUsername(username);
            if (other == null || other.getId() == null) {
                throw new ApiException(404, "用户不存在");
            }
            if (other.getId() == me) {
                throw new ApiException(400, "不能邀请自己");
            }
            if (participantMapper.countByRoomAndUser(source.getId(), other.getId()) < 1) {
                throw new ApiException(403, "对方不是这场会议的联系人");
            }
            targets.add(other);
        }
        List<UserEntity> lockOrder = new ArrayList<>(targets);
        lockOrder.sort(Comparator.comparingLong(UserEntity::getId));
        for (UserEntity other : lockOrder) {
            long low = Math.min(me, other.getId());
            long high = Math.max(me, other.getId());
            FriendshipEntity friend = friendshipMapper.lockPair(low, high);
            if (friend == null || !"ACCEPTED".equals(friend.getStatus())) {
                throw new ApiException(403, "需要先成为好友");
            }
        }
        int inserted = replayMapper.insertIgnore(me, HISTORY_ACTION, clientRequestId);
        DirectoryReplayEntity replay = replayMapper.lock(me, HISTORY_ACTION, clientRequestId);
        if (inserted == 0) {
            if (replay == null || replay.getRoomCode() == null) {
                throw new ApiException(409, "请重试");
            }
            return loadHistory(me, replay.getRoomCode(), clientRequestId, true);
        }
        CreateRoomRequest request = new CreateRoomRequest();
        request.setRoomName(roomName);
        request.setPassword(password);
        request.setMaxParticipants(maxParticipants);
        RoomView created = meetingService.createRoom(request, me);
        if (replayMapper.setRoom(me, HISTORY_ACTION, clientRequestId, created.getRoomId()) != 1) {
            throw new ApiException(409, "请重试");
        }
        List<InvitationCard> cards = new ArrayList<>();
        for (UserEntity other : targets) {
            cards.add(sendLocked(me, created.getRoomId(), other.getUsername(), clientRequestId + ":" + other.getId()));
        }
        return new HistoryMeetingView(
                created.getRoomId(),
                created.getRoomName(),
                Boolean.TRUE.equals(created.getHasPassword()),
                "/meeting/" + created.getRoomId(),
                false,
                cards);
    }

    private HistoryMeetingView loadHistory(long me, String roomCode, String clientRequestId, boolean replayed) {
        MeetingRoomEntity room = meetingRoomMapper.findByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        List<InvitationCard> cards = new ArrayList<>();
        for (InvitationEntity row : invitationMapper.findHistoryReplay(
                me, roomCode, clientRequestId + ":", clientRequestId + ";")) {
            cards.add(present(row, true));
        }
        boolean open = room.getStatus() != null && room.getStatus() == 1;
        return new HistoryMeetingView(
                room.getRoomId(),
                room.getRoomName(),
                room.getPassword() != null && !room.getPassword().isBlank(),
                open ? "/meeting/" + room.getRoomId() : null,
                replayed,
                cards);
    }

    private InvitationCard mutateInvite(long me, long id, String action) {
        InvitationEntity peek = invitationMapper.findById(id);
        if (peek == null || !party(peek, me)) {
            throw new ApiException(404, "邀请不存在");
        }
        long low = Math.min(peek.getInviterId(), peek.getInviteeId());
        long high = Math.max(peek.getInviterId(), peek.getInviteeId());
        friendshipMapper.lockPair(low, high);
        if (peek.getRoomDbId() != null) {
            meetingRoomMapper.lockById(peek.getRoomDbId());
        }
        InvitationEntity row = invitationMapper.lockById(id);
        if (row == null || !party(row, me)) {
            throw new ApiException(404, "邀请不存在");
        }
        MeetingRoomEntity room = meetingRoomMapper.findByIdFresh(row.getRoomDbId());
        return switch (action) {
            case "accept" -> doAccept(me, row, room);
            case "reject" -> doReject(me, row);
            case "cancel" -> doCancel(me, row);
            default -> present(row, true);
        };
    }

    private InvitationCard doAccept(long me, InvitationEntity row, MeetingRoomEntity room) {
        if (!is(row.getInviteeId(), me)) {
            throw new ApiException(403, "没有权限");
        }
        if ("REJECTED".equals(row.getStatus())) {
            throw new ApiException(409, "邀请已拒绝");
        }
        if ("CANCELLED".equals(row.getStatus())) {
            throw new ApiException(409, "邀请已取消");
        }
        if ("EXPIRED".equals(row.getStatus())) {
            throw new ApiException(403, "邀请已失效");
        }
        if ("ACCEPTED".equals(row.getStatus())) {
            if (enterable(row, room)) {
                return present(row, false);
            }
            throw closed(row, room);
        }
        if (!"PENDING".equals(row.getStatus())) {
            throw new ApiException(409, "请重试");
        }
        if (!enterable(row, room)) {
            throw closed(row, room);
        }
        if (invitationMapper.accept(row.getId(), me) != 1) {
            InvitationEntity fresh = invitationMapper.lockById(row.getId());
            if (fresh != null && "ACCEPTED".equals(fresh.getStatus()) && enterable(fresh, room)) {
                return present(fresh, false);
            }
            throw new ApiException(409, "请重试");
        }
        events.publishEvent(new InviteResolved(row.getInviteeId()));
        row.setStatus("ACCEPTED");
        return present(row, false);
    }

    private InvitationCard doReject(long me, InvitationEntity row) {
        if (!is(row.getInviteeId(), me)) {
            throw new ApiException(403, "没有权限");
        }
        if ("REJECTED".equals(row.getStatus())) {
            return present(row, false);
        }
        if (!"PENDING".equals(row.getStatus()) || invitationMapper.reject(row.getId(), me) != 1) {
            throw new ApiException(409, inviteConflict(row.getStatus()));
        }
        events.publishEvent(new InviteResolved(row.getInviteeId()));
        row.setStatus("REJECTED");
        return present(row, false);
    }

    private InvitationCard doCancel(long me, InvitationEntity row) {
        if (!is(row.getInviterId(), me)) {
            throw new ApiException(403, "没有权限");
        }
        if ("CANCELLED".equals(row.getStatus())) {
            return present(row, false);
        }
        if (!"PENDING".equals(row.getStatus()) || invitationMapper.cancel(row.getId(), me) != 1) {
            throw new ApiException(409, inviteConflict(row.getStatus()));
        }
        events.publishEvent(new InviteResolved(row.getInviteeId()));
        row.setStatus("CANCELLED");
        return present(row, false);
    }

    private ApiException closed(InvitationEntity row, MeetingRoomEntity room) {
        if (invitationMapper.expire(row.getId()) == 1) {
            row.setStatus("EXPIRED");
        }
        if (!acceptsInvites(room)) {
            return new ApiException(403, "会议已结束");
        }
        long low = Math.min(row.getInviterId(), row.getInviteeId());
        long high = Math.max(row.getInviterId(), row.getInviteeId());
        FriendshipEntity friend = friendshipMapper.findPair(low, high);
        if (friend == null || !"ACCEPTED".equals(friend.getStatus())) {
            return new ApiException(403, "需要先成为好友");
        }
        return new ApiException(403, "邀请已失效");
    }

    private boolean enterable(InvitationEntity row, MeetingRoomEntity room) {
        if (row == null || room == null || row.getInviterId() == null || row.getInviteeId() == null) {
            return false;
        }
        if (!"PENDING".equals(row.getStatus()) && !"ACCEPTED".equals(row.getStatus())) {
            return false;
        }
        if (!acceptsInvites(room) || !room.getId().equals(row.getRoomDbId())) {
            return false;
        }
        long low = Math.min(row.getInviterId(), row.getInviteeId());
        long high = Math.max(row.getInviterId(), row.getInviteeId());
        FriendshipEntity friend = friendshipMapper.findPair(low, high);
        return friend != null && "ACCEPTED".equals(friend.getStatus()) && canInvite(room, row.getInviterId());
    }

    private static boolean acceptsInvites(MeetingRoomEntity room) {
        return room != null && room.getStatus() != null && (room.getStatus() == 1 || room.getStatus() == 2);
    }

    private boolean canInvite(MeetingRoomEntity room, long userId) {
        if (is(room.getHostId(), userId)) {
            return true;
        }
        return participantMapper.findActiveByRoomAndUserFresh(room.getId(), userId) != null;
    }

    private InvitationCard present(InvitationEntity row, boolean expireIfStale) {
        MeetingRoomEntity room = row.getRoomDbId() == null ? null : meetingRoomMapper.findByIdFresh(row.getRoomDbId());
        boolean ok = enterable(row, room);
        if (!ok && expireIfStale && ("PENDING".equals(row.getStatus()) || "ACCEPTED".equals(row.getStatus()))) {
            if (invitationMapper.expire(row.getId()) == 1) {
                row.setStatus("EXPIRED");
            }
            ok = false;
        }
        UserEntity inviter = userMapper.findById(row.getInviterId());
        UserEntity invitee = userMapper.findById(row.getInviteeId());
        boolean hasPassword = room != null && room.getPassword() != null && !room.getPassword().isBlank();
        return new InvitationCard(
                row.getId(),
                row.getStatus(),
                ok,
                row.getRoomCode(),
                room == null ? null : room.getRoomName(),
                hasPassword,
                ok ? "/meeting/" + row.getRoomCode() : null,
                inviter == null ? null : inviter.getUsername(),
                invitee == null ? null : invitee.getUsername(),
                row.getClientRequestId(),
                seconds(row.getCreatedAt()),
                room == null ? null : room.getScheduledAt());
    }

    private List<InboxItem> friendInbox(long me, InboxCursor cursor, int fetch) {
        List<FriendshipEntity> rows = new ArrayList<>();
        if (cursor == null) {
            rows.addAll(friendshipMapper.inboxFirst(me, fetch));
        } else if (MEETING_INVITE.equals(cursor.kind)) {
            rows.addAll(friendshipMapper.inboxAt(me, cursor.at, fetch));
            if (rows.size() < fetch) {
                rows.addAll(friendshipMapper.inboxBefore(me, cursor.at, fetch - rows.size()));
            }
        } else {
            rows.addAll(friendshipMapper.inboxAtBeforeId(me, cursor.at, cursor.id, fetch));
            if (rows.size() < fetch) {
                rows.addAll(friendshipMapper.inboxBefore(me, cursor.at, fetch - rows.size()));
            }
        }
        List<InboxItem> items = new ArrayList<>();
        for (FriendshipEntity row : rows) {
            UserEntity other = counterparty(row, me);
            items.add(new InboxItem(
                    FRIEND_REQUEST,
                    row.getId(),
                    row.getStatus(),
                    other.getUsername(),
                    other.getDisplayName(),
                    null,
                    null,
                    null,
                    null,
                    false,
                    seconds(row.getCreatedAt()), null));
        }
        return items;
    }

    private List<InboxItem> inviteInbox(long me, InboxCursor cursor, int fetch) {
        List<InvitationEntity> rows = new ArrayList<>();
        if (cursor == null) {
            rows.addAll(invitationMapper.inboxFirst(me, fetch));
        } else if (FRIEND_REQUEST.equals(cursor.kind)) {
            rows.addAll(invitationMapper.inboxBefore(me, cursor.at, fetch));
        } else {
            rows.addAll(invitationMapper.inboxAtBeforeId(me, cursor.at, cursor.id, fetch));
            if (rows.size() < fetch) {
                rows.addAll(invitationMapper.inboxBefore(me, cursor.at, fetch - rows.size()));
            }
        }
        List<InboxItem> items = new ArrayList<>();
        for (InvitationEntity row : rows) {
            MeetingRoomEntity room = meetingRoomMapper.findById(row.getRoomDbId());
            UserEntity inviter = userMapper.findById(row.getInviterId());
            if (room == null || inviter == null) {
                continue;
            }
            boolean hasPassword = room.getPassword() != null && !room.getPassword().isBlank();
            items.add(new InboxItem(
                    MEETING_INVITE,
                    row.getId(),
                    row.getStatus(),
                    inviter.getUsername(),
                    inviter.getDisplayName(),
                    row.getRoomCode(),
                    room.getRoomName(),
                    hasPassword,
                    "/meeting/" + row.getRoomCode(),
                    true,
                    seconds(row.getCreatedAt()), room.getScheduledAt()));
        }
        return items;
    }

    private MeetingRoomEntity requireHistoryRoom(long me, String roomCode) {
        MeetingRoomEntity room = meetingRoomMapper.findByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        meetingService.assertCanRead(room.getId(), me);
        return room;
    }

    private FriendshipEntity requireFriend(long me, long id) {
        FriendshipEntity row = friendshipMapper.lockById(id);
        if (row == null || !party(row, me)) {
            throw new ApiException(404, "好友关系不存在");
        }
        return row;
    }

    private List<FriendCard> cards(List<FriendshipEntity> rows, long me) {
        List<FriendCard> cards = new ArrayList<>();
        for (FriendshipEntity row : rows) {
            cards.add(friendCard(row, me));
        }
        return cards;
    }

    private FriendCard friendCard(FriendshipEntity row, long me) {
        UserEntity other = counterparty(row, me);
        String direction = switch (row.getStatus()) {
            case "ACCEPTED" -> "friend";
            case "PENDING" -> is(row.getRequesterId(), me) ? "outbound" : "inbound";
            default -> "closed";
        };
        return new FriendCard(row.getId(), row.getStatus(), other.getUsername(), other.getDisplayName(), direction);
    }

    private UserEntity counterparty(FriendshipEntity row, long me) {
        long otherId = is(row.getUserLow(), me) ? row.getUserHigh() : row.getUserLow();
        UserEntity other = userMapper.findById(otherId);
        if (other == null) {
            throw new ApiException(404, "用户不存在");
        }
        return other;
    }

    private static <T> CursorPage<T> idPage(List<T> fetched, int limit, String prefix, Function<T, Long> id) {
        if (fetched.size() > limit) {
            List<T> page = new ArrayList<>(fetched.subList(0, limit));
            return new CursorPage<>(page, prefix + "|" + id.apply(page.get(page.size() - 1)), limit);
        }
        return new CursorPage<>(fetched, null, limit);
    }

    private static int newerFirst(InboxItem left, InboxItem right) {
        LocalDateTime leftAt = left.createdAt() == null ? LocalDateTime.MIN : left.createdAt();
        LocalDateTime rightAt = right.createdAt() == null ? LocalDateTime.MIN : right.createdAt();
        int time = rightAt.compareTo(leftAt);
        if (time != 0) {
            return time;
        }
        int kind = right.kind().compareTo(left.kind());
        if (kind != 0) {
            return kind;
        }
        return Long.compare(right.id(), left.id());
    }

    private static String inboxCursor(InboxItem item) {
        return "in|" + STAMP.format(item.createdAt()) + "|" + item.kind() + "|" + item.id();
    }

    private static InboxCursor parseInbox(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String[] parts = raw.trim().split("\\|", -1);
        if (parts.length != 4 || !"in".equals(parts[0])) {
            throw new ApiException(400, "参数不合法");
        }
        if (!FRIEND_REQUEST.equals(parts[2]) && !MEETING_INVITE.equals(parts[2])) {
            throw new ApiException(400, "参数不合法");
        }
        try {
            long id = Long.parseLong(parts[3]);
            if (id < 1) {
                throw new ApiException(400, "参数不合法");
            }
            return new InboxCursor(LocalDateTime.parse(parts[1], STAMP), parts[2], id);
        } catch (DateTimeParseException | NumberFormatException ex) {
            throw new ApiException(400, "参数不合法");
        }
    }

    private static Long parseIdCursor(String raw, String prefix) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String[] parts = raw.trim().split("\\|", -1);
        if (parts.length != 2 || !prefix.equals(parts[0])) {
            throw new ApiException(400, "参数不合法");
        }
        try {
            long id = Long.parseLong(parts[1]);
            if (id < 1) {
                throw new ApiException(400, "参数不合法");
            }
            return id;
        } catch (NumberFormatException ex) {
            throw new ApiException(400, "参数不合法");
        }
    }

    private static List<String> normalizeNames(List<String> raw) {
        if (raw == null || raw.isEmpty()) {
            throw new ApiException(400, "参数不合法");
        }
        LinkedHashSet<String> names = new LinkedHashSet<>();
        for (String item : raw) {
            names.add(normalizeUsername(item));
        }
        if (names.isEmpty() || names.size() > 20) {
            throw new ApiException(400, "参数不合法");
        }
        return new ArrayList<>(names);
    }

    private static String normalizeUsername(String raw) {
        if (raw == null) {
            throw new ApiException(400, "参数不合法");
        }
        String name = raw.trim();
        if (name.isEmpty() || name.length() > 50) {
            throw new ApiException(400, "参数不合法");
        }
        return name;
    }

    private static String normalizeRoom(String raw) {
        if (raw == null) {
            throw new ApiException(400, "参数不合法");
        }
        String room = raw.trim();
        if (room.isEmpty() || room.length() > 32) {
            throw new ApiException(400, "参数不合法");
        }
        return room;
    }

    private static String normalizeClientId(String raw) {
        if (raw == null || !CLIENT_ID.matcher(raw.trim()).matches()) {
            throw new ApiException(400, "参数不合法");
        }
        return raw.trim();
    }

    private static String activeSlot(long inviterId, long inviteeId, long roomDbId) {
        return "p:" + inviterId + ":" + inviteeId + ":" + roomDbId;
    }

    private static String inviteConflict(String status) {
        return switch (status) {
            case "ACCEPTED" -> "邀请已接受";
            case "REJECTED" -> "邀请已拒绝";
            case "CANCELLED" -> "邀请已取消";
            case "EXPIRED" -> "邀请已失效";
            default -> "请重试";
        };
    }

    private static LocalDateTime seconds(LocalDateTime value) {
        return value == null ? null : value.withNano(0);
    }

    private static boolean is(Long value, long expected) {
        return value != null && value == expected;
    }

    private static boolean party(FriendshipEntity row, long me) {
        return is(row.getUserLow(), me) || is(row.getUserHigh(), me);
    }

    private static boolean party(InvitationEntity row, long me) {
        return is(row.getInviterId(), me) || is(row.getInviteeId(), me);
    }

    private <T> T retry(Supplier<T> work) {
        try {
            return work.get();
        } catch (RuntimeException ex) {
            if (!deadlock(ex)) {
                throw ex;
            }
            return work.get();
        }
    }

    private static boolean duplicate(Throwable error) {
        for (Throwable cursor = error; cursor != null; cursor = cursor.getCause()) {
            if (cursor instanceof DuplicateKeyException) {
                return true;
            }
            if (cursor instanceof SQLException sql && sql.getErrorCode() == 1062) {
                return true;
            }
        }
        return false;
    }

    private static boolean deadlock(Throwable error) {
        for (Throwable cursor = error; cursor != null; cursor = cursor.getCause()) {
            if (cursor instanceof PessimisticLockingFailureException) {
                return true;
            }
            if (cursor instanceof SQLException sql && (sql.getErrorCode() == 1213 || sql.getErrorCode() == 1205)) {
                return true;
            }
        }
        return false;
    }

    private record InboxCursor(LocalDateTime at, String kind, long id) {
    }
}
