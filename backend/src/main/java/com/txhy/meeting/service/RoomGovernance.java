package com.txhy.meeting.service;

import com.txhy.meeting.config.JwtConfig;
import com.txhy.meeting.mapper.*;
import com.txhy.meeting.model.dto.LoginResponse;
import com.txhy.meeting.model.entity.*;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.security.DisplayNames;
import com.txhy.meeting.security.RateLimiter;
import java.time.Duration;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Every decision that changes membership or role serializes on the meeting_room row. */
@Service
public class RoomGovernance {
    private final JdbcTemplate db;
    private final MeetingRoomMapper rooms;
    private final ParticipantMapper people;
    private final AdmissionTicketMapper tickets;
    private final MediaGrants grants;
    private final MediaRevoker revoker;
    private final FloorService floor;
    private final AuditService audit;
    private final JwtConfig jwt;
    private final TransactionTemplate tx;
    private final boolean guests;
    private final RateLimiter guestLimit = new RateLimiter(30, Duration.ofMinutes(1), 4096);

    public RoomGovernance(JdbcTemplate db, MeetingRoomMapper rooms, ParticipantMapper people,
                          AdmissionTicketMapper tickets, MediaGrants grants, MediaRevoker revoker,
                          FloorService floor, AuditService audit, JwtConfig jwt, PlatformTransactionManager tm,
                          @Value("${flow.guests.enabled:false}") boolean guests) {
        this.db = db;
        this.rooms = rooms;
        this.people = people;
        this.tickets = tickets;
        this.grants = grants;
        this.revoker = revoker;
        this.floor = floor;
        this.audit = audit;
        this.jwt = jwt;
        this.tx = new TransactionTemplate(tm);
        this.guests = guests;
    }

    private MeetingRoomEntity lock(String code) {
        MeetingRoomEntity room = rooms.lockByRoomId(code);
        if (room == null || room.getStatus() == 0) throw new ApiException(409, "会议已结束或不存在");
        return room;
    }

    private static void deny() { throw new ApiException(403, "没有权限"); }

    private String decision(long room, long user) {
        return db.queryForObject("""
                SELECT COALESCE(MAX(decision),'NONE') FROM meeting_lobby
                WHERE room_id=? AND user_id=? AND (expires_at IS NULL OR expires_at>NOW())
                """, String.class, room, user);
    }

    private void remember(long room, long user, String state) {
        db.update("""
                INSERT INTO meeting_lobby(room_id,user_id,decision,expires_at)
                VALUES(?,?,?,IF(?='BANNED',NULL,NOW()+INTERVAL 15 MINUTE))
                ON DUPLICATE KEY UPDATE decision=?, expires_at=IF(?='BANNED',NULL,NOW()+INTERVAL 15 MINUTE), requested_at=NOW()
                """, room, user, state, state, state, state);
    }

    void validateGuest(MeetingRoomEntity room, long uid) {
        if (!guests || !room.isGuestEnabled() || !Boolean.TRUE.equals(db.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM guest_pass WHERE room_id=? AND user_id=? AND revoked=0 AND expires_at>NOW())
                """, Boolean.class, room.getId(), uid))) throw new ApiException(403, "访客凭证无效或已过期");
    }

    // False is a committed request, with no seat and no ticket.
    boolean enter(MeetingRoomEntity room, UserEntity user, ParticipantEntity active) {
        long uid = user.getId();
        if (room.getHostId() == uid) return true;
        boolean guest = "GUEST".equals(user.getRole());
        if (guest) validateGuest(room, uid);
        if (active != null) return true;
        String state = decision(room.getId(), uid);
        if ("BANNED".equals(state)) throw new ApiException(403, "主持人已禁止再次加入");
        if (room.isRoomLocked()) throw new ApiException(409, "会议已锁定");
        if ((room.isWaitingRoom() || guest) && !"APPROVED".equals(state)) {
            if (!"WAITING".equals(state)) remember(room.getId(), uid, "WAITING");
            return false;
        }
        db.update("DELETE FROM meeting_lobby WHERE room_id=? AND user_id=?", room.getId(), uid);
        return true;
    }

    public String lobby(String code, long uid, boolean cancel) {
        return tx.execute(status -> {
            MeetingRoomEntity room = lock(code);
            if (cancel) {
                db.update("DELETE FROM meeting_lobby WHERE room_id=? AND user_id=? AND decision IN ('WAITING','APPROVED')", room.getId(), uid);
                return "CANCELLED";
            }
            if (room.isRoomLocked()) return "LOCKED";
            return decision(room.getId(), uid);
        });
    }

    public record Panel(boolean host, boolean moderator, boolean waitingRoom, boolean locked,
                        boolean paused, boolean guestAvailable, boolean guestEnabled, Long cohostPid,
                        List<Map<String,Object>> requests, List<Map<String,Object>> members, boolean synced) {}

    public Panel panel(String code, long uid) {
        return tx.execute(status -> {
            MeetingRoomEntity r = lock(code);
            boolean host = r.getHostId() == uid;
            ParticipantEntity p = people.findActiveByRoomAndUser(r.getId(), uid);
            if (!host && p == null) deny();
            boolean moderator = host || p.getId().equals(r.getCohostPid());
            long id = r.getId();
            return new Panel(host, moderator, r.isWaitingRoom(), r.isRoomLocked(), r.isInteractionPaused(),
                    guests, guests && r.isGuestEnabled(), r.getCohostPid(),
                    moderator ? db.queryForList("""
                        SELECT l.user_id AS userId, u.display_name AS name FROM meeting_lobby l JOIN user u ON u.id=l.user_id
                        WHERE l.room_id=? AND l.decision='WAITING' AND l.expires_at>NOW() ORDER BY requested_at,user_id
                        """, id) : List.of(),
                    moderator ? db.queryForList("""
                        SELECT p.id, p.user_id AS userId, u.display_name AS name, u.role, (u.id=?) AS isHost
                        FROM meeting_participant p JOIN user u ON p.user_id=u.id WHERE p.room_id=? AND p.leave_time IS NULL
                        ORDER BY p.id
                        """, r.getHostId(), id) : List.of(),
                    grants.synced(code) && db.queryForObject("SELECT COUNT(*) FROM media_revoke WHERE room_code=? AND done_at IS NULL", Integer.class, code)==0);
        });
    }

    // One host and optionally one cohost. A cohost may only handle the queue.
    public record Command(String action, Long target, Boolean enabled) {
        long id() {
            if (target == null || target < 1) throw new ApiException(400, "请选择成员");
            return target;
        }
        boolean flag() {
            if (enabled == null) throw new ApiException(400, "请选择操作");
            return enabled;
        }
    }

    public void manage(String code, long uid, Command command) {
        tx.executeWithoutResult(status -> {
            var r = lock(code);
            long id = r.getId();
            String action = Objects.toString(command.action(), "");
            if (r.getHostId() != uid) {
                var self = people.findActiveByRoomAndUser(id, uid);
                if (self == null || !self.getId().equals(r.getCohostPid()) || !Set.of("approve","deny").contains(action)) deny();
            }
            switch (action) {
                case "approve", "deny" -> {
                    if (r.isRoomLocked() && action.equals("approve")) throw new ApiException(409,"会议已锁定");
                    if (!decision(id,command.id()).equals("WAITING")) throw new ApiException(409,"申请已处理或已过期");
                    remember(id, command.id(), action.equals("approve") ? "APPROVED" : "DENIED");
                }
                case "lock", "waiting" -> {
                    boolean enable = command.flag();
                    if (enable == (action.equals("lock") ? r.isRoomLocked() : r.isWaitingRoom())) break;
                    db.update(action.equals("lock") ? "UPDATE meeting_room SET room_locked=? WHERE id=?"
                            : "UPDATE meeting_room SET waiting_room=? WHERE id=?", enable, id);
                    if (enable) {
                        // Already issued but never redeemed invitations cannot bypass a new gate.
                        db.update("DELETE FROM meeting_lobby WHERE room_id=? AND (decision='APPROVED' OR (decision='WAITING' AND ?))",
                                id, action.equals("lock"));
                        for (var p : people.findActiveByRoomId(id)) {
                            if (!p.getUserId().equals(r.getHostId()) && p.getConnGen()==0) drop(r,p,false);
                        }
                    } else if (action.equals("waiting")) {
                        db.update("""
                                UPDATE meeting_lobby l JOIN user u ON u.id=l.user_id SET l.decision='APPROVED'
                                WHERE l.room_id=? AND l.decision='WAITING' AND u.role<>'GUEST'
                                """, id);
                    }
                }
                case "pause" -> {
                    db.update("UPDATE meeting_room SET interaction_paused=? WHERE id=?", command.flag(), id);
                    refreshPolicy(id);
                }
                case "remove", "ban" -> drop(r, target(r, command.id()), action.equals("ban"));
                case "cohost", "transfer" -> {
                    var to = target(r,command.id());
                    if (isGuest(to.getUserId())) deny();
                    if (action.equals("transfer")) migrate(r,to.getUserId());
                    else db.update("UPDATE meeting_room SET cohost_pid=? WHERE id=?", command.flag()?to.getId():null, id);
                }
                case "guests" -> {
                    if (!guests) deny();
                    db.update("UPDATE meeting_room SET guest_enabled=? WHERE id=?",command.flag(),id);
                    if (!command.flag()) {
                        db.update("UPDATE guest_pass SET revoked=1 WHERE room_id=?",id);
                        db.update("DELETE l FROM meeting_lobby l JOIN user u ON u.id=l.user_id WHERE room_id=? AND u.role='GUEST'",id);
                        for (var p : people.findActiveByRoomId(id)) if (isGuest(p.getUserId())) drop(r,p,false);
                    }
                }
                default -> throw new ApiException(400,"操作无效");
            }
            audit.record(uid, "ROOM_GOVERN", code, action + "/" + command.target() + "/" + command.enabled());
        });
        grants.dispatchRoom(code);
        revoker.dispatchRoom(code);
    }

    private ParticipantEntity target(MeetingRoomEntity r,long pid) {
        var p = people.findByIdFresh(pid);
        if (p == null || !r.getId().equals(p.getRoomId()) || p.getLeaveTime()!=null || r.getHostId().equals(p.getUserId()))
            throw new ApiException(409,"请选择仍在会中的普通成员");
        return p;
    }

    private void drop(MeetingRoomEntity r, ParticipantEntity p, boolean ban) {
        long uid = p.getUserId();
        long pid = p.getId();
        if (ban) remember(r.getId(), uid, "BANNED");
        if (people.bumpConnGen(pid)!=1 || people.leaveIfActive(pid,uid)!=1) throw new ApiException(409,"席位已变更");
        tickets.revokeOpen(pid);
        floor.releaseParticipant(r,pid);
        departed(r,pid,uid);
        revoker.enqueueParticipant(r.getRoomId(),pid,people.connGen(pid));
    }

    void departed(MeetingRoomEntity r, long pid, long uid) {
        if (Objects.equals(r.getCohostPid(),pid)) db.update("UPDATE meeting_room SET cohost_pid=NULL WHERE id=?",r.getId());
        db.update("UPDATE guest_pass SET revoked=1 WHERE user_id=? AND room_id=?",uid,r.getId());
    }

    private boolean isGuest(long uid) {
        return "GUEST".equals(db.queryForObject("SELECT role FROM user WHERE id=?",String.class,uid));
    }

    void refreshPolicy(long id) {
        db.update("UPDATE meeting_room SET floor_gen=floor_gen+1,screen_gen=screen_gen+1 WHERE id=?", id);
        grants.enqueue(rooms.findByIdFresh(id));
    }

    void migrate(MeetingRoomEntity r,long uid) {
        db.update("UPDATE meeting_room SET host_id=?,cohost_pid=NULL WHERE id=?",uid,r.getId());
        refreshPolicy(r.getId());
        audit.record(r.getHostId(),"HOST_MIGRATE",r.getRoomId(),"to="+uid);
    }

    boolean succeed(MeetingRoomEntity r, boolean onlineOnly) {
        var eligible = db.queryForList("""
            SELECT p.user_id FROM meeting_participant p JOIN user u ON p.user_id=u.id
            WHERE p.room_id=? AND p.leave_time IS NULL AND p.user_id<>? AND u.role<>'GUEST'
            AND (?=0 OR p.state='CONNECTED')
            ORDER BY (p.state='CONNECTED') DESC, (p.id=?) DESC, p.join_time, p.id LIMIT 1
            """,Long.class,r.getId(),r.getHostId(),onlineOnly,r.getCohostPid());
        if (eligible.isEmpty()) return false;
        migrate(r,eligible.get(0));
        return true;
    }

    // Never replace a host on a short network interruption. Check again under the room lock.
    @Scheduled(fixedDelayString="${flow.host-check-ms:30000}")
    public void handoverOffline() {
        var codes = db.queryForList("""
            SELECT DISTINCT r.room_id FROM meeting_room r JOIN meeting_participant p
            ON p.room_id=r.id AND p.user_id=r.host_id WHERE r.status=1 AND p.leave_time IS NULL
            AND p.state='DISCONNECTED' AND p.disconnected_at<NOW()-INTERVAL 2 MINUTE
            """,String.class);
        for (String code : codes) {
            boolean moved = Boolean.TRUE.equals(tx.execute(status -> {
                var r = rooms.lockByRoomId(code);
                if (r==null || r.getStatus()!=1) return false;
                var host = people.findActiveByRoomAndUserFresh(r.getId(),r.getHostId());
                if (host==null || !"DISCONNECTED".equals(host.getState()) || host.getDisconnectedAt()==null
                        || host.getDisconnectedAt().isAfter(java.time.LocalDateTime.now().minusMinutes(2))) return false;
                return succeed(r,true);
            }));
            if (moved) grants.dispatchRoom(code);
        }
    }

    public String invitation(String code,long uid) {
        return tx.execute(status -> {
            MeetingRoomEntity r = lock(code);
            if (!guests || !r.isGuestEnabled() || !r.getHostId().equals(uid)) deny();
            String secret = UUID.randomUUID().toString();
            db.update("INSERT INTO guest_pass(pass_hash,room_id,expires_at) VALUES(SHA2(?,256),?,NOW()+INTERVAL 15 MINUTE)",secret,r.getId());
            return secret;
        });
    }

    public LoginResponse redeem(String code,String pass,String name,String ip) {
        if (!guestLimit.allow(ip)) throw new ApiException(429,"请稍后再试");
        if (!guests || pass==null || pass.length()!=36) deny();
        if (!DisplayNames.fits(name) || name.length()>40) throw new ApiException(400,"请输入不超过 40 个字符的称呼");
        return tx.execute(status -> {
            var room = lock(code);
            if (!room.isGuestEnabled() || room.isRoomLocked()) deny();
            if (db.update("""
                    UPDATE guest_pass SET expires_at=NOW()+INTERVAL 12 HOUR
                    WHERE pass_hash=SHA2(?,256) AND room_id=? AND user_id IS NULL AND revoked=0 AND expires_at>NOW()
                    """,pass,room.getId())!=1) throw new ApiException(403,"链接已使用或过期");
            // FK-only identity. Never allow password login or privilege migration.
            String alias = "guest-" + UUID.randomUUID();
            String display = "访客 · " + name.trim();
            db.update("INSERT INTO user(username,password,display_name,status,role) VALUES(?,UUID(),?,0,'GUEST')",alias,display);
            long uid = db.queryForObject("SELECT id FROM user WHERE username=?",Long.class,alias);
            db.update("UPDATE guest_pass SET user_id=? WHERE pass_hash=SHA2(?,256)",uid,pass);
            return new LoginResponse(jwt.generateToken(uid,code,display,"GUEST"),uid,alias,display,"GUEST");
        });
    }
}
