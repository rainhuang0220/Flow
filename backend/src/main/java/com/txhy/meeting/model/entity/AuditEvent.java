package com.txhy.meeting.model.entity;

import lombok.Data;

import java.time.LocalDateTime;

@Data
public class AuditEvent {
    private Long id;
    private Long actorId;
    private String action;
    private String roomCode;
    private String detail;
    private LocalDateTime createdAt;
}
