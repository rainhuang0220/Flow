package com.txhy.meeting.model.dto;

import lombok.Data;

@Data
public class JoinView {
    private String joinToken;
    private String ticket;
    private Long participantId;
    private String displayName;
    private RoomView room;
}
