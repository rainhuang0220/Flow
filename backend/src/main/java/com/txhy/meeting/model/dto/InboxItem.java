package com.txhy.meeting.model.dto;

import java.time.LocalDateTime;

public record InboxItem(
        String kind,
        long id,
        String status,
        String username,
        String displayName,
        String roomId,
        String roomName,
        Boolean hasPassword,
        String joinPath,
        boolean enterable,
        LocalDateTime createdAt,
        Long scheduledAt
) {
}
