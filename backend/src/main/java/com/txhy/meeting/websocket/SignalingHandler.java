package com.txhy.meeting.websocket;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.txhy.meeting.model.dto.RoomView;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.service.MeetingService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.io.IOException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

@Component
@ConditionalOnProperty(name = "flow.legacy-signaling.enabled", havingValue = "true")
public class SignalingHandler extends TextWebSocketHandler {

    @Autowired
    private MeetingService meetingService;

    private final ObjectMapper objectMapper = new ObjectMapper();

    // roomId -> WebSocket sessions
    private final Map<String, Map<String, WebSocketSession>> rooms = new ConcurrentHashMap<>();
    // sessionId -> userInfo
    private final Map<String, Map<String, Object>> sessions = new ConcurrentHashMap<>();

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws Exception {
        System.out.println("WebSocket connected: " + session.getId());
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) throws Exception {
        Map<String, Object> data = objectMapper.readValue(message.getPayload(), Map.class);
        String type = (String) data.get("type");

        switch (type) {
            case "join":
                handleJoin(session, data);
                break;
            case "leave":
                handleLeave(session);
                break;
            case "offer":
            case "answer":
            case "ice-candidate":
                handleSignaling(session, data);
                break;
            case "mute":
            case "unmute":
            case "screen-share-start":
            case "screen-share-stop":
                handleMediaState(session, data);
                break;
        }
    }

    private void handleJoin(WebSocketSession session, Map<String, Object> data) {
        String roomId = (String) data.get("roomId");
        String token = (String) data.get("token");
        String displayName = (String) data.get("displayName");

        RoomView room;
        try {
            room = meetingService.getRoom(roomId);
        } catch (ApiException ex) {
            sendError(session, ex.getMessage());
            return;
        }
        if (room.getStatus() == null || room.getStatus() != 1) {
            sendError(session, "会议室不存在或已结束");
            return;
        }

        rooms.computeIfAbsent(roomId, k -> new ConcurrentHashMap<>());
        rooms.get(roomId).put(session.getId(), session);

        sessions.put(session.getId(), Map.of(
                "roomId", roomId,
                "token", token,
                "displayName", displayName
        ));

        sendToRoom(roomId, Map.of(
                "type", "user-joined",
                "userId", session.getId(),
                "displayName", displayName
        ), session.getId());

        sendToSession(session, Map.of(
                "type", "room-info",
                "roomId", roomId,
                "users", rooms.get(roomId).keySet().stream()
                        .filter(id -> !id.equals(session.getId()))
                        .map(id -> Map.of(
                                "userId", id,
                                "displayName", sessions.get(id).get("displayName")
                        ))
                        .toList()
        ));
    }

    private void handleLeave(WebSocketSession session) {
        handleLeaveSession(session);
    }

    private void handleSignaling(WebSocketSession session, Map<String, Object> data) {
        Map<String, Object> userInfo = sessions.get(session.getId());
        if (userInfo == null) return;

        String roomId = (String) userInfo.get("roomId");
        String targetUserId = (String) data.get("targetUserId");

        Map<String, Object> message = new ConcurrentHashMap<>(data);
        message.put("fromUserId", session.getId());
        message.put("fromDisplayName", userInfo.get("displayName"));

        if (targetUserId != null) {
            WebSocketSession targetSession = rooms.get(roomId).get(targetUserId);
            if (targetSession != null) {
                sendToSession(targetSession, message);
            }
        } else {
            sendToRoom(roomId, message, session.getId());
        }
    }

    private void handleMediaState(WebSocketSession session, Map<String, Object> data) {
        Map<String, Object> userInfo = sessions.get(session.getId());
        if (userInfo == null) return;

        String roomId = (String) userInfo.get("roomId");
        String type = (String) data.get("type");

        Map<String, Object> message = Map.of(
                "type", type,
                "userId", session.getId(),
                "displayName", userInfo.get("displayName")
        );

        sendToRoom(roomId, message, null);
    }

    private void handleLeaveSession(WebSocketSession session) {
        Map<String, Object> userInfo = sessions.remove(session.getId());
        if (userInfo == null) return;

        String roomId = (String) userInfo.get("roomId");
        Map<String, WebSocketSession> room = rooms.get(roomId);
        if (room != null) {
            room.remove(session.getId());
            if (room.isEmpty()) {
                rooms.remove(roomId);
            }
        }

        sendToRoom(roomId, Map.of(
                "type", "user-left",
                "userId", session.getId(),
                "displayName", userInfo.get("displayName")
        ), null);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) throws Exception {
        handleLeaveSession(session);
        System.out.println("WebSocket disconnected: " + session.getId());
    }

    private void sendToSession(WebSocketSession session, Map<String, Object> message) {
        try {
            synchronized (session) {
                if (session.isOpen()) {
                    session.sendMessage(new TextMessage(objectMapper.writeValueAsString(message)));
                }
            }
        } catch (IOException e) {
            System.err.println("Error sending message: " + e.getMessage());
        }
    }

    private void sendToRoom(String roomId, Map<String, Object> message, String excludeSessionId) {
        Map<String, WebSocketSession> room = rooms.get(roomId);
        if (room == null) return;

        room.values().forEach(s -> {
            if (!s.getId().equals(excludeSessionId)) {
                sendToSession(s, message);
            }
        });
    }

    private void sendError(WebSocketSession session, String error) {
        sendToSession(session, Map.of("type", "error", "message", error));
    }
}
