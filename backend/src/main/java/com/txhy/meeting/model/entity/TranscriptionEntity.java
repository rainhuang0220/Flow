package com.txhy.meeting.model.entity;

import lombok.Data;
import java.time.LocalDateTime;

@Data
public class TranscriptionEntity {
    private Long id;
    private Long roomId;
    private String participantName;
    private String content;
    private LocalDateTime startTime;
    private LocalDateTime endTime;
    private LocalDateTime createTime;
}
