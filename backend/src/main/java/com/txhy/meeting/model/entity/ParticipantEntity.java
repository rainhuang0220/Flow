package com.txhy.meeting.model.entity;

import lombok.Data;
import java.time.LocalDateTime;

@Data
public class ParticipantEntity {
    private Long id;
    private Long roomId;
    private Long userId;
    private String guestName;
    private String joinToken;
    private Integer isMuted;
    private Integer isScreenSharing;
    private LocalDateTime joinTime;
    private LocalDateTime leaveTime;
}
