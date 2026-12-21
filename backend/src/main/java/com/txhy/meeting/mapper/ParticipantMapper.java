package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.ParticipantEntity;
import org.apache.ibatis.annotations.*;

import java.util.List;

@Mapper
public interface ParticipantMapper {

    // A successor may already be on the call. Check the current owner and
    // connection generation together instead of caching the initial role.
    @Select("""
            SELECT EXISTS (
                SELECT 1 FROM meeting_participant p
                JOIN meeting_room r ON r.id = p.room_id
                WHERE r.room_id = #{room} AND r.status = 1 AND r.meeting_mode IN ('open', 'hosted')
                  AND p.id = #{pid} AND p.user_id = r.host_id AND p.conn_gen = #{gen}
                  AND p.leave_time IS NULL AND p.state = 'CONNECTED'
            )
            """)
    boolean isNotesHost(@Param("room") String room, @Param("pid") long pid, @Param("gen") long gen);


    @Select("SELECT * FROM meeting_participant WHERE id = #{id}")
    ParticipantEntity findById(@Param("id") Long id);

    /** Bypasses the MyBatis session cache so a post-lock read sees committed rows. */
    @Select("SELECT * FROM meeting_participant WHERE id = #{id}")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    ParticipantEntity findByIdFresh(@Param("id") Long id);

    @Select("SELECT * FROM meeting_participant WHERE room_id = #{roomId} AND leave_time IS NULL")
    List<ParticipantEntity> findActiveByRoomId(@Param("roomId") Long roomId);

    @Select("SELECT * FROM meeting_participant WHERE room_id = #{roomId} AND leave_time IS NULL AND user_id IS NOT NULL ORDER BY join_time ASC LIMIT 1")
    ParticipantEntity findOldestActiveByRoomId(@Param("roomId") Long roomId);

    @Select("SELECT * FROM meeting_participant WHERE room_id = #{roomId} AND leave_time IS NULL AND user_id IS NOT NULL ORDER BY join_time ASC LIMIT 1")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    ParticipantEntity findOldestActiveFresh(@Param("roomId") Long roomId);

    @Select("SELECT COUNT(*) FROM meeting_participant WHERE room_id = #{roomId} AND leave_time IS NULL")
    int countActiveByRoomId(@Param("roomId") Long roomId);

    @Select("SELECT COUNT(*) FROM meeting_participant WHERE room_id = #{roomId} AND leave_time IS NULL")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    int countActiveFresh(@Param("roomId") Long roomId);

    @Select("SELECT * FROM meeting_participant WHERE join_token = #{token} AND leave_time IS NULL")
    ParticipantEntity findByJoinToken(@Param("token") String token);

    @Insert("INSERT INTO meeting_participant(room_id, user_id, guest_name, join_token, join_time) " +
            "VALUES(#{roomId}, #{userId}, #{guestName}, #{joinToken}, NOW())")
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insert(ParticipantEntity participant);

    @Update("""
            UPDATE meeting_participant
            SET pending_device = #{token}, transfer_deadline = #{deadline}, transfer_generation = conn_gen
            WHERE id = #{id} AND leave_time IS NULL
            """)
    int beginTransfer(@Param("id") long id, @Param("token") String token, @Param("deadline") long deadline);

    @Update("""
            UPDATE meeting_participant
            SET join_token = #{token}, pending_device = NULL, transfer_deadline = NULL, transfer_generation = NULL
            WHERE id = #{id} AND leave_time IS NULL
            """)
    int finishTransfer(@Param("id") long id, @Param("token") String token);

    // The new ticket gets its own grace period, so two stale tabs cannot
    // repeatedly replace each other's claim before either reaches the SFU.
    @Update("""
            UPDATE meeting_participant
            SET join_token = #{token}, state = 'DISCONNECTED', disconnected_at = NOW()
            WHERE id = #{id} AND leave_time IS NULL AND pending_device IS NULL AND (
                (state = 'DISCONNECTED' AND disconnected_at < NOW() - INTERVAL 2 MINUTE) OR
                (state = 'AUTHORIZED' AND conn_gen = 0 AND join_time < NOW() - INTERVAL 2 MINUTE)
            )
            """)
    int recoverDevice(@Param("id") long id, @Param("token") String token);

    @Update("UPDATE meeting_participant SET leave_time = NOW() WHERE id = #{id}")
    int leaveMeeting(@Param("id") Long id);

    @Update("UPDATE meeting_participant SET leave_time = NOW(), state = 'LEFT' WHERE room_id = #{roomId} AND leave_time IS NULL")
    int leaveAllByRoomId(@Param("roomId") Long roomId);

    @Update("UPDATE meeting_participant SET is_muted = #{isMuted} WHERE id = #{id}")
    int updateMutedStatus(@Param("id") Long id, @Param("isMuted") Integer isMuted);

    @Select("SELECT * FROM meeting_participant WHERE room_id = #{roomId} AND user_id = #{userId} AND leave_time IS NULL LIMIT 1")
    ParticipantEntity findActiveByRoomAndUser(@Param("roomId") Long roomId, @Param("userId") Long userId);

    @Select("SELECT * FROM meeting_participant WHERE room_id = #{roomId} AND user_id = #{userId} AND leave_time IS NULL LIMIT 1")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    ParticipantEntity findActiveByRoomAndUserFresh(@Param("roomId") Long roomId, @Param("userId") Long userId);

    @Update("UPDATE meeting_participant SET hand_raised_at = NOW() WHERE id = #{id} AND leave_time IS NULL AND hand_raised_at IS NULL")
    int raiseHand(@Param("id") long id);

    @Update("UPDATE meeting_participant SET hand_raised_at = NULL WHERE id = #{id}")
    int clearHand(@Param("id") long id);

    @Update("UPDATE meeting_participant SET screen_requested_at = NOW() WHERE id = #{id} AND leave_time IS NULL AND screen_requested_at IS NULL")
    int requestScreen(@Param("id") long id);

    @Update("UPDATE meeting_participant SET screen_requested_at = NULL WHERE id = #{id}")
    int clearScreenRequest(@Param("id") long id);

    @Update("UPDATE meeting_participant SET hand_raised_at = NULL, screen_requested_at = NULL WHERE room_id = #{roomId}")
    int clearRequests(@Param("roomId") long roomId);

    @Select("""
            SELECT * FROM meeting_participant
            WHERE room_id = #{roomId} AND leave_time IS NULL AND hand_raised_at IS NOT NULL
            ORDER BY hand_raised_at, id
            """)
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    List<ParticipantEntity> handsFresh(@Param("roomId") long roomId);

    @Select("""
            SELECT * FROM meeting_participant
            WHERE room_id = #{roomId} AND leave_time IS NULL AND screen_requested_at IS NOT NULL
            ORDER BY screen_requested_at, id
            """)
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    List<ParticipantEntity> screenRequestsFresh(@Param("roomId") long roomId);

    @Select("SELECT MAX(leave_time) FROM meeting_participant WHERE room_id = #{roomId}")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    java.time.LocalDateTime lastLeaveFresh(@Param("roomId") Long roomId);

    @Select("SELECT COUNT(*) FROM meeting_participant WHERE room_id = #{roomId} AND user_id = #{userId}")
    int countByRoomAndUser(@Param("roomId") Long roomId, @Param("userId") Long userId);

    @Update("UPDATE meeting_participant SET leave_time = NOW(), state = 'LEFT' WHERE id = #{id} AND user_id = #{userId} AND leave_time IS NULL")
    int leaveIfActive(@Param("id") Long id, @Param("userId") Long userId);

    @Update("""
            UPDATE meeting_participant
            SET conn_gen = conn_gen + 1,
                state = IF(state = 'LEFT', state, 'AUTHORIZED')
            WHERE id = #{id} AND leave_time IS NULL
            """)
    int bumpConnGen(@Param("id") Long id);

    @Select("SELECT conn_gen FROM meeting_participant WHERE id = #{id}")
    Long connGen(@Param("id") Long id);

    @Update("""
            UPDATE meeting_participant
            SET reconnect_count = reconnect_count + IF(state = 'AUTHORIZED' AND connected_at IS NOT NULL, 1, 0),
                join_latency_ms = IFNULL(join_latency_ms, TIMESTAMPDIFF(MICROSECOND, join_time, NOW()) DIV 1000),
                state = 'CONNECTED',
                connected_at = NOW()
            WHERE id = #{id} AND conn_gen = #{gen} AND leave_time IS NULL AND state = 'AUTHORIZED'
            """)
    int markConnected(@Param("id") Long id, @Param("gen") long gen);

    @Update("""
            UPDATE meeting_participant
            SET state = 'DISCONNECTED', disconnected_at = NOW()
            WHERE id = #{id} AND conn_gen = #{gen} AND leave_time IS NULL AND state IN ('AUTHORIZED', 'CONNECTED')
            """)
    int markDisconnected(@Param("id") Long id, @Param("gen") long gen);

    @Select("""
            SELECT MAX(GREATEST(join_time, COALESCE(connected_at, join_time), COALESCE(disconnected_at, join_time)))
            FROM meeting_participant WHERE room_id = #{roomId}
            """)
    java.time.LocalDateTime lastActivity(@Param("roomId") Long roomId);

    @Select("""
            SELECT MAX(GREATEST(join_time, COALESCE(connected_at, join_time), COALESCE(disconnected_at, join_time)))
            FROM meeting_participant WHERE room_id = #{roomId}
            """)
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    java.time.LocalDateTime lastActivityFresh(@Param("roomId") Long roomId);
}
