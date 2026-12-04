package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.AuditEvent;
import org.apache.ibatis.annotations.*;

import java.util.List;

@Mapper
public interface AuditMapper {

    @Insert("INSERT INTO audit_event(actor_id, action, room_code, detail) VALUES(#{actorId}, #{action}, #{roomCode}, #{detail})")
    int insert(AuditEvent event);

    @Select("SELECT COUNT(*) FROM audit_event")
    long count();

    @Select("SELECT * FROM audit_event ORDER BY id DESC LIMIT #{limit} OFFSET #{offset}")
    List<AuditEvent> page(@Param("limit") int limit, @Param("offset") int offset);
}
