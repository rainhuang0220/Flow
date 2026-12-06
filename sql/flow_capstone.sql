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
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_id` VARCHAR(32) NOT NULL UNIQUE,
    `room_name` VARCHAR(100) NOT NULL,
    `host_id` BIGINT NOT NULL,
    `password` VARCHAR(255) DEFAULT NULL,
    `max_participants` INT NOT NULL DEFAULT 50,
    `is_recording` TINYINT NOT NULL DEFAULT 0,
    `status` TINYINT NOT NULL DEFAULT 1 COMMENT '1 ACTIVE, 0 ENDED',
    `admit_seq` BIGINT NOT NULL DEFAULT 0,
    `meeting_mode` VARCHAR(16) NOT NULL DEFAULT 'open',
    `mode_gen` BIGINT NOT NULL DEFAULT 0,
    `floor_pid` BIGINT DEFAULT NULL,
    `floor_gen` BIGINT NOT NULL DEFAULT 0,
    `screen_pid` BIGINT DEFAULT NULL,
    `screen_gen` BIGINT NOT NULL DEFAULT 0,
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
    `join_token` VARCHAR(64) DEFAULT NULL COMMENT 'current admission jti, not the signed ticket',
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
