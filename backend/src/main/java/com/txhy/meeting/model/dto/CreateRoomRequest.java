package com.txhy.meeting.model.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Data;

@Data
public class CreateRoomRequest {
    @NotBlank
    @Size(max = 100)
    private String roomName;

    @Size(max = 72)
    private String password;

    /** Config ceiling, 2–50. Open rooms are refused above the verified cap of 20. */
    @Min(2)
    @Max(50)
    private Integer maxParticipants;

    /** Omitted means open, the meeting that exists today. hosted is the lectern. */
    @Pattern(regexp = "open|hosted")
    private String mode;

    /** UTC epoch milliseconds. Omitted for an immediate meeting. */
    @Max(253402300799999L)
    private Long scheduledAt;
    private boolean waitingRoom;
}
