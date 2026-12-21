package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.DeviceSessions;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.bind.annotation.*;

@RestController
@ConditionalOnProperty(name = "flow.devices.enabled", matchIfMissing = true)
public class DeviceController {
    private final DeviceSessions sessions;

    public DeviceController(DeviceSessions sessions) {
        this.sessions = sessions;
    }

    @PostMapping("/api/meeting/devices/v1/{action}")
    public ApiResponse<DeviceSessions.Reply> exchange(@PathVariable String action, @RequestBody DeviceSessions.Request req) {
        var user = CurrentUser.require();
        if ("GUEST".equals(user.role())) throw new ApiException(403, "访客不支持多端参会");
        return ApiResponse.success(sessions.exchange(user.userId(), action, req));
    }
}
