package com.txhy.meeting.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.Arrays;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Adds columns introduced after the first capstone schema.
 * Runs only against the datasource this process was given, and only when that
 * database is named in flow.schema.catalogs (the capstone databases by default).
 * It does not open another database.
 */
@Component
public class SchemaPatch implements SmartInitializingSingleton {
    public static final String DEFAULT_CATALOGS = "flow_capstone,flow_capstone_test";

    private final JdbcTemplate jdbc;
    private final Set<String> catalogs;

    public SchemaPatch(JdbcTemplate jdbc,
            @Value("${flow.schema.catalogs:" + DEFAULT_CATALOGS + "}") String catalogs) {
        this.jdbc = jdbc;
        this.catalogs = Arrays.stream(catalogs.split(","))
                .map(String::trim)
                .filter(name -> !name.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
    }

    // Apply upgrades after SQL initialization and before context refresh can
    // start the scheduled grant workers or the embedded web server.
    @Override
    public void afterSingletonsInstantiated() {
        String catalog = jdbc.queryForObject("SELECT DATABASE()", String.class);
        if (!catalogs.contains(catalog)) {
            throw new IllegalStateException("refusing to patch schema in " + catalog);
        }
        addColumn("meeting_room", "waiting_room", "ALTER TABLE meeting_room ADD COLUMN waiting_room TINYINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "room_locked", "ALTER TABLE meeting_room ADD COLUMN room_locked TINYINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "interaction_paused", "ALTER TABLE meeting_room ADD COLUMN interaction_paused TINYINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "guest_enabled", "ALTER TABLE meeting_room ADD COLUMN guest_enabled TINYINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "cohost_pid", "ALTER TABLE meeting_room ADD COLUMN cohost_pid BIGINT DEFAULT NULL");
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS meeting_lobby (
                    room_id BIGINT NOT NULL,
                    user_id BIGINT NOT NULL,
                    decision VARCHAR(16) NOT NULL,
                    expires_at DATETIME DEFAULT NULL,
                    requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (room_id, user_id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS guest_pass (
                    pass_hash CHAR(64) PRIMARY KEY,
                    room_id BIGINT NOT NULL,
                    user_id BIGINT DEFAULT NULL UNIQUE,
                    expires_at DATETIME NOT NULL,
                    revoked TINYINT NOT NULL DEFAULT 0,
                    INDEX idx_guest_room(room_id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        addColumn("meeting_room", "scheduled_at",
                "ALTER TABLE meeting_room ADD COLUMN scheduled_at BIGINT DEFAULT NULL");
        addColumn("meeting_room", "admit_seq",
                "ALTER TABLE meeting_room ADD COLUMN admit_seq BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "meeting_mode",
                "ALTER TABLE meeting_room ADD COLUMN meeting_mode VARCHAR(16) NOT NULL DEFAULT 'open'");
        addColumn("meeting_room", "mode_gen",
                "ALTER TABLE meeting_room ADD COLUMN mode_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "public_popup_style",
                "ALTER TABLE meeting_room ADD COLUMN public_popup_style VARCHAR(16) NOT NULL DEFAULT 'rail'");
        addColumn("meeting_room", "public_popup_gen",
                "ALTER TABLE meeting_room ADD COLUMN public_popup_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "floor_pid",
                "ALTER TABLE meeting_room ADD COLUMN floor_pid BIGINT DEFAULT NULL");
        addColumn("meeting_room", "floor_gen",
                "ALTER TABLE meeting_room ADD COLUMN floor_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "screen_pid",
                "ALTER TABLE meeting_room ADD COLUMN screen_pid BIGINT DEFAULT NULL");
        addColumn("meeting_room", "screen_gen",
                "ALTER TABLE meeting_room ADD COLUMN screen_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_participant", "pending_device",
                "ALTER TABLE meeting_participant ADD COLUMN pending_device VARCHAR(64) DEFAULT NULL");
        addColumn("meeting_participant", "transfer_deadline",
                "ALTER TABLE meeting_participant ADD COLUMN transfer_deadline BIGINT DEFAULT NULL");
        addColumn("meeting_participant", "transfer_generation",
                "ALTER TABLE meeting_participant ADD COLUMN transfer_generation BIGINT DEFAULT NULL");
        addColumn("meeting_participant", "conn_gen",
                "ALTER TABLE meeting_participant ADD COLUMN conn_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_participant", "hand_raised_at",
                "ALTER TABLE meeting_participant ADD COLUMN hand_raised_at DATETIME DEFAULT NULL");
        addColumn("meeting_participant", "screen_requested_at",
                "ALTER TABLE meeting_participant ADD COLUMN screen_requested_at DATETIME DEFAULT NULL");
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS media_revoke (
                    id BIGINT PRIMARY KEY AUTO_INCREMENT,
                    room_code VARCHAR(32) NOT NULL,
                    participant_id BIGINT DEFAULT NULL,
                    conn_gen BIGINT DEFAULT NULL,
                    attempts INT NOT NULL DEFAULT 0,
                    done_at DATETIME DEFAULT NULL,
                    failed_at DATETIME DEFAULT NULL,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        addColumn("media_revoke", "failed_at",
                "ALTER TABLE media_revoke ADD COLUMN failed_at DATETIME DEFAULT NULL");
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS media_grant (
                    id BIGINT PRIMARY KEY AUTO_INCREMENT,
                    room_code VARCHAR(32) NOT NULL,
                    meeting_mode VARCHAR(16) NOT NULL,
                    floor_pid BIGINT DEFAULT NULL,
                    floor_gen BIGINT NOT NULL,
                    screen_pid BIGINT DEFAULT NULL,
                    screen_gen BIGINT NOT NULL,
                    attempts INT NOT NULL DEFAULT 0,
                    done_at DATETIME DEFAULT NULL,
                    failed_at DATETIME DEFAULT NULL,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        addColumn("media_grant", "interaction_paused", "ALTER TABLE media_grant ADD COLUMN interaction_paused TINYINT NOT NULL DEFAULT 0");
        addColumn("media_grant", "host_pid", "ALTER TABLE media_grant ADD COLUMN host_pid BIGINT DEFAULT NULL");
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS web_push_subscription (
                    endpoint_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
                    user_id BIGINT NOT NULL,
                    endpoint VARCHAR(2048) NOT NULL,
                    p256dh VARCHAR(87) NOT NULL,
                    auth_secret VARCHAR(22) NOT NULL,
                    KEY idx_web_push_user (user_id),
                    CONSTRAINT fk_web_push_user FOREIGN KEY (user_id) REFERENCES `user`(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        // Additive friend directory. An old build does not read these tables.
        // active_slot is NULL once an invitation leaves PENDING, so MySQL's
        // UNIQUE index can keep historical rows and still allow only one open invite.
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS friendship (
                    id BIGINT PRIMARY KEY AUTO_INCREMENT,
                    user_low BIGINT NOT NULL,
                    user_high BIGINT NOT NULL,
                    requester_id BIGINT NOT NULL,
                    status VARCHAR(16) NOT NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    UNIQUE KEY uk_friend_pair (user_low, user_high),
                    KEY idx_friend_low_status (user_low, status, id),
                    KEY idx_friend_high_status (user_high, status, id),
                    CONSTRAINT fk_friend_low FOREIGN KEY (user_low) REFERENCES `user`(id),
                    CONSTRAINT fk_friend_high FOREIGN KEY (user_high) REFERENCES `user`(id),
                    CONSTRAINT fk_friend_requester FOREIGN KEY (requester_id) REFERENCES `user`(id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS meeting_invitation (
                    id BIGINT PRIMARY KEY AUTO_INCREMENT,
                    room_db_id BIGINT NOT NULL,
                    room_code VARCHAR(32) NOT NULL,
                    inviter_id BIGINT NOT NULL,
                    invitee_id BIGINT NOT NULL,
                    status VARCHAR(16) NOT NULL,
                    client_request_id VARCHAR(96) NOT NULL,
                    active_slot VARCHAR(96) DEFAULT NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                    UNIQUE KEY uk_invite_replay (inviter_id, invitee_id, room_db_id, client_request_id),
                    UNIQUE KEY uk_invite_active (active_slot),
                    KEY idx_invitee_created (invitee_id, status, created_at, id),
                    KEY idx_inviter_created (inviter_id, status, created_at, id),
                    CONSTRAINT fk_invite_room FOREIGN KEY (room_db_id) REFERENCES meeting_room(id),
                    CONSTRAINT fk_invite_inviter FOREIGN KEY (inviter_id) REFERENCES `user`(id),
                    CONSTRAINT fk_invite_invitee FOREIGN KEY (invitee_id) REFERENCES `user`(id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS directory_replay (
                    actor_id BIGINT NOT NULL,
                    action VARCHAR(32) NOT NULL,
                    client_request_id VARCHAR(64) NOT NULL,
                    room_code VARCHAR(32) DEFAULT NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (actor_id, action, client_request_id),
                    CONSTRAINT fk_replay_actor FOREIGN KEY (actor_id) REFERENCES `user`(id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS friend_message (
                    id BIGINT PRIMARY KEY AUTO_INCREMENT,
                    friendship_id BIGINT NOT NULL,
                    sender_id BIGINT NOT NULL,
                    client_id VARCHAR(64) NOT NULL,
                    body VARCHAR(2000) NOT NULL,
                    read_at DATETIME(3) DEFAULT NULL,
                    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
                    UNIQUE KEY uk_friend_message_request (friendship_id, sender_id, client_id),
                    KEY idx_friend_message_thread (friendship_id, id),
                    CONSTRAINT fk_friend_message_friend FOREIGN KEY (friendship_id) REFERENCES friendship(id),
                    CONSTRAINT fk_friend_message_sender FOREIGN KEY (sender_id) REFERENCES `user`(id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        addColumn("friend_message", "read_at", "ALTER TABLE friend_message ADD COLUMN read_at DATETIME(3) DEFAULT NULL");
    }

    private void addColumn(String table, String column, String ddl) {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
                """, Integer.class, table, column);
        if (count == null || count == 0) {
            jdbc.execute(ddl);
        }
    }
}
