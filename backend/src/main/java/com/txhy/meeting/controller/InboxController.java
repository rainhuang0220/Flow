package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.CursorPage;
import com.txhy.meeting.model.dto.InboxItem;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.DirectoryService;
import com.txhy.meeting.service.InviteSignals;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.context.request.async.AsyncRequestNotUsableException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api/inbox")
public class InboxController {
    private final DirectoryService directory;
    private final InviteSignals signals;

    public InboxController(DirectoryService directory, InviteSignals signals) {
        this.directory = directory;
        this.signals = signals;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<CursorPage<InboxItem>>> inbox(
            @RequestParam(required = false) String cursor,
            @RequestParam(required = false) Integer limit) {
        long me = CurrentUser.require().userId();
        return ResponseEntity.ok(ApiResponse.success(directory.inbox(me, cursor, DirectoryService.clampLimit(limit))));
    }

    @GetMapping(value = "/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public ResponseEntity<SseEmitter> events() {
        var user = CurrentUser.require();
        return ResponseEntity.ok()
                .header("Cache-Control", "no-store, no-transform")
                .header("X-Accel-Buffering", "no")
                .body(signals.subscribe(user.userId(), user.expiresAt()));
    }

    @ExceptionHandler(AsyncRequestNotUsableException.class)
    public void disconnected() {
        // The browser closed its stream. There is no response left to write.
    }
}
