package com.txhy.meeting.model.dto;

import lombok.Data;

import java.util.List;

@Data
public class RoomStatsView {
    private String roomId;
    private int participantCount;
    private int activeCount;
    private int reconnects;
    private Integer meanJoinLatencyMs;
    private List<ParticipantView> participants;
    private Object media;
    private String mediaNote;
}
