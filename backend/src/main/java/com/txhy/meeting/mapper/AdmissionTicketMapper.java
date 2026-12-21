package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.AdmissionTicket;
import org.apache.ibatis.annotations.*;

@Mapper
public interface AdmissionTicketMapper {
    @Select("SELECT EXISTS (SELECT 1 FROM admission_ticket WHERE participant_id = #{pid} AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > NOW())")
    boolean hasOpen(@Param("pid") long pid);


    @Select("SELECT * FROM admission_ticket WHERE jti = #{jti} FOR UPDATE")
    AdmissionTicket lock(@Param("jti") String jti);

    @Insert("""
            INSERT INTO admission_ticket(jti, room_db_id, user_id, participant_id, expires_at)
            VALUES(#{jti}, #{roomDbId}, #{userId}, #{participantId}, #{expiresAt})
            """)
    int insert(AdmissionTicket ticket);

    @Update("UPDATE admission_ticket SET revoked_at = NOW() WHERE participant_id = #{participantId} AND consumed_at IS NULL AND revoked_at IS NULL")
    int revokeOpen(@Param("participantId") Long participantId);

    @Update("UPDATE admission_ticket SET revoked_at = NOW() WHERE room_db_id = #{roomDbId} AND revoked_at IS NULL")
    int revokeRoom(@Param("roomDbId") Long roomDbId);

    @Update("UPDATE admission_ticket SET consumed_at = NOW() WHERE jti = #{jti} AND consumed_at IS NULL AND revoked_at IS NULL")
    int consume(@Param("jti") String jti);
}
