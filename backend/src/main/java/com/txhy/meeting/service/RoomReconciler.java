package com.txhy.meeting.service;

import com.txhy.meeting.mapper.MeetingRoomMapper;
import com.txhy.meeting.mapper.ParticipantMapper;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.service.SfuGateway.SfuSnapshot;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;

@Service
public class RoomReconciler {
    private final MeetingRoomMapper meetingRoomMapper;
    private final ParticipantMapper participantMapper;
    private final MeetingService meetingService;
    private final SfuGateway sfuGateway;
    private final AuditService auditService;
    private final boolean enabled;
    private final int idleMinutes;
    private final int absentStrikes;
    private final int emptyStrikes;
    private final int graceSeconds;
    private final AtomicReference<ReconcileReport> last = new AtomicReference<>();
    private final ConcurrentHashMap<String, Observation> observations = new ConcurrentHashMap<>();

    public RoomReconciler(MeetingRoomMapper meetingRoomMapper, ParticipantMapper participantMapper,
                          MeetingService meetingService, SfuGateway sfuGateway, AuditService auditService,
                          @Value("${flow.reconcile.enabled:true}") boolean enabled,
                          @Value("${flow.reconcile.idle-minutes:10}") int idleMinutes,
                          @Value("${flow.reconcile.absent-strikes:3}") int absentStrikes,
                          @Value("${flow.reconcile.empty-strikes:2}") int emptyStrikes,
                          @Value("${flow.reconcile.grace-seconds:90}") int graceSeconds) {
        this.meetingRoomMapper = meetingRoomMapper;
        this.participantMapper = participantMapper;
        this.meetingService = meetingService;
        this.sfuGateway = sfuGateway;
        this.auditService = auditService;
        this.enabled = enabled;
        this.idleMinutes = idleMinutes;
        this.absentStrikes = Math.max(absentStrikes, 1);
        this.emptyStrikes = Math.max(emptyStrikes, 1);
        this.graceSeconds = Math.max(graceSeconds, 0);
    }

    @Scheduled(fixedDelayString = "${flow.reconcile.delay-ms:30000}")
    public void scheduled() {
        if (enabled) {
            reconcileOnce();
        }
    }

    public ReconcileReport last() {
        return last.get();
    }

    public ReconcileReport reconcileOnce() {
        ReconcileReport report = new ReconcileReport();
        report.setRanAt(Instant.now());
        LocalDateTime cutoff = LocalDateTime.now().minusMinutes(idleMinutes);
        for (MeetingRoomEntity room : meetingRoomMapper.findActiveStartedBefore(cutoff)) {
            report.setChecked(report.getChecked() + 1);
            long observedSeq = room.getAdmitSeq() == null ? 0L : room.getAdmitSeq();
            LocalDateTime activity = participantMapper.lastActivity(room.getId());
            if (activity != null && activity.isAfter(cutoff)) {
                observations.remove(room.getRoomId());
                report.setSkippedYoungOrActive(report.getSkippedYoungOrActive() + 1);
                continue;
            }
            SfuSnapshot snapshot = sfuGateway.probeRoom(room.getRoomId());
            if (!snapshot.reachable()) {
                report.setSkippedUnreachable(report.getSkippedUnreachable() + 1);
                auditService.record(null, "RECONCILE_SKIP", room.getRoomId(), "sfu_unknown");
                continue;
            }
            int active = participantMapper.countActiveByRoomId(room.getId());
            if (snapshot.peers() > 0 && !snapshot.absent()) {
                observations.remove(room.getRoomId());
                if (active == 0) {
                    report.setDrift(report.getDrift() + 1);
                    auditService.record(null, "RECONCILE_DRIFT", room.getRoomId(), "sfu_peers=" + snapshot.peers());
                }
                continue;
            }
            if (hold(room.getRoomId(), observedSeq, snapshot.absent(), report)) {
                continue;
            }
            if (meetingService.endIfIdle(room.getId(), room.getRoomId(), observedSeq, cutoff)) {
                observations.remove(room.getRoomId());
                report.setEnded(report.getEnded() + 1);
            } else {
                observations.remove(room.getRoomId());
                report.setSkippedYoungOrActive(report.getSkippedYoungOrActive() + 1);
            }
        }
        last.set(report);
        return report;
    }

    /**
     * @return true when this observation must not end the room
     */
    private boolean hold(String roomCode, long observedSeq, boolean absent, ReconcileReport report) {
        Observation current = observations.get(roomCode);
        if (current != null && current.seq != observedSeq) {
            observations.remove(roomCode);
            report.setSkippedYoungOrActive(report.getSkippedYoungOrActive() + 1);
            auditService.record(null, "RECONCILE_HOLD", roomCode, "activity");
            return true;
        }
        Observation obs = observations.computeIfAbsent(roomCode, code -> new Observation(observedSeq, Instant.now()));
        if (absent) {
            obs.absent++;
            obs.empty = 0;
        } else {
            obs.empty++;
            obs.absent = 0;
        }
        int strikes = absent ? obs.absent : obs.empty;
        int needed = absent ? absentStrikes : emptyStrikes;
        boolean graceOpen = obs.opened.plusSeconds(graceSeconds).isAfter(Instant.now());
        if (strikes < needed || graceOpen) {
            report.setSkippedGrace(report.getSkippedGrace() + 1);
            auditService.record(null, "RECONCILE_HOLD", roomCode,
                    (absent ? "absent:" : "empty:") + strikes + "/" + needed);
            return true;
        }
        return false;
    }

    private static final class Observation {
        private final long seq;
        private final Instant opened;
        private int absent;
        private int empty;

        private Observation(long seq, Instant opened) {
            this.seq = seq;
            this.opened = opened;
        }
    }
}
