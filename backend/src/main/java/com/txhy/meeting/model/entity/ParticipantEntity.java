package com.txhy.meeting.model.entity;

import com.fasterxml.jackson.annotation.JsonIgnore;
import lombok.Data;
import java.time.LocalDateTime;

@Data
public class ParticipantEntity {
    private Long id;
    private Long roomId;
    private Long userId;
    private String guestName;
    @JsonIgnore
    private String joinToken;
    private String state;
    private Long connGen;
    private String sfuPeerId;
    private Integer isMuted;
    private Integer isScreenSharing;
    private Integer reconnectCount;
    private Integer joinLatencyMs;
    private LocalDateTime connectedAt;
    private LocalDateTime disconnectedAt;
    private LocalDateTime handRaisedAt;
    private LocalDateTime screenRequestedAt;
    private LocalDateTime joinTime;
    private LocalDateTime leaveTime;
}
