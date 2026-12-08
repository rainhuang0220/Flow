package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.CursorPage;
import com.txhy.meeting.model.dto.InboxItem;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.DirectoryService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/inbox")
public class InboxController {
    private final DirectoryService directory;

    public InboxController(DirectoryService directory) {
        this.directory = directory;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<CursorPage<InboxItem>>> inbox(
            @RequestParam(required = false) String cursor,
            @RequestParam(required = false) Integer limit) {
        long me = CurrentUser.require().userId();
        return ResponseEntity.ok(ApiResponse.success(directory.inbox(me, cursor, DirectoryService.clampLimit(limit))));
    }
}
