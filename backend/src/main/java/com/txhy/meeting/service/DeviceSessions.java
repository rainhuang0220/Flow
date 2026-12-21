package com.txhy.meeting.service;

import com.txhy.meeting.mapper.AdmissionTicketMapper;
import com.txhy.meeting.mapper.MeetingRoomMapper;
import com.txhy.meeting.mapper.ParticipantMapper;
import com.txhy.meeting.model.entity.MeetingRoomEntity;
import com.txhy.meeting.model.entity.ParticipantEntity;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.security.RateLimiter;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.security.SecureRandom;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

/**
 * One SFU seat, one primary browser. Other devices have no admission ticket.
 * Pairing SDP is ephemeral and scoped to the authenticated account. Handoff
 * changes the seat capability under the same room lock as join/leave/verify.
 */
@Service
public class DeviceSessions {
    private final MeetingRoomMapper rooms;
    private final ParticipantMapper participants;
    private final AdmissionTicketMapper tickets;
    private final TransactionTemplate tx;
    private final RateLimiter guesses = new RateLimiter(12, Duration.ofMinutes(1));
    private final SecureRandom random = new SecureRandom();
    private final Map<Long, Pairing> offers = new HashMap<>();

    public DeviceSessions(MeetingRoomMapper rooms, ParticipantMapper participants, AdmissionTicketMapper tickets,
                          PlatformTransactionManager manager) {
        this.rooms = rooms;
        this.participants = participants;
        this.tickets = tickets;
        this.tx = new TransactionTemplate(manager);
    }

    public record Request(String room, String code, String device, String next, String sdp) {}
    public record Reply(String room, String code, String sdp, String state) {}
    private record Pairing(long pid, String room, String device, String code, String offer, String answer, long expires) {}

    static boolean protectedSeat(ParticipantEntity p) {
        return p.getJoinToken() != null && p.getJoinToken().startsWith("d1.");
    }

    static String key(String device) {
        if (device == null || !device.matches("[0-9a-f]{32}")) throw new ApiException(400, "设备凭据无效");
        return "d1." + device;
    }

    static boolean owns(ParticipantEntity p, String device) {
        return !protectedSeat(p) || p.getJoinToken().equals("d1." + device);
    }

    static boolean pending(ParticipantEntity p) {
        return p.getPendingDevice() != null && p.getTransferDeadline() > System.currentTimeMillis();
    }

    static void checkTicket(ParticipantEntity p, String device) {
        if (pending(p)) {
            if (!p.getPendingDevice().equals("d1." + device)) throw new ApiException(409, "设备正在交接");
        } else if (protectedSeat(p)) check(p, device);
    }

    static void check(ParticipantEntity p, String device) {
        if (pending(p)) throw new ApiException(409, "设备正在交接");
        if (!owns(p, device) || (!protectedSeat(p) && device != null)) {
            throw new ApiException(409, "此账号已在其他设备参会，请从原设备发起接力或先离开会议");
        }
    }

    private ParticipantEntity active(long uid, String room) {
        MeetingRoomEntity r = rooms.lockByRoomId(room);
        if (r == null || !Integer.valueOf(1).equals(r.getStatus())) throw new ApiException(409, "会议已结束");
        ParticipantEntity p = participants.findActiveByRoomAndUserFresh(r.getId(), uid);
        if (p == null || !protectedSeat(p)) throw new ApiException(409, "请从支持多端的设备重新入会");
        return p;
    }

    private void validateSdp(String sdp) {
        if (sdp == null || sdp.length() > 65536 || !sdp.startsWith("v=0")) throw new ApiException(400, "设备连接请求无效");
    }

    public synchronized Reply exchange(long uid, String action, Request request) {
        if (request == null) throw new ApiException(400, "参数不合法");
        if ("read".equals(action) || "answer".equals(action)) {
            if (!guesses.allow("pair/" + uid)) throw new ApiException(429, "配对过于频繁，请稍后再试");
        }
        return tx.execute(status -> process(uid, action, request));
    }

    private Reply process(long uid, String action, Request req) {
        long now = System.currentTimeMillis();
        Pairing offer = offers.get(uid);
        if ("read".equals(action) || "answer".equals(action) || "poll".equals(action) || "cancel".equals(action)) {
            if (offer == null || offer.expires <= now || !offer.code.equals(req.code())) {
                throw new ApiException(409, "配对码无效或已过期，请确认两端登录同一账号");
            }
            ParticipantEntity p = active(uid, offer.room);
            if (p.getId() != offer.pid || pending(p) || !owns(p, offer.device)) throw new ApiException(409, "主设备已变更");
            if ("poll".equals(action) || "cancel".equals(action)) {
                check(p, req.device());
                if ("cancel".equals(action) || offer.answer != null) offers.remove(uid);
                return new Reply(offer.room, null, offer.answer, "ok");
            }
            if (offer.answer != null) throw new ApiException(409, "配对码已使用");
            if ("read".equals(action)) return new Reply(offer.room, null, offer.offer, "ok");
            validateSdp(req.sdp());
            offers.put(uid, new Pairing(offer.pid, offer.room, offer.device, offer.code, null, req.sdp(), offer.expires));
            return new Reply(offer.room, null, null, "ok");
        }
        ParticipantEntity p = active(uid, req.room());
        long pid = p.getId();
        if (p.getPendingDevice() != null) {
            if (!pending(p)) {
                // Restoring the previous capability is safe after a service restart.
                participants.finishTransfer(pid, p.getJoinToken());
                tickets.revokeOpen(pid);
            } else if ("complete".equals(action) && p.getPendingDevice().equals(key(req.device()))
                    && p.getConnGen() > p.getTransferGeneration() && "CONNECTED".equals(p.getState())) {
                participants.finishTransfer(pid, p.getPendingDevice());
                return new Reply(req.room(), null, null, "primary");
            } else if ("status".equals(action) && owns(p, req.device())) {
                return new Reply(req.room(), null, null, "pending");
            } else throw new ApiException(409, "设备正在交接");
        }
        if ("status".equals(action)) {
            return new Reply(req.room(), null, null, owns(p, req.device()) ? "primary" : "moved");
        }
        check(p, req.device());
        if (!"CONNECTED".equals(p.getState())) throw new ApiException(409, "请等待主设备连接恢复");
        // A lost HTTP response must not close a handover that has already succeeded.
        if ("complete".equals(action)) return new Reply(req.room(), null, null, "primary");
        if ("offer".equals(action)) {
            validateSdp(req.sdp());
            String code = String.valueOf(10000000 + random.nextInt(90000000));
            offers.put(uid, new Pairing(pid, req.room(), req.device(), code, req.sdp(), null, now + 90000));
            return new Reply(req.room(), code, null, "ok");
        }
        if ("transfer".equals(action) && !Objects.equals(req.next(), req.device())) {
            participants.beginTransfer(pid, key(req.next()), now + 25000);
            tickets.revokeOpen(pid);
            offers.remove(uid);
            return new Reply(req.room(), null, null, "pending");
        }
        throw new ApiException(409, "设备请求已失效");
    }

    @Scheduled(fixedDelay = 5000)
    public synchronized void expire() {
        long now = System.currentTimeMillis();
        offers.values().removeIf(pair -> pair.expires <= now);
    }
}
