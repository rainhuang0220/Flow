package com.txhy.meeting.service;

import com.txhy.meeting.mapper.AuditMapper;
import com.txhy.meeting.model.entity.AuditEvent;
import org.springframework.stereotype.Service;

@Service
public class AuditService {
    private final AuditMapper auditMapper;

    public AuditService(AuditMapper auditMapper) {
        this.auditMapper = auditMapper;
    }

    public void record(Long actorId, String action, String roomCode, String detail) {
        AuditEvent event = new AuditEvent();
        event.setActorId(actorId);
        event.setAction(action);
        event.setRoomCode(roomCode);
        if (detail != null && detail.length() > 200) {
            detail = detail.substring(0, 200);
        }
        event.setDetail(detail);
        auditMapper.insert(event);
    }
}
