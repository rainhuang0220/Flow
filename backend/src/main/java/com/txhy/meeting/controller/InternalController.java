package com.txhy.meeting.controller;

import com.txhy.meeting.service.MeetingService;
import com.txhy.meeting.service.ReconcileReport;
import com.txhy.meeting.service.RoomReconciler;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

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
        return ResponseEntity.ok(Map.of(
                "allow", true,
                "gen", admission.gen(),
                "pid", admission.pid(),
                "room", admission.room()));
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
