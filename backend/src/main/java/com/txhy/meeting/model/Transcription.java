package com.txhy.meeting.model;

import lombok.Data;
import java.time.LocalDateTime;

@Data
public class Transcription {
    private Long id;
    private Long roomId;
    private String participantName;
    private String content;
    private LocalDateTime startTime;
    private LocalDateTime endTime;
    private LocalDateTime createTime;
}
