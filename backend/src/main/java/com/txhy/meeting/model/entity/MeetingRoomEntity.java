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
    private Long scheduledAt;
    private boolean waitingRoom;
    private boolean roomLocked;
    private boolean interactionPaused;
    private boolean guestEnabled;
    private Long cohostPid;
    private Long admitSeq;
    /** open keeps today's meeting. hosted allows one floor and one screen grant. */
    private String meetingMode;
    private Long modeGen;
    private String publicPopupStyle;
    private Long publicPopupGen;
    private Long floorPid;
    private Long floorGen;
    private Long screenPid;
    private Long screenGen;
    private LocalDateTime startTime;
    private LocalDateTime endTime;
    private LocalDateTime createTime;
    private LocalDateTime updateTime;
    /** 仅 API 出参使用（不映射数据库列）：true = 私密会议需密码加入。
     *  出参时 password 字段一律置空，不明文下发。 */
    private Boolean hasPassword;
}
