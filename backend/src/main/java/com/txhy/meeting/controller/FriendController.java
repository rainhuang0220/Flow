package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.ContactCard;
import com.txhy.meeting.model.dto.CursorPage;
import com.txhy.meeting.model.dto.FriendCard;
import com.txhy.meeting.model.dto.FriendLookup;
import com.txhy.meeting.model.dto.HistoryMeetingBody;
import com.txhy.meeting.model.dto.HistoryMeetingView;
import com.txhy.meeting.model.dto.UsernameBody;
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

import java.util.List;

@RestController
@RequestMapping("/api/friends")
public class FriendController {
    private final DirectoryService directory;

    public FriendController(DirectoryService directory) {
        this.directory = directory;
    }

    @GetMapping("/lookup")
    public ResponseEntity<ApiResponse<FriendLookup>> lookup(@RequestParam String username) {
        return ResponseEntity.ok(ApiResponse.success(
                directory.lookup(CurrentUser.require().userId(), username)));
    }

    @PostMapping("/requests")
    public ResponseEntity<ApiResponse<FriendCard>> request(@Valid @RequestBody UsernameBody body) {
        FriendCard card = directory.request(CurrentUser.require().userId(), body.getUsername());
        return ResponseEntity.ok(ApiResponse.success(card));
    }

    @PostMapping("/requests/{id}/accept")
    public ResponseEntity<ApiResponse<FriendCard>> accept(@PathVariable long id) {
        return ResponseEntity.ok(ApiResponse.success(directory.acceptRequest(CurrentUser.require().userId(), id)));
    }

    @PostMapping("/requests/{id}/reject")
    public ResponseEntity<ApiResponse<FriendCard>> reject(@PathVariable long id) {
        return ResponseEntity.ok(ApiResponse.success(directory.rejectRequest(CurrentUser.require().userId(), id)));
    }

    @PostMapping("/requests/{id}/cancel")
    public ResponseEntity<ApiResponse<FriendCard>> cancel(@PathVariable long id) {
        return ResponseEntity.ok(ApiResponse.success(directory.cancelRequest(CurrentUser.require().userId(), id)));
    }

    @PostMapping("/{id}/remove")
    public ResponseEntity<ApiResponse<FriendCard>> remove(@PathVariable long id) {
        return ResponseEntity.ok(ApiResponse.success(directory.removeFriend(CurrentUser.require().userId(), id)));
    }

    @GetMapping
    public ResponseEntity<ApiResponse<CursorPage<FriendCard>>> friends(
            @RequestParam(required = false) String cursor,
            @RequestParam(required = false) Integer limit) {
        long me = CurrentUser.require().userId();
        return ResponseEntity.ok(ApiResponse.success(directory.friends(me, cursor, DirectoryService.clampLimit(limit))));
    }

    @GetMapping("/requests")
    public ResponseEntity<ApiResponse<CursorPage<FriendCard>>> requests(
            @RequestParam String box,
            @RequestParam(required = false) String cursor,
            @RequestParam(required = false) Integer limit) {
        long me = CurrentUser.require().userId();
        return ResponseEntity.ok(ApiResponse.success(
                directory.requests(me, box, cursor, DirectoryService.clampLimit(limit))));
    }

    @GetMapping("/history/{roomId}/contacts")
    public ResponseEntity<ApiResponse<List<ContactCard>>> contacts(@PathVariable String roomId) {
        return ResponseEntity.ok(ApiResponse.success(directory.contacts(CurrentUser.require().userId(), roomId)));
    }

    @PostMapping("/history/meetings")
    public ResponseEntity<ApiResponse<HistoryMeetingView>> historyMeeting(@Valid @RequestBody HistoryMeetingBody body) {
        HistoryMeetingView view = directory.openFromHistory(
                CurrentUser.require().userId(),
                body.getSourceRoomId(),
                body.getRoomName(),
                body.getPassword(),
                body.getMaxParticipants(),
                body.getUsernames(),
                body.getClientRequestId());
        return ResponseEntity.ok(ApiResponse.success(view));
    }
}
