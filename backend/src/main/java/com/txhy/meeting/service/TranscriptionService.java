package com.txhy.meeting.service;

import com.txhy.meeting.mapper.TranscriptionMapper;
import com.txhy.meeting.model.entity.TranscriptionEntity;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.List;

@Service
public class TranscriptionService {

    @Autowired
    private TranscriptionMapper transcriptionMapper;

    public TranscriptionEntity addTranscription(Long roomId, String participantName, String content) {
        TranscriptionEntity transcription = new TranscriptionEntity();
        transcription.setRoomId(roomId);
        transcription.setParticipantName(participantName);
        transcription.setContent(content);
        transcription.setStartTime(LocalDateTime.now());
        transcription.setEndTime(LocalDateTime.now());
        transcriptionMapper.insert(transcription);
        return transcription;
    }

    public List<TranscriptionEntity> getTranscriptions(Long roomId) {
        return transcriptionMapper.findByRoomId(roomId);
    }
}
