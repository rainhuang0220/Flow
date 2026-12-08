package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.CursorPage;
import com.txhy.meeting.model.dto.InvitationBody;
import com.txhy.meeting.model.dto.InvitationCard;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.DirectoryService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/invitations")
public class InvitationController {
    private final DirectoryService directory;

    public InvitationController(DirectoryService directory) {
        this.directory = directory;
    }

    @PostMapping
    public ResponseEntity<ApiResponse<InvitationCard>> send(@Valid @RequestBody InvitationBody body) {
        InvitationCard card = directory.send(
                CurrentUser.require().userId(),
                body.getRoomId(),
                body.getUsername(),
                body.getClientRequestId());
        return ResponseEntity.ok(ApiResponse.success(card));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<InvitationCard>> get(@PathVariable long id) {
        return ResponseEntity.ok(ApiResponse.success(directory.getInvitation(CurrentUser.require().userId(), id)));
    }

    @PostMapping("/{id}/accept")
    public ResponseEntity<ApiResponse<InvitationCard>> accept(@PathVariable long id) {
        return ResponseEntity.ok(ApiResponse.success(directory.acceptInvitation(CurrentUser.require().userId(), id)));
    }

    @PostMapping("/{id}/reject")
    public ResponseEntity<ApiResponse<InvitationCard>> reject(@PathVariable long id) {
        return ResponseEntity.ok(ApiResponse.success(directory.rejectInvitation(CurrentUser.require().userId(), id)));
    }

    @PostMapping("/{id}/cancel")
    public ResponseEntity<ApiResponse<InvitationCard>> cancel(@PathVariable long id) {
        return ResponseEntity.ok(ApiResponse.success(directory.cancelInvitation(CurrentUser.require().userId(), id)));
    }

    @GetMapping
    public ResponseEntity<ApiResponse<CursorPage<InvitationCard>>> list(
            @RequestParam String box,
            @RequestParam(required = false) String cursor,
            @RequestParam(required = false) Integer limit) {
        long me = CurrentUser.require().userId();
        return ResponseEntity.ok(ApiResponse.success(
                directory.invitations(me, box, cursor, DirectoryService.clampLimit(limit))));
    }
}
