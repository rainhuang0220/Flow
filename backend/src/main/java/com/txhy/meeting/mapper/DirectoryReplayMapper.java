package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.DirectoryReplayEntity;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
public interface DirectoryReplayMapper {
    @Insert("""
            INSERT IGNORE INTO directory_replay(actor_id, action, client_request_id)
            VALUES(#{actorId}, #{action}, #{clientRequestId})
            """)
    int insertIgnore(@Param("actorId") long actorId, @Param("action") String action,
                     @Param("clientRequestId") String clientRequestId);

    @Select("""
            SELECT * FROM directory_replay
            WHERE actor_id = #{actorId} AND action = #{action} AND client_request_id = #{clientRequestId}
            FOR UPDATE
            """)
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    DirectoryReplayEntity lock(@Param("actorId") long actorId, @Param("action") String action,
                               @Param("clientRequestId") String clientRequestId);

    @Update("""
            UPDATE directory_replay
            SET room_code = #{roomCode}
            WHERE actor_id = #{actorId} AND action = #{action}
              AND client_request_id = #{clientRequestId} AND room_code IS NULL
            """)
    int setRoom(@Param("actorId") long actorId, @Param("action") String action,
                @Param("clientRequestId") String clientRequestId, @Param("roomCode") String roomCode);
}
