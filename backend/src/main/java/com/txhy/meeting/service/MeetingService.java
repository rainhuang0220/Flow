package com.txhy.meeting.service;

import com.txhy.meeting.mapper.MeetingRoomMapper;
import com.txhy.meeting.mapper.ParticipantMapper;
import com.txhy.meeting.model.dto.CreateRoomRequest;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.model.entity.ParticipantEntity;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

@Service
public class MeetingService {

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
        // 懒对账：创建超过 10 分钟仍无在线参会者 = 幽灵会议（掉线/关页未走 leave），
        // 读列表时顺带结案，保证"进行中"三个字永远属实
        LocalDateTime grace = LocalDateTime.now().minusMinutes(10);
        for (MeetingRoomEntity room : rooms) {
            if (room.getStatus() == 1
                    && room.getStartTime() != null
                    && room.getStartTime().isBefore(grace)
                    && participantMapper.countActiveByRoomId(room.getId()) == 0) {
                meetingRoomMapper.endMeeting(room.getId());
                room.setStatus(0);
            }
        }
        return rooms;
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
        // 最后一人离开即散会：房间空了自动结束，防"幽灵会议"（状态永远进行中）
        ParticipantEntity participant = participantMapper.findById(participantId);
        if (participant != null
                && participantMapper.countActiveByRoomId(participant.getRoomId()) == 0) {
            meetingRoomMapper.endMeeting(participant.getRoomId());
        }
    }

    private String generateRoomId() {
        return UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase();
    }
}
