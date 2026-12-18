-- 腾讯会议数据库初始化脚本
CREATE DATABASE IF NOT EXISTS txhy_meeting DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE txhy_meeting;

-- 用户表
CREATE TABLE IF NOT EXISTS `user` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `username` VARCHAR(50) NOT NULL UNIQUE COMMENT '用户名',
    `password` VARCHAR(255) NOT NULL COMMENT '密码(加密)',
    `display_name` VARCHAR(100) NOT NULL COMMENT '显示名称',
    `avatar_url` VARCHAR(500) DEFAULT NULL COMMENT '头像URL',
    `email` VARCHAR(100) DEFAULT NULL,
    `status` TINYINT DEFAULT 1 COMMENT '状态: 1正常 0禁用',
    `create_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
    `update_time` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_username` (`username`),
    INDEX `idx_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户表';

-- 会议室表
CREATE TABLE IF NOT EXISTS `meeting_room` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_id` VARCHAR(32) NOT NULL UNIQUE COMMENT '会议室ID(唯一码)',
    `room_name` VARCHAR(100) NOT NULL COMMENT '会议室名称',
    `host_id` BIGINT NOT NULL COMMENT '主持人ID',
    `password` VARCHAR(100) DEFAULT NULL COMMENT '会议室密码(可选)',
    `max_participants` INT DEFAULT 50 COMMENT '最大参与人数',
    `is_recording` TINYINT DEFAULT 0 COMMENT '是否开启转录',
    `status` TINYINT DEFAULT 1 COMMENT '状态: 2已预定 1进行中 0已结束',
    `scheduled_at` BIGINT DEFAULT NULL COMMENT 'UTC epoch milliseconds',
    `start_time` DATETIME DEFAULT NULL,
    `end_time` DATETIME DEFAULT NULL,
    `create_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
    `update_time` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_room_id` (`room_id`),
    INDEX `idx_host_id` (`host_id`),
    INDEX `idx_status` (`status`),
    FOREIGN KEY (`host_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='会议室表';

-- 会议室参与者表
CREATE TABLE IF NOT EXISTS `meeting_participant` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_id` BIGINT NOT NULL COMMENT '会议室ID',
    `user_id` BIGINT DEFAULT NULL COMMENT '用户ID(游客为NULL)',
    `guest_name` VARCHAR(100) DEFAULT NULL COMMENT '游客名称',
    `join_token` VARCHAR(64) DEFAULT NULL COMMENT '加入Token',
    `is_muted` TINYINT DEFAULT 0 COMMENT '是否静音',
    `is_screen_sharing` TINYINT DEFAULT 0 COMMENT '是否正在共享屏幕',
    `join_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
    `leave_time` DATETIME DEFAULT NULL,
    INDEX `idx_room_id` (`room_id`),
    INDEX `idx_user_id` (`user_id`),
    INDEX `idx_join_token` (`join_token`),
    FOREIGN KEY (`room_id`) REFERENCES `meeting_room`(`id`) ON DELETE CASCADE,
    FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='会议室参与者表';

-- 转录记录表
CREATE TABLE IF NOT EXISTS `transcription` (
    `id` BIGINT PRIMARY KEY AUTO_INCREMENT,
    `room_id` BIGINT NOT NULL COMMENT '会议室ID',
    `participant_name` VARCHAR(100) NOT NULL COMMENT '说话者名称',
    `content` TEXT NOT NULL COMMENT '转录内容',
    `start_time` DATETIME NOT NULL COMMENT '开始时间',
    `end_time` DATETIME DEFAULT NULL COMMENT '结束时间',
    `create_time` DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_room_id` (`room_id`),
    INDEX `idx_create_time` (`create_time`),
    FOREIGN KEY (`room_id`) REFERENCES `meeting_room`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='转录记录表';
