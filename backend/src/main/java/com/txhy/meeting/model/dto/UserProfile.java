package com.txhy.meeting.model.dto;

import lombok.Data;

@Data
public class UserProfile {
    private Long id;
    private String username;
    private String displayName;
    private String role;
    private Integer status;
}
