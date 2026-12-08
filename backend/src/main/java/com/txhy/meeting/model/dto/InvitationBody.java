package com.txhy.meeting.model.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Data;

@Data
public class InvitationBody {
    @NotBlank
    @Size(max = 32)
    private String roomId;

    @NotBlank
    @Size(max = 50)
    private String username;

    @NotBlank
    @Size(max = 64)
    @Pattern(regexp = "[A-Za-z0-9._-]{1,64}")
    private String clientRequestId;
}
