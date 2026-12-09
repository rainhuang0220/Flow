package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.FloorView;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.FloorService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequestMapping("/api/meeting")
public class FloorController {
    private final FloorService floor;

    public FloorController(FloorService floor) {
        this.floor = floor;
    }

    @GetMapping("/{roomId}/floor")
    public ResponseEntity<ApiResponse<FloorView>> read(@PathVariable String roomId) {
        return ok(floor.read(roomId, CurrentUser.require().userId()));
    }

    @PostMapping("/{roomId}/public-popup-style")
    public ResponseEntity<ApiResponse<FloorView>> setPublicPopupStyle(@PathVariable String roomId,
                                                                      @RequestBody Map<String, Object> body) {
        Object style = body == null ? null : body.get("style");
        if (!(style instanceof String text)) {
            throw new ApiException(400, "参数不合法");
        }
        return ok(floor.setPublicPopupStyle(roomId, CurrentUser.require().userId(), text));
    }

    @PostMapping("/{roomId}/mode")
    public ResponseEntity<ApiResponse<FloorView>> switchMode(@PathVariable String roomId,
                                                             @RequestBody Map<String, Object> body) {
        Object mode = body == null ? null : body.get("mode");
        if (!(mode instanceof String text)) {
            throw new ApiException(400, "参数不合法");
        }
        return ok(floor.switchMode(roomId, CurrentUser.require().userId(), text,
                optionalKey(body, "floorParticipantId"), optionalKey(body, "screenParticipantId")));
    }

    @PostMapping("/{roomId}/floor/hand")
    public ResponseEntity<ApiResponse<FloorView>> raise(@PathVariable String roomId) {
        return ok(floor.raiseHand(roomId, CurrentUser.require().userId()));
    }

    @PostMapping("/{roomId}/floor/hand/cancel")
    public ResponseEntity<ApiResponse<FloorView>> cancelHand(@PathVariable String roomId) {
        return ok(floor.cancelHand(roomId, CurrentUser.require().userId()));
    }

    @PostMapping("/{roomId}/floor/grant")
    public ResponseEntity<ApiResponse<FloorView>> grantFloor(@PathVariable String roomId, @RequestBody Map<String, Object> body) {
        return ok(floor.grantFloor(roomId, CurrentUser.require().userId(), requiredId(body)));
    }

    @PostMapping("/{roomId}/floor/deny")
    public ResponseEntity<ApiResponse<FloorView>> denyFloor(@PathVariable String roomId, @RequestBody Map<String, Object> body) {
        return ok(floor.denyFloor(roomId, CurrentUser.require().userId(), requiredId(body)));
    }

    @PostMapping("/{roomId}/floor/revoke")
    public ResponseEntity<ApiResponse<FloorView>> revokeFloor(@PathVariable String roomId) {
        return ok(floor.revokeFloor(roomId, CurrentUser.require().userId()));
    }

    @PostMapping("/{roomId}/floor/yield")
    public ResponseEntity<ApiResponse<FloorView>> yieldFloor(@PathVariable String roomId,
                                                             @RequestBody(required = false) Map<String, Object> body) {
        return ok(floor.yieldFloor(roomId, CurrentUser.require().userId(), optionalId(body)));
    }

    @PostMapping("/{roomId}/screen/request")
    public ResponseEntity<ApiResponse<FloorView>> requestScreen(@PathVariable String roomId) {
        return ok(floor.requestScreen(roomId, CurrentUser.require().userId()));
    }

    @PostMapping("/{roomId}/screen/request/cancel")
    public ResponseEntity<ApiResponse<FloorView>> cancelScreen(@PathVariable String roomId) {
        return ok(floor.cancelScreenRequest(roomId, CurrentUser.require().userId()));
    }

    @PostMapping("/{roomId}/screen/grant")
    public ResponseEntity<ApiResponse<FloorView>> grantScreen(@PathVariable String roomId, @RequestBody Map<String, Object> body) {
        return ok(floor.grantScreen(roomId, CurrentUser.require().userId(), requiredId(body)));
    }

    @PostMapping("/{roomId}/screen/deny")
    public ResponseEntity<ApiResponse<FloorView>> denyScreen(@PathVariable String roomId, @RequestBody Map<String, Object> body) {
        return ok(floor.denyScreen(roomId, CurrentUser.require().userId(), requiredId(body)));
    }

    @PostMapping("/{roomId}/screen/revoke")
    public ResponseEntity<ApiResponse<FloorView>> revokeScreen(@PathVariable String roomId) {
        return ok(floor.revokeScreen(roomId, CurrentUser.require().userId()));
    }

    @PostMapping("/{roomId}/screen/yield")
    public ResponseEntity<ApiResponse<FloorView>> yieldScreen(@PathVariable String roomId,
                                                              @RequestBody(required = false) Map<String, Object> body) {
        return ok(floor.yieldScreen(roomId, CurrentUser.require().userId(), optionalId(body)));
    }

    private static ResponseEntity<ApiResponse<FloorView>> ok(FloorView view) {
        return ResponseEntity.ok(ApiResponse.success(view));
    }

    private static long requiredId(Map<String, Object> body) {
        Long id = optionalId(body);
        if (id == null) {
            throw new ApiException(400, "参数不合法");
        }
        return id;
    }

    private static Long optionalId(Map<String, Object> body) {
        return optionalKey(body, "participantId");
    }

    private static Long optionalKey(Map<String, Object> body, String key) {
        if (body == null || !body.containsKey(key) || body.get(key) == null) {
            return null;
        }
        Object value = body.get(key);
        if (value instanceof Integer || value instanceof Long || value instanceof Short) {
            return ((Number) value).longValue();
        }
        throw new ApiException(400, "参数不合法");
    }
}
