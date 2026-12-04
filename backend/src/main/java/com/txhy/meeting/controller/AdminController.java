package com.txhy.meeting.controller;

import com.txhy.meeting.mapper.AuditMapper;
import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.PageResult;
import com.txhy.meeting.model.entity.AuditEvent;
import com.txhy.meeting.service.MediaRevoker;
import com.txhy.meeting.service.ReconcileReport;
import com.txhy.meeting.service.RoomReconciler;
import com.txhy.meeting.service.SfuGateway;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import javax.sql.DataSource;
import java.sql.Connection;
import java.util.LinkedHashMap;
import java.util.Map;

@RestController
@RequestMapping("/api/admin")
public class AdminController {
    private final DataSource dataSource;
    private final SfuGateway sfuGateway;
    private final AuditMapper auditMapper;
    private final RoomReconciler reconciler;
    private final MediaRevoker mediaRevoker;

    public AdminController(DataSource dataSource, SfuGateway sfuGateway, AuditMapper auditMapper,
                           RoomReconciler reconciler, MediaRevoker mediaRevoker) {
        this.dataSource = dataSource;
        this.sfuGateway = sfuGateway;
        this.auditMapper = auditMapper;
        this.reconciler = reconciler;
        this.mediaRevoker = mediaRevoker;
    }

    @GetMapping("/health")
    public ResponseEntity<ApiResponse<Map<String, Object>>> health() {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("spring", "ok");
        String catalog = null;
        boolean database = false;
        try (Connection connection = dataSource.getConnection()) {
            catalog = connection.getCatalog();
            database = connection.isValid(1);
        } catch (Exception ignored) {
            database = false;
        }
        body.put("database", database ? "ok" : "down");
        body.put("databaseName", catalog);
        SfuGateway.SfuHealth sfu = sfuGateway.ping();
        body.put("sfu", sfu.reachable() ? "ok" : "unreachable");
        body.put("sfuRooms", sfu.reachable() ? sfu.rooms() : null);
        body.put("sfuPeers", sfu.reachable() ? sfu.peers() : null);
        ReconcileReport report = reconciler.last();
        body.put("lastReconcile", report);
        body.put("mediaRevokeFailed", mediaRevoker.failedOutstanding());
        return ResponseEntity.ok(ApiResponse.success(body));
    }

    @GetMapping("/audit")
    public ResponseEntity<ApiResponse<PageResult<AuditEvent>>> audit(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "20") int size) {
        int safePage = Math.max(page, 1);
        int safeSize = Math.min(Math.max(size, 1), 50);
        var items = auditMapper.page(safeSize, (safePage - 1) * safeSize);
        return ResponseEntity.ok(ApiResponse.success(new PageResult<>(items, auditMapper.count(), safePage, safeSize)));
    }

    @PostMapping("/reconcile")
    public ResponseEntity<ApiResponse<ReconcileReport>> reconcile() {
        return ResponseEntity.ok(ApiResponse.success(reconciler.reconcileOnce()));
    }
}
