package com.txhy.meeting.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * Retries SFU closes that failed after the database commit.
 * Rows that exhaust the fast retries stay visible and are tried again slowly.
 */
@Service
public class MediaRevoker {
    static final int FAST_ATTEMPTS = 8;

    private final JdbcTemplate jdbc;
    private final SfuGateway gateway;
    private final AuditService auditService;
    private final boolean enabled;
    private final int compensateAfterSeconds;

    public MediaRevoker(JdbcTemplate jdbc, SfuGateway gateway, AuditService auditService,
                        @Value("${flow.revoke.enabled:true}") boolean enabled,
                        @Value("${flow.revoke.compensate-after-seconds:600}") int compensateAfterSeconds) {
        this.jdbc = jdbc;
        this.gateway = gateway;
        this.auditService = auditService;
        this.enabled = enabled;
        this.compensateAfterSeconds = compensateAfterSeconds;
    }

    public void revokeRoom(String roomCode) {
        if (gateway.closeRoom(roomCode)) {
            return;
        }
        jdbc.update("INSERT INTO media_revoke(room_code, participant_id, conn_gen) VALUES (?, NULL, NULL)", roomCode);
    }

    public void revokeParticipant(String roomCode, long participantId, long generation) {
        if (gateway.dropParticipant(roomCode, participantId, generation)) {
            return;
        }
        jdbc.update("INSERT INTO media_revoke(room_code, participant_id, conn_gen) VALUES (?,?,?)",
                roomCode, participantId, generation);
    }

    @Scheduled(fixedDelayString = "${flow.revoke.delay-ms:5000}")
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

    /** Test and operator entry. {@code minAgeSeconds} 0 retries every exhausted row. */
    public int compensateAged(int minAgeSeconds) {
        return attempt(true, minAgeSeconds);
    }

    public int failedOutstanding() {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_revoke WHERE done_at IS NULL AND failed_at IS NOT NULL",
                Integer.class);
        return count == null ? 0 : count;
    }

    private int attempt(boolean exhausted, int minAgeSeconds) {
        String sql = exhausted
                ? """
                SELECT id, room_code, participant_id, conn_gen, attempts
                FROM media_revoke
                WHERE done_at IS NULL AND failed_at IS NOT NULL
                  AND failed_at <= DATE_SUB(NOW(), INTERVAL ? SECOND)
                ORDER BY failed_at, id
                LIMIT 5
                """
                : """
                SELECT id, room_code, participant_id, conn_gen, attempts
                FROM media_revoke
                WHERE done_at IS NULL AND failed_at IS NULL AND attempts < ?
                ORDER BY id
                LIMIT 20
                """;
        var rows = exhausted
                ? jdbc.query(sql, (rs, n) -> pending(rs), minAgeSeconds)
                : jdbc.query(sql, (rs, n) -> pending(rs), FAST_ATTEMPTS);
        int done = 0;
        for (Pending row : rows) {
            boolean ok = row.participantId == null
                    ? gateway.closeRoom(row.roomCode)
                    : gateway.dropParticipant(row.roomCode, row.participantId, row.generation == null ? 0 : row.generation);
            if (ok) {
                jdbc.update("UPDATE media_revoke SET done_at = NOW(), attempts = attempts + 1 WHERE id = ?", row.id);
                if (exhausted) {
                    auditService.record(null, "MEDIA_REVOKE_RECOVERED", row.roomCode, "attempts=" + (row.attempts + 1));
                }
                done++;
                continue;
            }
            int next = row.attempts + 1;
            if (!exhausted && next >= FAST_ATTEMPTS) {
                jdbc.update("UPDATE media_revoke SET attempts = ?, failed_at = NOW() WHERE id = ?", next, row.id);
                auditService.record(null, "MEDIA_REVOKE_FAILED", row.roomCode, "attempts=" + next);
            } else if (exhausted) {
                jdbc.update("UPDATE media_revoke SET attempts = ?, failed_at = NOW() WHERE id = ?", next, row.id);
            } else {
                jdbc.update("UPDATE media_revoke SET attempts = ? WHERE id = ?", next, row.id);
            }
        }
        return done;
    }

    private static Pending pending(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new Pending(rs.getLong("id"), rs.getString("room_code"),
                rs.getObject("participant_id") == null ? null : rs.getLong("participant_id"),
                rs.getObject("conn_gen") == null ? null : rs.getLong("conn_gen"),
                rs.getInt("attempts"));
    }

    private record Pending(long id, String roomCode, Long participantId, Long generation, int attempts) {
    }
}
