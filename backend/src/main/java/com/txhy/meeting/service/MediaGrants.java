package com.txhy.meeting.service;

import com.txhy.meeting.model.entity.MeetingRoomEntity;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * Grant snapshots are written in the same transaction as the floor change,
 * then pushed after commit. The SFU applies a snapshot only when neither
 * generation is older, so a retry cannot put the previous speaker back.
 */
@Service
public class MediaGrants {
    static final int FAST_ATTEMPTS = 8;

    private final JdbcTemplate jdbc;
    private final SfuGateway gateway;
    private final AuditService auditService;
    private final boolean enabled;
    private final int compensateAfterSeconds;

    public MediaGrants(JdbcTemplate jdbc, SfuGateway gateway, AuditService auditService,
                       @Value("${flow.grant.enabled:true}") boolean enabled,
                       @Value("${flow.revoke.compensate-after-seconds:600}") int compensateAfterSeconds) {
        this.jdbc = jdbc;
        this.gateway = gateway;
        this.auditService = auditService;
        this.enabled = enabled;
        this.compensateAfterSeconds = compensateAfterSeconds;
    }

    /** Call inside the business transaction, with the row already updated. */
    public void enqueue(MeetingRoomEntity room) {
        jdbc.update("""
                INSERT INTO media_grant(room_code, meeting_mode, floor_pid, floor_gen, screen_pid, screen_gen,
                                        interaction_paused, host_pid)
                VALUES (?,?,?,?,?,?,?, (SELECT id FROM meeting_participant
                    WHERE room_id=? AND user_id=? AND leave_time IS NULL LIMIT 1))
                """,
                room.getRoomId(),
                room.getMeetingMode() == null ? "open" : room.getMeetingMode(),
                room.getFloorPid(),
                room.getFloorGen() == null ? 0L : room.getFloorGen(),
                room.getScreenPid(),
                room.getScreenGen() == null ? 0L : room.getScreenGen(), room.isInteractionPaused(), room.getId(), room.getHostId());
    }

    /** True when this room has nothing waiting, including rows that exhausted the fast retries. */
    public boolean synced(String roomCode) {
        Integer waiting = jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_grant WHERE room_code = ? AND done_at IS NULL",
                Integer.class, roomCode);
        return waiting == null || waiting == 0;
    }

    public boolean dispatchRoom(String roomCode) {
        var rows = jdbc.query("""
                SELECT id, room_code, meeting_mode, floor_pid, floor_gen, screen_pid, screen_gen, interaction_paused, host_pid, attempts
                FROM media_grant
                WHERE room_code = ? AND done_at IS NULL AND failed_at IS NULL AND attempts < ?
                ORDER BY id
                """, (rs, n) -> pending(rs), roomCode, FAST_ATTEMPTS);
        if (rows.isEmpty()) {
            return synced(roomCode);
        }
        int done = 0;
        for (Pending row : rows) {
            if (settle(row, false)) {
                done++;
            }
        }
        return done == rows.size() && synced(roomCode);
    }

    @Scheduled(fixedDelayString = "${flow.grant.delay-ms:5000}")
    public void scheduled() {
        if (enabled) {
            retryOnce();
        }
    }

    @Scheduled(fixedDelayString = "${flow.revoke.compensate-ms:600000}")
    public void compensateScheduled() {
        if (enabled) {
            compensateOnce();
        }
    }

    public int retryOnce() {
        return attempt(false, 0);
    }

    public int compensateOnce() {
        return attempt(true, compensateAfterSeconds);
    }

    private int attempt(boolean exhausted, int minAgeSeconds) {
        String sql = exhausted
                ? """
                SELECT id, room_code, meeting_mode, floor_pid, floor_gen, screen_pid, screen_gen, interaction_paused, host_pid, attempts
                FROM media_grant
                WHERE done_at IS NULL AND failed_at IS NOT NULL
                  AND failed_at <= DATE_SUB(NOW(), INTERVAL ? SECOND)
                ORDER BY failed_at, id
                LIMIT 5
                """
                : """
                SELECT id, room_code, meeting_mode, floor_pid, floor_gen, screen_pid, screen_gen, interaction_paused, host_pid, attempts
                FROM media_grant
                WHERE done_at IS NULL AND failed_at IS NULL AND attempts < ?
                ORDER BY id
                LIMIT 20
                """;
        var rows = exhausted
                ? jdbc.query(sql, (rs, n) -> pending(rs), minAgeSeconds)
                : jdbc.query(sql, (rs, n) -> pending(rs), FAST_ATTEMPTS);
        int done = 0;
        for (Pending row : rows) {
            if (settle(row, exhausted)) {
                done++;
            }
        }
        return done;
    }

    private boolean settle(Pending row, boolean exhausted) {
        GrantPush result = gateway.pushGrant(row.roomCode, row.mode, row.floorPid, row.floorGen,
                row.screenPid, row.screenGen, row.interactionPaused, row.hostPid);
        if (result == GrantPush.APPLIED || result == GrantPush.STALE) {
            int updated = jdbc.update(
                    "UPDATE media_grant SET done_at = NOW(), attempts = attempts + 1 WHERE id = ? AND done_at IS NULL",
                    row.id);
            if (updated == 1 && exhausted) {
                auditService.record(null, "MEDIA_GRANT_RECOVERED", row.roomCode, "attempts=" + (row.attempts + 1));
            }
            return updated == 1;
        }
        int next = row.attempts + 1;
        if (!exhausted && next >= FAST_ATTEMPTS) {
            jdbc.update("UPDATE media_grant SET attempts = ?, failed_at = NOW() WHERE id = ? AND done_at IS NULL", next, row.id);
            auditService.record(null, "MEDIA_GRANT_FAILED", row.roomCode, "attempts=" + next);
        } else if (exhausted) {
            jdbc.update("UPDATE media_grant SET attempts = ?, failed_at = NOW() WHERE id = ? AND done_at IS NULL", next, row.id);
        } else {
            jdbc.update("UPDATE media_grant SET attempts = ? WHERE id = ? AND done_at IS NULL", next, row.id);
        }
        return false;
    }

    private static Pending pending(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Pending(rs.getLong("id"), rs.getString("room_code"), rs.getString("meeting_mode"),
                rs.getObject("floor_pid") == null ? null : rs.getLong("floor_pid"), rs.getLong("floor_gen"),
                rs.getObject("screen_pid") == null ? null : rs.getLong("screen_pid"), rs.getLong("screen_gen"),
                rs.getBoolean("interaction_paused"), rs.getObject("host_pid", Long.class), rs.getInt("attempts"));
    }

    private record Pending(long id, String roomCode, String mode, Long floorPid, long floorGen,
                           Long screenPid, long screenGen, boolean interactionPaused, Long hostPid, int attempts) {
    }
}
