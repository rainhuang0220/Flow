package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.InvitationEntity;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;
import java.util.List;

@Mapper
public interface InvitationMapper {
    String OPEN_INVITES = """
            FROM meeting_invitation i
            JOIN meeting_room r ON r.id = i.room_db_id AND r.status IN (1, 2)
            JOIN friendship f ON f.status = 'ACCEPTED'
              AND f.user_low = IF(i.inviter_id < i.invitee_id, i.inviter_id, i.invitee_id)
              AND f.user_high = IF(i.inviter_id < i.invitee_id, i.invitee_id, i.inviter_id)
            WHERE i.invitee_id = #{me} AND i.status = 'PENDING'
            AND (
              r.host_id = i.inviter_id
              OR EXISTS (
                SELECT 1 FROM meeting_participant p
                WHERE p.room_id = r.id AND p.user_id = i.inviter_id AND p.leave_time IS NULL
              )
            )
            """;

    @Select("SELECT * FROM meeting_invitation WHERE id = #{id}")
    InvitationEntity findById(@Param("id") long id);

    @Select("SELECT * FROM meeting_invitation WHERE id = #{id} FOR UPDATE")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    InvitationEntity lockById(@Param("id") long id);

    @Select("""
            SELECT * FROM meeting_invitation
            WHERE inviter_id = #{inviterId} AND invitee_id = #{inviteeId}
              AND room_db_id = #{roomDbId} AND client_request_id = #{clientRequestId}
            LIMIT 1
            """)
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    InvitationEntity findReplay(@Param("inviterId") long inviterId, @Param("inviteeId") long inviteeId,
                                @Param("roomDbId") long roomDbId, @Param("clientRequestId") String clientRequestId);

    @Select("""
            SELECT * FROM meeting_invitation
            WHERE inviter_id = #{inviterId} AND invitee_id = #{inviteeId}
              AND room_db_id = #{roomDbId} AND status = 'PENDING'
            LIMIT 1
            FOR UPDATE
            """)
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    InvitationEntity lockPending(@Param("inviterId") long inviterId, @Param("inviteeId") long inviteeId,
                                 @Param("roomDbId") long roomDbId);

    @Insert("""
            INSERT INTO meeting_invitation(
                room_db_id, room_code, inviter_id, invitee_id, status, client_request_id, active_slot)
            VALUES(#{roomDbId}, #{roomCode}, #{inviterId}, #{inviteeId}, 'PENDING', #{clientRequestId}, #{activeSlot})
            """)
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insert(InvitationEntity row);

    @Update("""
            UPDATE meeting_invitation
            SET status = 'ACCEPTED', active_slot = NULL
            WHERE id = #{id} AND invitee_id = #{me} AND status = 'PENDING'
            """)
    int accept(@Param("id") long id, @Param("me") long me);

    @Update("""
            UPDATE meeting_invitation
            SET status = 'REJECTED', active_slot = NULL
            WHERE id = #{id} AND invitee_id = #{me} AND status = 'PENDING'
            """)
    int reject(@Param("id") long id, @Param("me") long me);

    @Update("""
            UPDATE meeting_invitation
            SET status = 'CANCELLED', active_slot = NULL
            WHERE id = #{id} AND inviter_id = #{me} AND status = 'PENDING'
            """)
    int cancel(@Param("id") long id, @Param("me") long me);

    @Update("""
            UPDATE meeting_invitation
            SET status = 'EXPIRED', active_slot = NULL
            WHERE id = #{id} AND status IN ('PENDING', 'ACCEPTED')
            """)
    int expire(@Param("id") long id);

    @Update("""
            UPDATE meeting_invitation
            SET status = 'EXPIRED', active_slot = NULL
            WHERE status IN ('PENDING', 'ACCEPTED')
              AND ((inviter_id = #{a} AND invitee_id = #{b}) OR (inviter_id = #{b} AND invitee_id = #{a}))
            """)
    int expireBetween(@Param("a") long a, @Param("b") long b);

    @Select("""
            SELECT * FROM meeting_invitation
            WHERE inviter_id = #{me} AND room_code = #{roomCode}
              AND client_request_id >= #{fromId} AND client_request_id < #{toId}
            ORDER BY id
            LIMIT 20
            """)
    List<InvitationEntity> findHistoryReplay(@Param("me") long me, @Param("roomCode") String roomCode,
                                             @Param("fromId") String fromId, @Param("toId") String toId);

    @Select("SELECT * FROM meeting_invitation WHERE inviter_id = #{me} ORDER BY id DESC LIMIT #{limit}")
    List<InvitationEntity> pageOutbound(@Param("me") long me, @Param("limit") int limit);

    @Select("""
            SELECT * FROM meeting_invitation
            WHERE inviter_id = #{me} AND id < #{cursorId}
            ORDER BY id DESC LIMIT #{limit}
            """)
    List<InvitationEntity> pageOutboundAfter(@Param("me") long me, @Param("cursorId") long cursorId, @Param("limit") int limit);

    @Select("SELECT * FROM meeting_invitation WHERE invitee_id = #{me} ORDER BY id DESC LIMIT #{limit}")
    List<InvitationEntity> pageInbound(@Param("me") long me, @Param("limit") int limit);

    @Select("""
            SELECT * FROM meeting_invitation
            WHERE invitee_id = #{me} AND id < #{cursorId}
            ORDER BY id DESC LIMIT #{limit}
            """)
    List<InvitationEntity> pageInboundAfter(@Param("me") long me, @Param("cursorId") long cursorId, @Param("limit") int limit);

    @Select("SELECT i.* " + OPEN_INVITES + " AND i.id = #{id}")
    InvitationEntity findPendingForDelivery(@Param("me") long me, @Param("id") long id);

    @Select("SELECT i.* " + OPEN_INVITES + " ORDER BY i.created_at DESC, i.id DESC LIMIT #{limit}")
    List<InvitationEntity> inboxFirst(@Param("me") long me, @Param("limit") int limit);

    @Select("SELECT i.* " + OPEN_INVITES + " AND i.created_at < #{before} ORDER BY i.created_at DESC, i.id DESC LIMIT #{limit}")
    List<InvitationEntity> inboxBefore(@Param("me") long me, @Param("before") LocalDateTime before, @Param("limit") int limit);

    @Select("SELECT i.* " + OPEN_INVITES + " AND i.created_at = #{at} ORDER BY i.id DESC LIMIT #{limit}")
    List<InvitationEntity> inboxAt(@Param("me") long me, @Param("at") LocalDateTime at, @Param("limit") int limit);

    @Select("SELECT i.* " + OPEN_INVITES + " AND i.created_at = #{at} AND i.id < #{beforeId} ORDER BY i.id DESC LIMIT #{limit}")
    List<InvitationEntity> inboxAtBeforeId(@Param("me") long me, @Param("at") LocalDateTime at,
                                           @Param("beforeId") long beforeId, @Param("limit") int limit);
}
