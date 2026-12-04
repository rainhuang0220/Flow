package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.MeetingRoomEntity;
import org.apache.ibatis.annotations.*;

import java.util.List;

@Mapper
public interface MeetingRoomMapper {

    @Select("SELECT * FROM meeting_room WHERE room_id = #{roomId}")
    MeetingRoomEntity findByRoomId(@Param("roomId") String roomId);

    @Select("SELECT * FROM meeting_room WHERE room_id = #{roomId} FOR UPDATE")
    MeetingRoomEntity lockByRoomId(@Param("roomId") String roomId);

    @Select("SELECT * FROM meeting_room WHERE id = #{id}")
    MeetingRoomEntity findById(@Param("id") Long id);

    @Select("SELECT * FROM meeting_room WHERE id = #{id} FOR UPDATE")
    MeetingRoomEntity lockById(@Param("id") Long id);

    @Update("UPDATE meeting_room SET password = #{password} WHERE id = #{id}")
    int updatePassword(@Param("id") Long id, @Param("password") String password);

    @Select("SELECT * FROM meeting_room WHERE host_id = #{hostId} AND status = 1")
    List<MeetingRoomEntity> findActiveByHostId(@Param("hostId") Long hostId);

    @Select("SELECT * FROM meeting_room ORDER BY create_time DESC LIMIT 10")
    List<MeetingRoomEntity> findRecent();

    @Insert("INSERT INTO meeting_room(room_id, room_name, host_id, password, max_participants, status, start_time) " +
            "VALUES(#{roomId}, #{roomName}, #{hostId}, #{password}, #{maxParticipants}, 1, NOW())")
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insert(MeetingRoomEntity room);

    @Update("UPDATE meeting_room SET status = 0, end_time = NOW() WHERE id = #{id} AND status = 1")
    int endIfActive(@Param("id") Long id);

    @Select("SELECT * FROM meeting_room WHERE status = 1 AND start_time IS NOT NULL AND start_time < #{cutoff}")
    List<MeetingRoomEntity> findActiveStartedBefore(@Param("cutoff") java.time.LocalDateTime cutoff);

    @Update("UPDATE meeting_room SET host_id = #{hostId} WHERE id = #{id}")
    int updateHost(@Param("id") Long id, @Param("hostId") Long hostId);

    @Update("UPDATE meeting_room SET admit_seq = admit_seq + 1 WHERE id = #{id}")
    int bumpAdmitSeq(@Param("id") Long id);

    @Select("SELECT admit_seq FROM meeting_room WHERE id = #{id}")
    long admitSeq(@Param("id") Long id);

    @Update("UPDATE meeting_room SET is_recording = #{isRecording} WHERE id = #{id}")
    int updateRecordingStatus(@Param("id") Long id, @Param("isRecording") Integer isRecording);
}
