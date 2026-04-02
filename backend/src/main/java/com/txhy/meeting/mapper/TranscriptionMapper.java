package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.TranscriptionEntity;
import org.apache.ibatis.annotations.*;

import java.util.List;

@Mapper
public interface TranscriptionMapper {

    @Select("SELECT * FROM transcription WHERE room_id = #{roomId} ORDER BY start_time ASC")
    List<TranscriptionEntity> findByRoomId(@Param("roomId") Long roomId);

    @Insert("INSERT INTO transcription(room_id, participant_name, content, start_time, end_time) " +
            "VALUES(#{roomId}, #{participantName}, #{content}, #{startTime}, #{endTime})")
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insert(TranscriptionEntity transcription);
}
