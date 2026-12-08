package com.txhy.meeting.model.entity;

import lombok.Data;

import java.time.LocalDateTime;

@Data
public class InvitationEntity {
    private Long id;
    private Long roomDbId;
    private String roomCode;
    private Long inviterId;
    private Long inviteeId;
    private String status;
    private String clientRequestId;
    private String activeSlot;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
