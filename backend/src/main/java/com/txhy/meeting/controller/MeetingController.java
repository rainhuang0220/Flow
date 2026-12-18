package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.*;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.MeetingQueryService;
import com.txhy.meeting.service.MeetingService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/meeting")
public class MeetingController {
    private final MeetingService meetingService;
    private final MeetingQueryService queryService;

    public MeetingController(MeetingService meetingService, MeetingQueryService queryService) {
        this.meetingService = meetingService;
        this.queryService = queryService;
    }

    @PostMapping("/create")
    public ResponseEntity<ApiResponse<RoomView>> create(@Valid @RequestBody CreateRoomRequest request) {
        RoomView room = meetingService.createRoom(request, CurrentUser.require().userId());
        return ResponseEntity.ok(ApiResponse.success(room));
    }

    @GetMapping("/room/{roomId}")
    public ResponseEntity<ApiResponse<RoomView>> getRoom(@PathVariable String roomId) {
        return ResponseEntity.ok(ApiResponse.success(meetingService.getRoom(roomId)));
    }

    @GetMapping("/mine")
    public ResponseEntity<ApiResponse<PageResult<HistoryItem>>> mine(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int size,
            @RequestParam(required = false) Integer status,
            @RequestParam(defaultValue = "desc") String sort) {
        return ResponseEntity.ok(ApiResponse.success(queryService.mine(CurrentUser.require().userId(), page, size, status, sort)));
    }

    @PostMapping("/join")
    public ResponseEntity<ApiResponse<JoinView>> join(@RequestBody Map<String, String> request, HttpServletRequest http) {
        JoinView view = meetingService.join(request.get("roomId"), request.get("password"), CurrentUser.require().userId(), http.getRemoteAddr());
        return ResponseEntity.ok(ApiResponse.success(view));
    }

    @PostMapping("/ticket")
    public ResponseEntity<ApiResponse<JoinView>> ticket(@RequestBody Map<String, String> request) {
        return ResponseEntity.ok(ApiResponse.success(meetingService.reissue(request.get("roomId"), CurrentUser.require().userId())));
    }

    @PostMapping("/leave")
    public ResponseEntity<ApiResponse<Void>> leave(@RequestBody Map<String, Long> request) {
        Long participantId = request.get("participantId");
        if (participantId == null) {
            return ResponseEntity.badRequest().body(ApiResponse.error(400, "参数不合法"));
        }
        meetingService.leave(participantId, CurrentUser.require().userId());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @PostMapping("/{roomId}/cancel-schedule")
    public ResponseEntity<ApiResponse<Void>> cancelScheduled(@PathVariable String roomId) {
        meetingService.cancelScheduled(roomId, CurrentUser.require().userId());
        return ResponseEntity.ok(ApiResponse.success(null));
    }

    @PostMapping("/end/{roomId}")
    public ResponseEntity<ApiResponse<EndView>> end(@PathVariable String roomId) {
        return ResponseEntity.ok(ApiResponse.success("会议已结束", meetingService.end(roomId, CurrentUser.require().userId())));
    }

    @GetMapping("/participants/{roomId}")
    public ResponseEntity<ApiResponse<List<ParticipantView>>> participants(@PathVariable String roomId) {
        return ResponseEntity.ok(ApiResponse.success(queryService.participants(roomId, CurrentUser.require().userId())));
    }

    @GetMapping("/{roomId}/stats")
    public ResponseEntity<ApiResponse<RoomStatsView>> stats(@PathVariable String roomId) {
        return ResponseEntity.ok(ApiResponse.success(queryService.stats(roomId, CurrentUser.require().userId())));
    }
}
