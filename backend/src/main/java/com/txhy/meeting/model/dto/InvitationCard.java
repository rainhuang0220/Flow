package com.txhy.meeting.model.dto;

import java.time.LocalDateTime;

public record InvitationCard(
        long id,
        String status,
        boolean enterable,
        String roomId,
        String roomName,
        boolean hasPassword,
        String joinPath,
        String inviterUsername,
        String inviteeUsername,
        String clientRequestId,
        LocalDateTime createdAt,
        Long scheduledAt
) {
}
