package com.txhy.meeting.model.dto;

import lombok.AllArgsConstructor;
import lombok.Data;

import java.util.List;

@Data
@AllArgsConstructor
public class IceConfigView {
    private List<IceServerView> iceServers;
    private boolean turnEnabled;
    private long ttlSeconds;
}
