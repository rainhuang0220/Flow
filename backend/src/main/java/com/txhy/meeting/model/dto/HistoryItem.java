package com.txhy.meeting.model.dto;

import lombok.Data;

import java.time.LocalDateTime;

@Data
public class HistoryItem {
    private String roomId;
    private String roomName;
    private Integer status;
    private Long scheduledAt;
    private Long hostId;
    private boolean host;
    private int participantCount;
    private Long myDurationSeconds;
    private LocalDateTime startTime;
    private LocalDateTime endTime;
}
