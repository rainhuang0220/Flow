package com.txhy.meeting.model.entity;

import lombok.Data;
import java.time.LocalDateTime;

@Data
public class MeetingRoomEntity {
    private Long id;
    private String roomId;
    private String roomName;
    private Long hostId;
    private String password;
    private Integer maxParticipants;
    private Integer isRecording;
    private Integer status;
    private LocalDateTime startTime;
    private LocalDateTime endTime;
    private LocalDateTime createTime;
    private LocalDateTime updateTime;
}
