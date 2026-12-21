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

    @Insert("""
            INSERT INTO meeting_room(room_id, room_name, host_id, password, max_participants,
                                     status, waiting_room, meeting_mode, scheduled_at, start_time)
            VALUES(#{roomId}, #{roomName}, #{hostId}, #{password}, #{maxParticipants},
                   #{status}, #{waitingRoom}, #{meetingMode}, #{scheduledAt,jdbcType=BIGINT}, IF(#{status} = 1, NOW(), NULL))
            """)
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insert(MeetingRoomEntity room);

    @Update("UPDATE meeting_room SET status = 1, start_time = NOW() WHERE id = #{id} AND status = 2")
    int startScheduled(@Param("id") long id);

    @Update("UPDATE meeting_room SET status = 0, end_time = NOW() WHERE id = #{id} AND status = 2")
    int cancelScheduled(@Param("id") long id);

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

    @Select("SELECT * FROM meeting_room WHERE id = #{id}")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    MeetingRoomEntity findByIdFresh(@Param("id") Long id);

    @Update("UPDATE meeting_room SET public_popup_gen = public_popup_gen + 1, public_popup_style = #{style} WHERE id = #{id}")
    int setPublicPopupStyle(@Param("id") long id, @Param("style") String style);

    /** Generation first, then the holder, so the bump sees the previous row. */
    @Update("""
            UPDATE meeting_room
            SET floor_gen = floor_gen + 1, floor_pid = #{pid,jdbcType=BIGINT}
            WHERE id = #{id}
            """)
    int assignFloor(@Param("id") long id, @Param("pid") Long pid);

    @Update("""
            UPDATE meeting_room
            SET screen_gen = screen_gen + 1, screen_pid = #{pid,jdbcType=BIGINT}
            WHERE id = #{id}
            """)
    int assignScreen(@Param("id") long id, @Param("pid") Long pid);

    @Update("""
            UPDATE meeting_room
            SET floor_gen = floor_gen + IF(floor_pid = #{pid}, 1, 0),
                screen_gen = screen_gen + IF(screen_pid = #{pid}, 1, 0),
                floor_pid = IF(floor_pid = #{pid}, NULL, floor_pid),
                screen_pid = IF(screen_pid = #{pid}, NULL, screen_pid)
            WHERE id = #{id}
            """)
    int releaseHolder(@Param("id") long id, @Param("pid") long pid);

    @Update("""
            UPDATE meeting_room
            SET floor_gen = floor_gen + IF(floor_pid IS NULL, 0, 1),
                screen_gen = screen_gen + IF(screen_pid IS NULL, 0, 1),
                floor_pid = NULL,
                screen_pid = NULL
            WHERE id = #{id}
            """)
    int clearHolders(@Param("id") long id);

    /** Generations move first, then the mode and the holders. */
    @Update("""
            UPDATE meeting_room
            SET floor_gen = floor_gen + 1,
                screen_gen = screen_gen + 1,
                mode_gen = mode_gen + 1,
                meeting_mode = #{mode},
                floor_pid = #{floorPid,jdbcType=BIGINT},
                screen_pid = #{screenPid,jdbcType=BIGINT}
            WHERE id = #{id}
            """)
    int switchMode(@Param("id") long id, @Param("mode") String mode,
                   @Param("floorPid") Long floorPid, @Param("screenPid") Long screenPid);
}
