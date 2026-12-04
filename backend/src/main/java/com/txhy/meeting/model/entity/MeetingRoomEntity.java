package com.txhy.meeting.model.entity;

import com.fasterxml.jackson.annotation.JsonIgnore;
import lombok.Data;
import java.time.LocalDateTime;

@Data
public class MeetingRoomEntity {
    private Long id;
    private String roomId;
    private String roomName;
    private Long hostId;
    @JsonIgnore
    private String password;
    private Integer maxParticipants;
    private Integer isRecording;
    private Integer status;
    private Long admitSeq;
    private LocalDateTime startTime;
    private LocalDateTime endTime;
    private LocalDateTime createTime;
    private LocalDateTime updateTime;
    /** 仅 API 出参使用（不映射数据库列）：true = 私密会议需密码加入。
     *  出参时 password 字段一律置空，不明文下发。 */
    private Boolean hasPassword;
}
