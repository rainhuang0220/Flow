package com.txhy.meeting.model.dto;

import lombok.Data;

@Data
public class CreateRoomRequest {
    private String roomName;
    private String password;
    private Integer maxParticipants;
}
