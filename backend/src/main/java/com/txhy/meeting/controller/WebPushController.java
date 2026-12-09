package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.WebPushInvitations;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/push")
public class WebPushController {
    private final WebPushInvitations push;

    public WebPushController(WebPushInvitations push) {
        this.push = push;
    }

    @GetMapping("/config")
    public ApiResponse<Map<String, String>> config() {
        CurrentUser.require();
        return ApiResponse.success(Map.of("publicKey", push.publicKey()));
    }

    @PutMapping("/subscription")
    public ApiResponse<Boolean> subscribe(@Valid @RequestBody Subscription body) {
        push.subscribe(CurrentUser.require().userId(), body.endpoint(), body.p256dh(), body.auth());
        return ApiResponse.success(true);
    }

    @DeleteMapping("/subscription")
    public ApiResponse<Boolean> unsubscribe(@Valid @RequestBody Endpoint body) {
        push.unsubscribe(CurrentUser.require().userId(), body.endpoint());
        return ApiResponse.success(true);
    }

    public record Subscription(
            @NotBlank @Size(max = 2048) String endpoint,
            @NotBlank @Size(max = 87) String p256dh,
            @NotBlank @Size(max = 22) String auth) {}

    public record Endpoint(@NotBlank @Size(max = 2048) String endpoint) {}
}
