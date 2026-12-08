package com.txhy.meeting.model.entity;

import lombok.Data;

import java.time.LocalDateTime;

@Data
public class DirectoryReplayEntity {
    private Long actorId;
    private String action;
    private String clientRequestId;
    private String roomCode;
    private LocalDateTime createdAt;
}
