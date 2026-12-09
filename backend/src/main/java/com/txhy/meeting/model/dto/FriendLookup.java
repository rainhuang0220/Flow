package com.txhy.meeting.model.dto;

/**
 * A read of one user before a friend request is sent.
 * {@code status} is NONE when no friendship row exists. This read does not insert one.
 */
public record FriendLookup(
        Long friendshipId,
        String status,
        String username,
        String displayName,
        String direction
) {
}
