package com.txhy.meeting.mapper;

import com.txhy.meeting.model.dto.HistoryItem;
import com.txhy.meeting.model.dto.ParticipantView;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

@Mapper
public interface MeetingQueryMapper {
    // Accepting an invitation adds the appointment without reserving a seat.
    String MINE = """
            WHERE (r.host_id = #{userId} OR EXISTS (
                SELECT 1 FROM meeting_participant p WHERE p.room_id = r.id AND p.user_id = #{userId}
            ) OR (r.scheduled_at IS NOT NULL AND r.status IN (1, 2) AND EXISTS (
                SELECT 1 FROM meeting_invitation i WHERE i.room_db_id = r.id
                    AND i.invitee_id = #{userId} AND i.status = 'ACCEPTED'
            )))
            <if test="status != null"> AND r.status = #{status} </if>
            """;

    @Select("""
            <script>
            SELECT COUNT(*) FROM meeting_room r
            """ + MINE + """
            </script>
            """)
    long countMine(@Param("userId") Long userId, @Param("status") Integer status);

    @Select("""
            <script>
            SELECT r.room_id AS roomId, r.room_name AS roomName, r.status AS status, r.host_id AS hostId,
                   (r.host_id = #{userId}) AS host,
                   (SELECT COUNT(DISTINCT p2.user_id) FROM meeting_participant p2 WHERE p2.room_id = r.id) AS participantCount,
                   (SELECT SUM(TIMESTAMPDIFF(SECOND, p3.join_time, COALESCE(p3.leave_time, NOW())))
                      FROM meeting_participant p3 WHERE p3.room_id = r.id AND p3.user_id = #{userId}) AS myDurationSeconds,
                   r.scheduled_at AS scheduledAt, r.start_time AS startTime, r.end_time AS endTime
            FROM meeting_room r
            """ + MINE + """
            ORDER BY (r.status = 2) DESC, CASE WHEN r.status = 2 THEN r.scheduled_at END ${order},
                     COALESCE(r.start_time, r.create_time) ${order}, r.id ${order}
            LIMIT #{limit} OFFSET #{offset}
            </script>
            """)
    List<HistoryItem> pageMine(@Param("userId") Long userId, @Param("status") Integer status,
                               @Param("order") String order, @Param("limit") int limit, @Param("offset") int offset);

    @Select("""
            SELECT p.id AS id, p.user_id AS userId, u.display_name AS displayName, p.state AS state,
                   p.reconnect_count AS reconnectCount, p.join_latency_ms AS joinLatencyMs,
                   TIMESTAMPDIFF(SECOND, p.join_time, COALESCE(p.leave_time, NOW())) AS durationSeconds,
                   p.join_time AS joinTime, p.leave_time AS leaveTime
            FROM meeting_participant p
            JOIN user u ON u.id = p.user_id
            WHERE p.room_id = #{roomDbId}
            ORDER BY p.join_time ASC
            """)
    List<ParticipantView> statsRows(@Param("roomDbId") Long roomDbId);
}
