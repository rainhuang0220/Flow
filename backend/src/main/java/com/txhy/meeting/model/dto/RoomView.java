package com.txhy.meeting.model.dto;

import com.txhy.meeting.model.entity.MeetingRoomEntity;
import lombok.Data;

import java.time.LocalDateTime;

@Data
public class RoomView {
    private Long id;
    private String roomId;
    private String roomName;
    private Long hostId;
    private Integer maxParticipants;
    private Integer isRecording;
    private Integer status;
    private Long scheduledAt;
    /** open or hosted. Absent on an old client is ignored. */
    private String mode;
    private Boolean hasPassword;
    private LocalDateTime startTime;
    private LocalDateTime endTime;

    public static RoomView from(MeetingRoomEntity room) {
        RoomView view = new RoomView();
        view.id = room.getId();
        view.roomId = room.getRoomId();
        view.roomName = room.getRoomName();
        view.hostId = room.getHostId();
        view.maxParticipants = room.getMaxParticipants();
        view.isRecording = room.getIsRecording();
        view.status = room.getStatus();
        view.scheduledAt = room.getScheduledAt();
        view.mode = room.getMeetingMode() == null ? "open" : room.getMeetingMode();
        view.hasPassword = room.getPassword() != null && !room.getPassword().isBlank();
        view.startTime = room.getStartTime();
        view.endTime = room.getEndTime();
        return view;
    }
}
