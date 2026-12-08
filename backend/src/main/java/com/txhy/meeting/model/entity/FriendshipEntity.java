package com.txhy.meeting.model.entity;

import lombok.Data;

import java.time.LocalDateTime;

@Data
public class FriendshipEntity {
    private Long id;
    private Long userLow;
    private Long userHigh;
    private Long requesterId;
    private String status;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
