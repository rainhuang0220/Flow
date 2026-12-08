package com.txhy.meeting.mapper;

import com.txhy.meeting.model.dto.ContactRow;
import com.txhy.meeting.model.entity.FriendshipEntity;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDateTime;
import java.util.List;

@Mapper
public interface FriendshipMapper {

    @Select("SELECT * FROM friendship WHERE user_low = #{low} AND user_high = #{high}")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    FriendshipEntity findPair(@Param("low") long low, @Param("high") long high);

    @Select("SELECT * FROM friendship WHERE user_low = #{low} AND user_high = #{high} FOR UPDATE")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    FriendshipEntity lockPair(@Param("low") long low, @Param("high") long high);

    @Select("SELECT * FROM friendship WHERE id = #{id} FOR UPDATE")
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    FriendshipEntity lockById(@Param("id") long id);

    @Insert("""
            INSERT INTO friendship(user_low, user_high, requester_id, status)
            VALUES(#{userLow}, #{userHigh}, #{requesterId}, 'PENDING')
            """)
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insert(FriendshipEntity row);

    @Update("""
            UPDATE friendship
            SET status = 'ACCEPTED'
            WHERE id = #{id} AND status = 'PENDING' AND requester_id <> #{me}
              AND (user_low = #{me} OR user_high = #{me})
            """)
    int acceptIfPendingFromOther(@Param("id") long id, @Param("me") long me);

    @Update("""
            UPDATE friendship
            SET status = 'PENDING', requester_id = #{me}
            WHERE id = #{id} AND status IN ('REJECTED', 'REMOVED')
              AND (user_low = #{me} OR user_high = #{me})
            """)
    int reopen(@Param("id") long id, @Param("me") long me);

    @Update("""
            UPDATE friendship
            SET status = 'REJECTED'
            WHERE id = #{id} AND status = 'PENDING' AND requester_id <> #{me}
              AND (user_low = #{me} OR user_high = #{me})
            """)
    int rejectIfPending(@Param("id") long id, @Param("me") long me);

    @Update("""
            UPDATE friendship
            SET status = 'REMOVED'
            WHERE id = #{id} AND status = 'PENDING' AND requester_id = #{me}
              AND (user_low = #{me} OR user_high = #{me})
            """)
    int cancelIfPending(@Param("id") long id, @Param("me") long me);

    @Update("""
            UPDATE friendship
            SET status = 'REMOVED'
            WHERE id = #{id} AND status = 'ACCEPTED'
              AND (user_low = #{me} OR user_high = #{me})
            """)
    int removeIfAccepted(@Param("id") long id, @Param("me") long me);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'ACCEPTED' AND (user_low = #{me} OR user_high = #{me})
            ORDER BY id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> pageAccepted(@Param("me") long me, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'ACCEPTED' AND (user_low = #{me} OR user_high = #{me}) AND id < #{cursorId}
            ORDER BY id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> pageAcceptedAfter(@Param("me") long me, @Param("cursorId") long cursorId, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'PENDING' AND requester_id <> #{me} AND (user_low = #{me} OR user_high = #{me})
            ORDER BY id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> pageInbound(@Param("me") long me, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'PENDING' AND requester_id <> #{me} AND (user_low = #{me} OR user_high = #{me})
              AND id < #{cursorId}
            ORDER BY id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> pageInboundAfter(@Param("me") long me, @Param("cursorId") long cursorId, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'PENDING' AND requester_id = #{me} AND (user_low = #{me} OR user_high = #{me})
            ORDER BY id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> pageOutbound(@Param("me") long me, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'PENDING' AND requester_id = #{me} AND (user_low = #{me} OR user_high = #{me})
              AND id < #{cursorId}
            ORDER BY id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> pageOutboundAfter(@Param("me") long me, @Param("cursorId") long cursorId, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'PENDING' AND requester_id <> #{me} AND (user_low = #{me} OR user_high = #{me})
            ORDER BY created_at DESC, id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> inboxFirst(@Param("me") long me, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'PENDING' AND requester_id <> #{me} AND (user_low = #{me} OR user_high = #{me})
              AND created_at < #{before}
            ORDER BY created_at DESC, id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> inboxBefore(@Param("me") long me, @Param("before") LocalDateTime before, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'PENDING' AND requester_id <> #{me} AND (user_low = #{me} OR user_high = #{me})
              AND created_at = #{at}
            ORDER BY id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> inboxAt(@Param("me") long me, @Param("at") LocalDateTime at, @Param("limit") int limit);

    @Select("""
            SELECT * FROM friendship
            WHERE status = 'PENDING' AND requester_id <> #{me} AND (user_low = #{me} OR user_high = #{me})
              AND created_at = #{at} AND id < #{beforeId}
            ORDER BY id DESC
            LIMIT #{limit}
            """)
    List<FriendshipEntity> inboxAtBeforeId(@Param("me") long me, @Param("at") LocalDateTime at,
                                           @Param("beforeId") long beforeId, @Param("limit") int limit);

    @Select("""
            SELECT f.id AS friendshipId, u.username AS username, u.display_name AS displayName
            FROM meeting_participant p
            JOIN `user` u ON u.id = p.user_id
            JOIN friendship f ON f.status = 'ACCEPTED'
              AND f.user_low = IF(p.user_id < #{me}, p.user_id, #{me})
              AND f.user_high = IF(p.user_id < #{me}, #{me}, p.user_id)
            WHERE p.room_id = #{roomDbId} AND p.user_id <> #{me}
            GROUP BY f.id, u.username, u.display_name
            ORDER BY u.username
            LIMIT 50
            """)
    List<ContactRow> contacts(@Param("me") long me, @Param("roomDbId") long roomDbId);
}
