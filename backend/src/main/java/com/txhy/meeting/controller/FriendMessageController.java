package com.txhy.meeting.controller;
import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.FriendMessageService;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("/api/friends")
public class FriendMessageController {
    public record Body(String text, String clientId) {}
    private final FriendMessageService messages;
    public FriendMessageController(FriendMessageService messages) { this.messages = messages; }
    public record ReadBody(long through) {}
    @GetMapping("/messages/unread")
    public ApiResponse<java.util.List<FriendMessageService.Unread>> unread() {
        return ApiResponse.success(messages.unread(CurrentUser.require().userId()));
    }
    @PostMapping("/{id}/messages/read")
    public ApiResponse<Boolean> read(@PathVariable long id, @RequestBody ReadBody body) {
        messages.markRead(CurrentUser.require().userId(), id, body.through());
        return ApiResponse.success(true);
    }
    @GetMapping("/{id}/messages")
    public ApiResponse<FriendMessageService.Page> list(@PathVariable long id,
            @RequestParam(required=false) Long before, @RequestParam(required=false) Long after) {
        return ApiResponse.success(messages.list(CurrentUser.require().userId(), id, before, after));
    }
    @PostMapping("/{id}/messages")
    public ApiResponse<FriendMessageService.Message> send(@PathVariable long id, @RequestBody Body body) {
        return ApiResponse.success(messages.send(CurrentUser.require().userId(), id, body.text(), body.clientId()));
    }
}
