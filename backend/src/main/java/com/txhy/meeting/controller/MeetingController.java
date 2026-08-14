package com.txhy.meeting.controller;

import com.txhy.meeting.config.JwtConfig;
import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.CreateRoomRequest;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.model.entity.ParticipantEntity;
import com.txhy.meeting.model.entity.UserEntity;
import com.txhy.meeting.service.AuthService;
import com.txhy.meeting.service.MeetingService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/meeting")
public class MeetingController {

    @Autowired
    private MeetingService meetingService;

    @Autowired
    private AuthService authService;

    @Autowired
    private JwtConfig jwtConfig;

    @PostMapping("/create")
    public ApiResponse<MeetingRoomEntity> createRoom(@RequestBody CreateRoomRequest request, HttpServletRequest httpRequest) {
        String token = getTokenFromRequest(httpRequest);
        if (token == null || !jwtConfig.validateToken(token)) {
            return ApiResponse.error(401, "请先登录");
        }
        Long userId = jwtConfig.getUserIdFromToken(token);
        MeetingRoomEntity room = meetingService.createRoom(request, userId);
        return ApiResponse.success(maskPassword(room));
    }

    @GetMapping("/room/{roomId}")
    public ApiResponse<MeetingRoomEntity> getRoom(@PathVariable String roomId) {
        MeetingRoomEntity room = meetingService.getRoomByRoomId(roomId);
        if (room == null) {
            return ApiResponse.error(404, "会议室不存在");
        }
        return ApiResponse.success(maskPassword(room));
    }

    @GetMapping("/recent")
    public ApiResponse<List<MeetingRoomEntity>> getRecentRooms() {
        List<MeetingRoomEntity> rooms = meetingService.getRecentRooms();
        return ApiResponse.success(rooms);
    }

    @PostMapping("/join")
    public ApiResponse<Map<String, Object>> joinRoom(@RequestBody Map<String, String> request, HttpServletRequest httpRequest) {
        String roomId = request.get("roomId");
        MeetingRoomEntity room = meetingService.getRoomByRoomId(roomId);
        if (room == null) {
            return ApiResponse.error(404, "会议室不存在");
        }

        String token = getTokenFromRequest(httpRequest);
        Long userId = null;
        String guestName = null;

        if (token != null && jwtConfig.validateToken(token)) {
            userId = jwtConfig.getUserIdFromToken(token);
        } else {
            guestName = request.get("guestName");
            if (guestName == null || guestName.isEmpty()) {
                guestName = "游客" + System.currentTimeMillis() % 10000;
            }
        }

        // 私密会议门禁：房间设了密码就必须带对密码才能进；主持人本人免密（行业惯例，同 Zoom）
        String roomPassword = room.getPassword();
        boolean isHost = userId != null && room.getHostId().equals(userId);
        if (!isHost && roomPassword != null && !roomPassword.isBlank()) {
            String provided = request.get("password");
            if (provided == null || provided.isBlank()) {
                return ApiResponse.error(403, "这是私密会议，请输入密码");
            }
            if (!provided.equals(roomPassword)) {
                return ApiResponse.error(403, "会议密码错误");
            }
        }

        int currentCount = meetingService.getActiveParticipantCount(room.getId());
        if (currentCount >= room.getMaxParticipants()) {
            return ApiResponse.error(400, "会议室人数已满");
        }

        String joinToken = meetingService.generateJoinToken(room.getId(), userId, guestName);

        ParticipantEntity participant = meetingService.getParticipantByToken(joinToken);
        UserEntity user = userId != null ? authService.getUserById(userId) : null;
        String displayName = user != null ? user.getDisplayName() : guestName;

        Map<String, Object> result = Map.of(
                "joinToken", joinToken,
                "participantId", participant.getId(),
                "displayName", displayName,
                "room", maskPassword(room)
        );
        return ApiResponse.success(result);
    }

    @PostMapping("/leave")
    public ApiResponse<Void> leaveMeeting(@RequestBody Map<String, Long> request) {
        Long participantId = request.get("participantId");
        if (participantId != null) {
            meetingService.leaveMeeting(participantId);
        }
        return ApiResponse.success(null);
    }

    @PostMapping("/end/{roomId}")
    public ApiResponse<Void> endMeeting(@PathVariable String roomId, HttpServletRequest httpRequest) {
        String token = getTokenFromRequest(httpRequest);
        if (token == null || !jwtConfig.validateToken(token)) {
            return ApiResponse.error(401, "请先登录");
        }

        MeetingRoomEntity room = meetingService.getRoomByRoomId(roomId);
        if (room == null) {
            return ApiResponse.error(404, "会议室不存在");
        }

        Long userId = jwtConfig.getUserIdFromToken(token);
        if (!room.getHostId().equals(userId)) {
            return ApiResponse.error(403, "只有主持人可以结束会议");
        }

        meetingService.endMeeting(room.getId());
        return ApiResponse.success("会议已结束", null);
    }

    @GetMapping("/participants/{roomId}")
    public ApiResponse<List<ParticipantEntity>> getParticipants(@PathVariable Long roomId) {
        List<ParticipantEntity> participants = meetingService.getActiveParticipants(roomId);
        return ApiResponse.success(participants);
    }

    private String getTokenFromRequest(HttpServletRequest request) {
        String token = request.getHeader("Authorization");
        if (token != null && token.startsWith("Bearer ")) {
            return token.substring(7);
        }
        return null;
    }

    /** 出参掩码：password 永不随 JSON 下发，只告诉前端"要不要密码" */
    private MeetingRoomEntity maskPassword(MeetingRoomEntity room) {
        if (room != null) {
            room.setHasPassword(room.getPassword() != null && !room.getPassword().isBlank());
            room.setPassword(null);
        }
        return room;
    }
}
