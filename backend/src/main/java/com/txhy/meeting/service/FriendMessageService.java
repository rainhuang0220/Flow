package com.txhy.meeting.service;

import com.txhy.meeting.mapper.FriendshipMapper;
import com.txhy.meeting.model.entity.FriendshipEntity;
import com.txhy.meeting.security.ApiException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Collections;
import java.util.ArrayList;

@Service
public class FriendMessageService {
    public record Message(long id, boolean self, String text, LocalDateTime at) {}
    public record Page(List<Message> items, boolean hasMore) {}
    private final FriendshipMapper friends;
    private final JdbcTemplate jdbc;
    public FriendMessageService(FriendshipMapper friends, JdbcTemplate jdbc) {
        this.friends = friends;
        this.jdbc = jdbc;
    }
    private void requireFriend(long me, long id) {
        FriendshipEntity row = friends.lockById(id);
        if (row == null || (row.getUserLow() != me && row.getUserHigh() != me) || !"ACCEPTED".equals(row.getStatus()))
            throw new ApiException(404, "好友关系不存在");
    }
    private List<Message> read(String sql, long me, Object... params) {
        return jdbc.query(sql, (rs, n) -> new Message(rs.getLong("id"), rs.getLong("sender_id") == me,
                rs.getString("body"), rs.getTimestamp("created_at").toLocalDateTime()), params);
    }
    @Transactional
    public Page list(long me, long id, Long before, Long after) {
        requireFriend(me, id);
        if ((before != null && before <= 0) || (after != null && after < 0) || (before != null && after != null))
            throw new ApiException(400, "参数不合法");
        String base = "SELECT id,sender_id,body,created_at FROM friend_message WHERE friendship_id = ?";
        List<Message> result = after != null
                ? read(base + " AND id > ? ORDER BY id ASC LIMIT 51", me, id, after)
                : before != null ? read(base + " AND id < ? ORDER BY id DESC LIMIT 51", me, id, before)
                : read(base + " ORDER BY id DESC LIMIT 51", me, id);
        boolean more = result.size() > 50;
        List<Message> items = new ArrayList<>(result.subList(0, Math.min(50, result.size())));
        if (after == null) Collections.reverse(items);
        return new Page(items, more);
    }
    public record Unread(long friendshipId, long count) {}
    public List<Unread> unread(long me) {
        return jdbc.query("""
                SELECT m.friendship_id, COUNT(*) AS unread_count
                FROM friend_message m JOIN friendship f ON f.id=m.friendship_id
                WHERE f.status='ACCEPTED' AND (f.user_low=? OR f.user_high=?)
                    AND m.sender_id<>? AND m.read_at IS NULL GROUP BY m.friendship_id
                """, (rs, n) -> new Unread(rs.getLong("friendship_id"), rs.getLong("unread_count")), me, me, me);
    }
    @Transactional
    public void markRead(long me, long id, long through) {
        requireFriend(me, id);
        if (through <= 0) throw new ApiException(400, "参数不合法");
        jdbc.update("UPDATE friend_message SET read_at=CURRENT_TIMESTAMP(3) WHERE friendship_id=? AND sender_id<>? AND id<=? AND read_at IS NULL", id, me, through);
    }
    @Transactional
    public Message send(long me, long id, String text, String clientId) {
        if (text == null || text.isBlank() || text.length() > 2000 || clientId == null || !clientId.matches("[A-Za-z0-9._-]{1,64}"))
            throw new ApiException(400, "消息不合法");
        requireFriend(me, id);
        String existing = "SELECT id,sender_id,body,created_at FROM friend_message WHERE friendship_id=? AND sender_id=? AND client_id=?";
        List<Message> replay = read(existing, me, id, me, clientId);
        if (!replay.isEmpty()) {
            if (!replay.get(0).text().equals(text)) throw new ApiException(409, "消息编号已使用");
            return replay.get(0);
        }
        Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM friend_message WHERE friendship_id=? AND sender_id=? AND created_at >= DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 10 SECOND)", Integer.class, id, me);
        if (count != null && count >= 20) throw new ApiException(429, "发送太快，请稍后再试");
        jdbc.update("INSERT INTO friend_message(friendship_id,sender_id,client_id,body) VALUES(?,?,?,?)", id, me, clientId, text);
        return read(existing, me, id, me, clientId).get(0);
    }
}
