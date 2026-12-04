package com.txhy.meeting.model.dto;

import lombok.Data;

import java.time.LocalDateTime;

@Data
public class ParticipantView {
    private Long id;
    private Long userId;
    private String displayName;
    private String state;
    private Integer reconnectCount;
    private Integer joinLatencyMs;
    private Long durationSeconds;
    private LocalDateTime joinTime;
    private LocalDateTime leaveTime;
}
