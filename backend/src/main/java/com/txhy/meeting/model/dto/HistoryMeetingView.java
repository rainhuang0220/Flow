package com.txhy.meeting.model.dto;

import java.util.List;

public record HistoryMeetingView(
        String roomId,
        String roomName,
        boolean hasPassword,
        String joinPath,
        boolean replayed,
        List<InvitationCard> invitations
) {
}
