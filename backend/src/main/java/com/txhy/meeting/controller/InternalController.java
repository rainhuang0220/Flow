package com.txhy.meeting.controller;

import com.txhy.meeting.service.MeetingService;
import com.txhy.meeting.service.ReconcileReport;
import com.txhy.meeting.service.RoomReconciler;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.Map;

@RestController
@RequestMapping("/internal")
public class InternalController {
    private final MeetingService meetingService;
    private final RoomReconciler reconciler;

    public InternalController(MeetingService meetingService, RoomReconciler reconciler) {
        this.meetingService = meetingService;
        this.reconciler = reconciler;
    }

    @PostMapping("/sfu/admissions/verify")
    public ResponseEntity<Map<String, Object>> verify(@RequestBody Map<String, String> body) {
        MeetingService.Admission admission = meetingService.verifyTicket(body.get("ticket"));
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("allow", true);
        payload.put("gen", admission.gen());
        payload.put("pid", admission.pid());
        payload.put("room", admission.room());
        payload.put("mode", admission.mode());
        payload.put("interactionPaused", admission.interactionPaused());
        payload.put("hostParticipantId", admission.hostPid());
        payload.put("floorParticipantId", admission.floorPid());
        payload.put("floorGen", admission.floorGen());
        payload.put("screenParticipantId", admission.screenPid());
        payload.put("screenGen", admission.screenGen());
        return ResponseEntity.ok(payload);
    }

    public record NoteOwner(String room, long pid, long gen) {}

    @PostMapping("/sfu/notes/owner")
    public ResponseEntity<Void> notesOwner(@RequestBody NoteOwner peer) {
        if (!meetingService.canHostNotes(peer.room(), peer.pid(), peer.gen())) {
            return ResponseEntity.status(403).build();
        }
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/sfu/peers/connected")
    public ResponseEntity<Map<String, Object>> connected(@RequestBody Map<String, Object> body) {
        applyPresence(body, true);
        return ResponseEntity.ok(Map.of("ok", true));
    }

    @PostMapping("/sfu/peers/disconnected")
    public ResponseEntity<Map<String, Object>> disconnected(@RequestBody Map<String, Object> body) {
        applyPresence(body, false);
        return ResponseEntity.ok(Map.of("ok", true));
    }

    private void applyPresence(Map<String, Object> body, boolean connected) {
        Object pid = body.get("pid");
        Object room = body.get("room");
        Object gen = body.get("gen");
        if (pid instanceof Number number && room instanceof String code && gen instanceof Number generation) {
            if (connected) {
                meetingService.confirmConnected(code, number.longValue(), generation.longValue());
            } else {
                meetingService.markDisconnected(code, number.longValue(), generation.longValue());
            }
        }
    }

    @PostMapping("/reconcile")
    public ReconcileReport reconcile() {
        return reconciler.reconcileOnce();
    }
}
