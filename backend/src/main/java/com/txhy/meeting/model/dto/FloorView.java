package com.txhy.meeting.model.dto;

import lombok.Data;

import java.time.LocalDateTime;
import java.util.List;

/** Authoritative floor and screen snapshot. A grant is not a microphone or a capture. */
@Data
public class FloorView {
    private boolean interactionPaused;
    private String mode;
    private long modeGen;
    private String publicPopupStyle;
    private long publicPopupGen;
    private Long floorParticipantId;
    private long floorGen;
    private Long screenParticipantId;
    private long screenGen;
    private List<Hand> hands;
    private List<ScreenRequest> screenRequests;
    private You you;
    /** True when no grant row for this room is still waiting on the SFU. */
    private boolean mediaApplied;

    @Data
    public static class Hand {
        private long participantId;
        private long userId;
        private String displayName;
        private LocalDateTime raisedAt;
    }

    @Data
    public static class ScreenRequest {
        private long participantId;
        private long userId;
        private String displayName;
        private LocalDateTime requestedAt;
    }

    @Data
    public static class You {
        private Long participantId;
        private boolean host;
        private boolean handRaised;
        private boolean screenRequested;
        private boolean holdsFloor;
        private boolean holdsScreen;
    }
}
