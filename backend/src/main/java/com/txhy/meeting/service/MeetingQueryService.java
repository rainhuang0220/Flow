package com.txhy.meeting.service;

import com.txhy.meeting.mapper.MeetingQueryMapper;
import com.txhy.meeting.mapper.MeetingRoomMapper;
import com.txhy.meeting.model.dto.HistoryItem;
import com.txhy.meeting.model.dto.PageResult;
import com.txhy.meeting.model.dto.ParticipantView;
import com.txhy.meeting.model.dto.RoomStatsView;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.security.ApiException;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class MeetingQueryService {
    private final MeetingQueryMapper queryMapper;
    private final MeetingRoomMapper meetingRoomMapper;
    private final MeetingService meetingService;

    public MeetingQueryService(MeetingQueryMapper queryMapper, MeetingRoomMapper meetingRoomMapper,
                               MeetingService meetingService) {
        this.queryMapper = queryMapper;
        this.meetingRoomMapper = meetingRoomMapper;
        this.meetingService = meetingService;
    }

    public PageResult<HistoryItem> mine(long userId, int page, int size, Integer status, String direction) {
        int safePage = Math.max(page, 1);
        int safeSize = Math.min(Math.max(size, 1), 50);
        String order = "ASC".equalsIgnoreCase(direction) ? "ASC" : "DESC";
        long total = queryMapper.countMine(userId, status);
        List<HistoryItem> items = queryMapper.pageMine(userId, status, order, safeSize, (safePage - 1) * safeSize);
        return new PageResult<>(items, total, safePage, safeSize);
    }

    public List<ParticipantView> participants(String roomCode, long userId) {
        MeetingRoomEntity room = requireRoom(roomCode);
        meetingService.assertCanRead(room.getId(), userId);
        return queryMapper.statsRows(room.getId());
    }

    public RoomStatsView stats(String roomCode, long userId) {
        MeetingRoomEntity room = requireRoom(roomCode);
        if (!room.getHostId().equals(userId)) {
            throw new ApiException(403, "只有主持人可以查看这场统计");
        }
        List<ParticipantView> rows = queryMapper.statsRows(room.getId());
        RoomStatsView view = new RoomStatsView();
        view.setRoomId(room.getRoomId());
        view.setParticipantCount(rows.size());
        view.setActiveCount((int) rows.stream().filter(r -> r.getLeaveTime() == null).count());
        view.setReconnects(rows.stream().map(ParticipantView::getReconnectCount).filter(v -> v != null).mapToInt(Integer::intValue).sum());
        var latencies = rows.stream().map(ParticipantView::getJoinLatencyMs).filter(v -> v != null).mapToInt(Integer::intValue).toArray();
        if (latencies.length == 0) {
            view.setMeanJoinLatencyMs(null);
        } else {
            int sum = 0;
            for (int v : latencies) {
                sum += v;
            }
            view.setMeanJoinLatencyMs(sum / latencies.length);
        }
        view.setParticipants(rows);
        view.setMedia(null);
        view.setMediaNote("控制面不采集 RTP。这里没有带宽、丢包或 jitter。");
        return view;
    }

    private MeetingRoomEntity requireRoom(String roomCode) {
        MeetingRoomEntity room = meetingRoomMapper.findByRoomId(roomCode);
        if (room == null) {
            throw new ApiException(404, "会议室不存在");
        }
        return room;
    }
}
