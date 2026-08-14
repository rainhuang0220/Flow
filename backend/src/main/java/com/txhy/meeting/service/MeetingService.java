package com.txhy.meeting.service;

import com.txhy.meeting.mapper.MeetingRoomMapper;
import com.txhy.meeting.mapper.ParticipantMapper;
import com.txhy.meeting.model.dto.CreateRoomRequest;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.model.entity.ParticipantEntity;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Service
public class MeetingService {

    @Value("${sfu.base-url:http://localhost:7100}")
    private String sfuBaseUrl;

    @Autowired
    private MeetingRoomMapper meetingRoomMapper;

    @Autowired
    private ParticipantMapper participantMapper;

    public MeetingRoomEntity createRoom(CreateRoomRequest request, Long hostId) {
        MeetingRoomEntity room = new MeetingRoomEntity();
        room.setRoomId(generateRoomId());
        room.setRoomName(request.getRoomName());
        room.setHostId(hostId);
        room.setPassword(request.getPassword());
        room.setMaxParticipants(request.getMaxParticipants() != null ? request.getMaxParticipants() : 50);
        room.setIsRecording(0);
        room.setStatus(1);
        meetingRoomMapper.insert(room);
        return room;
    }

    public MeetingRoomEntity getRoomByRoomId(String roomId) {
        return meetingRoomMapper.findByRoomId(roomId);
    }

    public MeetingRoomEntity getRoomById(Long id) {
        return meetingRoomMapper.findById(id);
    }

    public List<MeetingRoomEntity> getRecentRooms() {
        List<MeetingRoomEntity> rooms = meetingRoomMapper.findRecent();
        // 懒对账，两道闸（创建超 10 分钟的房才参与，防"刚创建还没人进"被误杀）：
        // 1) 零在线参会者 → 直接结案；
        // 2) 有悬挂参会者（崩溃/强杀没走 leave）→ 问 SFU 这房是否真活着，死了就收尸结案。
        // SFU 不可达时宁可不对账，绝不错杀活会。
        LocalDateTime grace = LocalDateTime.now().minusMinutes(10);
        Set<String> liveRoomIds = null; // 懒加载：只有遇到悬挂房间才问 SFU
        for (MeetingRoomEntity room : rooms) {
            if (room.getStatus() != 1
                    || room.getStartTime() == null
                    || !room.getStartTime().isBefore(grace)) {
                continue;
            }
            if (participantMapper.countActiveByRoomId(room.getId()) == 0) {
                meetingRoomMapper.endMeeting(room.getId());
                room.setStatus(0);
                continue;
            }
            if (liveRoomIds == null) {
                liveRoomIds = fetchLiveRoomIds();
            }
            if (liveRoomIds != null && !liveRoomIds.contains(room.getRoomId())) {
                participantMapper.leaveAllByRoomId(room.getId());
                meetingRoomMapper.endMeeting(room.getId());
                room.setStatus(0);
            }
        }
        return rooms;
    }

    /** 拉 SFU 当前活着的房间 ID 集合；SFU 不可达返回 null（放弃本轮对账） */
    private Set<String> fetchLiveRoomIds() {
        try {
            HttpClient client = HttpClient.newBuilder()
                    .connectTimeout(Duration.ofMillis(800))
                    .build();
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(sfuBaseUrl + "/api/rooms"))
                    .timeout(Duration.ofMillis(800))
                    .build();
            String body = client.send(req, HttpResponse.BodyHandlers.ofString()).body();
            Set<String> ids = new HashSet<>();
            Matcher m = Pattern.compile("\"id\"\\s*:\\s*\"([^\"]+)\"").matcher(body);
            while (m.find()) {
                ids.add(m.group(1));
            }
            return ids;
        } catch (Exception e) {
            return null;
        }
    }

    public void endMeeting(Long roomId) {
        meetingRoomMapper.endMeeting(roomId);
    }

    public void updateRecordingStatus(Long roomId, boolean isRecording) {
        meetingRoomMapper.updateRecordingStatus(roomId, isRecording ? 1 : 0);
    }

    public String generateJoinToken(Long roomId, Long userId, String guestName) {
        String token = UUID.randomUUID().toString().replace("-", "");
        ParticipantEntity participant = new ParticipantEntity();
        participant.setRoomId(roomId);
        participant.setUserId(userId);
        participant.setGuestName(guestName);
        participant.setJoinToken(token);
        participant.setIsMuted(0);
        participant.setIsScreenSharing(0);
        participantMapper.insert(participant);
        return token;
    }

    public ParticipantEntity getParticipantByToken(String token) {
        return participantMapper.findByJoinToken(token);
    }

    public List<ParticipantEntity> getActiveParticipants(Long roomId) {
        return participantMapper.findActiveByRoomId(roomId);
    }

    public int getActiveParticipantCount(Long roomId) {
        return participantMapper.countActiveByRoomId(roomId);
    }

    public void leaveMeeting(Long participantId) {
        participantMapper.leaveMeeting(participantId);
        ParticipantEntity participant = participantMapper.findById(participantId);
        if (participant == null) {
            return;
        }
        Long roomDbId = participant.getRoomId();
        // 最后一人离开即散会：房间空了自动结束，防"幽灵会议"（状态永远进行中）
        if (participantMapper.countActiveByRoomId(roomDbId) == 0) {
            meetingRoomMapper.endMeeting(roomDbId);
            return;
        }
        // 主持人顺延：主持人只是离开（未点"结束会议"）→ 最早加入的在会者接任
        MeetingRoomEntity room = meetingRoomMapper.findById(roomDbId);
        if (room != null
                && room.getStatus() == 1
                && participant.getUserId() != null
                && room.getHostId().equals(participant.getUserId())) {
            ParticipantEntity successor = participantMapper.findOldestActiveByRoomId(roomDbId);
            if (successor != null) {
                meetingRoomMapper.updateHost(roomDbId, successor.getUserId());
            }
        }
    }

    private String generateRoomId() {
        // 9 位数字房号（UI 三段分组显示：123 456 789）；撞号重摇
        String id;
        do {
            id = String.format("%09d", ThreadLocalRandom.current().nextInt(1_000_000_000));
        } while (meetingRoomMapper.findByRoomId(id) != null);
        return id;
    }
}
