package com.txhy.meeting.model.entity;

import lombok.Data;

import java.time.LocalDateTime;

@Data
public class AdmissionTicket {
    private String jti;
    private Long roomDbId;
    private Long userId;
    private Long participantId;
    private LocalDateTime expiresAt;
    private LocalDateTime revokedAt;
    private LocalDateTime consumedAt;
}
