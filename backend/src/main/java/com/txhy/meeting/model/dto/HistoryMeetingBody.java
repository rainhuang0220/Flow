package com.txhy.meeting.model.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Data;

import java.util.List;

@Data
public class HistoryMeetingBody {
    @NotBlank
    @Size(max = 32)
    private String sourceRoomId;

    @NotBlank
    @Size(max = 100)
    private String roomName;

    @Size(max = 72)
    private String password;

    @Min(2)
    @Max(50)
    private Integer maxParticipants;

    @NotEmpty
    @Size(max = 20)
    private List<@NotBlank @Size(max = 50) String> usernames;

    @NotBlank
    @Size(max = 64)
    @Pattern(regexp = "[A-Za-z0-9._-]{1,64}")
    private String clientRequestId;
}
