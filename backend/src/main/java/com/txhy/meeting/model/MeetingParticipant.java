package com.txhy.meeting.model;

import lombok.Data;
import java.time.LocalDateTime;

@Data
public class MeetingParticipant {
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
