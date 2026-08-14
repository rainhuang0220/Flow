package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.ParticipantEntity;
import org.apache.ibatis.annotations.*;

import java.util.List;

@Mapper
public interface ParticipantMapper {

    @Select("SELECT * FROM meeting_participant WHERE id = #{id}")
    ParticipantEntity findById(@Param("id") Long id);

    @Select("SELECT * FROM meeting_participant WHERE room_id = #{roomId} AND leave_time IS NULL")
    List<ParticipantEntity> findActiveByRoomId(@Param("roomId") Long roomId);

    @Select("SELECT * FROM meeting_participant WHERE room_id = #{roomId} AND leave_time IS NULL AND user_id IS NOT NULL ORDER BY join_time ASC LIMIT 1")
    ParticipantEntity findOldestActiveByRoomId(@Param("roomId") Long roomId);

    @Select("SELECT COUNT(*) FROM meeting_participant WHERE room_id = #{roomId} AND leave_time IS NULL")
    int countActiveByRoomId(@Param("roomId") Long roomId);

    @Select("SELECT * FROM meeting_participant WHERE join_token = #{token} AND leave_time IS NULL")
    ParticipantEntity findByJoinToken(@Param("token") String token);

    @Insert("INSERT INTO meeting_participant(room_id, user_id, guest_name, join_token, join_time) " +
            "VALUES(#{roomId}, #{userId}, #{guestName}, #{joinToken}, NOW())")
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insert(ParticipantEntity participant);

    @Update("UPDATE meeting_participant SET leave_time = NOW() WHERE id = #{id}")
    int leaveMeeting(@Param("id") Long id);

    @Update("UPDATE meeting_participant SET leave_time = NOW() WHERE room_id = #{roomId} AND leave_time IS NULL")
    int leaveAllByRoomId(@Param("roomId") Long roomId);

    @Update("UPDATE meeting_participant SET is_muted = #{isMuted} WHERE id = #{id}")
    int updateMutedStatus(@Param("id") Long id, @Param("isMuted") Integer isMuted);
}
