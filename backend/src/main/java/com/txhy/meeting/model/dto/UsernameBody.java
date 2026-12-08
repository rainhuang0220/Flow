package com.txhy.meeting.model.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import lombok.Data;

@Data
public class UsernameBody {
    @NotBlank
    @Size(max = 50)
    private String username;
}
