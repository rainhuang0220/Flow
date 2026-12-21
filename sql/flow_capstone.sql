-- Flow control-plane schema. Creates only the database named flow_capstone.
-- It does not read or modify txhy_meeting or any other schema.
-- Re-running is safe: tables use IF NOT EXISTS and are not dropped.

CREATE DATABASE IF NOT EXISTS flow_capstone
  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE flow_capstone;

CREATE TABLE IF NOT EXISTS `user` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `username` VARCHAR(50) NOT NULL UNIQUE,
    `password` VARCHAR(255) NOT NULL,
    `display_name` VARCHAR(100) NOT NULL,
    `avatar_url` VARCHAR(500) DEFAULT NULL,
    `email` VARCHAR(100) DEFAULT NULL,
    `status` TINYINT NOT NULL DEFAULT 1,
    `role` VARCHAR(16) NOT NULL DEFAULT 'USER',
    `create_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
    `update_time` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `meeting_room` (
    waiting_room TINYINT NOT NULL DEFAULT 0,
    room_locked TINYINT NOT NULL DEFAULT 0,
    interaction_paused TINYINT NOT NULL DEFAULT 0,
    guest_enabled TINYINT NOT NULL DEFAULT 0,
    cohost_pid BIGINT DEFAULT NULL,
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_id` VARCHAR(32) NOT NULL UNIQUE,
    `room_name` VARCHAR(100) NOT NULL,
    `host_id` BIGINT NOT NULL,
    `password` VARCHAR(255) DEFAULT NULL,
    `max_participants` INT NOT NULL DEFAULT 50,
    `is_recording` TINYINT NOT NULL DEFAULT 0,
    `status` TINYINT NOT NULL DEFAULT 1 COMMENT '2 SCHEDULED, 1 ACTIVE, 0 ENDED',
    `admit_seq` BIGINT NOT NULL DEFAULT 0,
    `meeting_mode` VARCHAR(16) NOT NULL DEFAULT 'open',
    `mode_gen` BIGINT NOT NULL DEFAULT 0,
    `public_popup_style` VARCHAR(16) NOT NULL DEFAULT 'rail',
    `public_popup_gen` BIGINT NOT NULL DEFAULT 0,
    `floor_pid` BIGINT DEFAULT NULL,
    `floor_gen` BIGINT NOT NULL DEFAULT 0,
    `screen_pid` BIGINT DEFAULT NULL,
    `screen_gen` BIGINT NOT NULL DEFAULT 0,
    `scheduled_at` BIGINT DEFAULT NULL COMMENT 'UTC epoch milliseconds',
    `start_time` DATETIME DEFAULT NULL,
    `end_time` DATETIME DEFAULT NULL,
    `create_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
    `update_time` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_host_status` (`host_id`, `status`),
    CONSTRAINT `fk_room_host` FOREIGN KEY (`host_id`) REFERENCES `user`(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `meeting_participant` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_id` BIGINT NOT NULL,
    `user_id` BIGINT NOT NULL,
    `guest_name` VARCHAR(100) DEFAULT NULL,
    `join_token` VARCHAR(64) DEFAULT NULL COMMENT 'legacy random token or primary device capability',
    `pending_device` VARCHAR(64) DEFAULT NULL,
    `transfer_deadline` BIGINT DEFAULT NULL,
    `transfer_generation` BIGINT DEFAULT NULL,
    `state` VARCHAR(20) NOT NULL DEFAULT 'AUTHORIZED',
    `conn_gen` BIGINT NOT NULL DEFAULT 0,
    `sfu_peer_id` VARCHAR(64) DEFAULT NULL,
    `is_muted` TINYINT NOT NULL DEFAULT 0,
    `is_screen_sharing` TINYINT NOT NULL DEFAULT 0,
    `reconnect_count` INT NOT NULL DEFAULT 0,
    `join_latency_ms` INT DEFAULT NULL,
    `connected_at` DATETIME DEFAULT NULL,
    `disconnected_at` DATETIME DEFAULT NULL,
    `hand_raised_at` DATETIME DEFAULT NULL,
    `screen_requested_at` DATETIME DEFAULT NULL,
    `join_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
    `leave_time` DATETIME DEFAULT NULL,
    INDEX `idx_room_user` (`room_id`, `user_id`),
    INDEX `idx_room_active` (`room_id`, `leave_time`),
    CONSTRAINT `fk_participant_room` FOREIGN KEY (`room_id`) REFERENCES `meeting_room`(`id`),
    CONSTRAINT `fk_participant_user` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `admission_ticket` (
    `jti` CHAR(32) PRIMARY KEY,
    `room_db_id` BIGINT NOT NULL,
    `user_id` BIGINT NOT NULL,
    `participant_id` BIGINT NOT NULL,
    `expires_at` DATETIME NOT NULL,
    `revoked_at` DATETIME DEFAULT NULL,
    `consumed_at` DATETIME DEFAULT NULL,
    `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_ticket_participant` (`participant_id`),
    INDEX `idx_ticket_room` (`room_db_id`),
    CONSTRAINT `fk_ticket_room` FOREIGN KEY (`room_db_id`) REFERENCES `meeting_room`(`id`),
    CONSTRAINT `fk_ticket_participant` FOREIGN KEY (`participant_id`) REFERENCES `meeting_participant`(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `transcription` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_id` BIGINT NOT NULL,
    `participant_name` VARCHAR(100) NOT NULL,
    `content` TEXT NOT NULL,
    `start_time` DATETIME NOT NULL,
    `end_time` DATETIME DEFAULT NULL,
    `create_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_tx_room` (`room_id`),
    CONSTRAINT `fk_tx_room` FOREIGN KEY (`room_id`) REFERENCES `meeting_room`(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `audit_event` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `actor_id` BIGINT DEFAULT NULL,
    `action` VARCHAR(40) NOT NULL,
    `room_code` VARCHAR(32) DEFAULT NULL,
    `detail` VARCHAR(255) DEFAULT NULL,
    `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_audit_time` (`created_at`),
    INDEX `idx_audit_action` (`action`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `media_revoke` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_code` VARCHAR(32) NOT NULL,
    `participant_id` BIGINT DEFAULT NULL,
    `conn_gen` BIGINT DEFAULT NULL,
    `attempts` INT NOT NULL DEFAULT 0,
    `done_at` DATETIME DEFAULT NULL,
    `failed_at` DATETIME DEFAULT NULL,
    `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `media_grant` (
    interaction_paused TINYINT NOT NULL DEFAULT 0,
    host_pid BIGINT DEFAULT NULL,
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_code` VARCHAR(32) NOT NULL,
    `meeting_mode` VARCHAR(16) NOT NULL,
    `floor_pid` BIGINT DEFAULT NULL,
    `floor_gen` BIGINT NOT NULL,
    `screen_pid` BIGINT DEFAULT NULL,
    `screen_gen` BIGINT NOT NULL,
    `attempts` INT NOT NULL DEFAULT 0,
    `done_at` DATETIME DEFAULT NULL,
    `failed_at` DATETIME DEFAULT NULL,
    `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS directory_replay (
    actor_id BIGINT NOT NULL,
    action VARCHAR(32) NOT NULL,
    client_request_id VARCHAR(64) NOT NULL,
    room_code VARCHAR(32) DEFAULT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (actor_id, action, client_request_id),
    CONSTRAINT fk_replay_actor FOREIGN KEY (actor_id) REFERENCES `user`(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS meeting_lobby (
    room_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    decision VARCHAR(16) NOT NULL,
    expires_at DATETIME DEFAULT NULL,
    requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (room_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS guest_pass (
    pass_hash CHAR(64) PRIMARY KEY,
    room_id BIGINT NOT NULL,
    user_id BIGINT DEFAULT NULL UNIQUE,
    expires_at DATETIME NOT NULL,
    revoked TINYINT NOT NULL DEFAULT 0,
    INDEX idx_guest_room(room_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
