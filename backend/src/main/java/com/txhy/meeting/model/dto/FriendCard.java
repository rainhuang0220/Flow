package com.txhy.meeting.model.dto;

public record FriendCard(
        long friendshipId,
        String status,
        String username,
        String displayName,
        String direction
) {
}
