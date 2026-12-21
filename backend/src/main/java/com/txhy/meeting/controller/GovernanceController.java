package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.LoginResponse;
import com.txhy.meeting.security.ClientAddress;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.RoomGovernance;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
public class GovernanceController {
    private final RoomGovernance governance;
    private final ClientAddress addresses;
    public GovernanceController(RoomGovernance governance, ClientAddress addresses) {
        this.governance = governance;
        this.addresses = addresses;
    }

    @GetMapping("/meeting/{room}/governance")
    public ApiResponse<RoomGovernance.Panel> read(@PathVariable String room) {
        return ApiResponse.success(governance.panel(room,CurrentUser.require().userId()));
    }

    @PostMapping("/meeting/{room}/governance")
    public ApiResponse<Void> manage(@PathVariable String room, @RequestBody RoomGovernance.Command command) {
        governance.manage(room,CurrentUser.require().userId(),command);
        return ApiResponse.success(null);
    }

    @GetMapping("/meeting/{room}/lobby")
    public ApiResponse<String> lobby(@PathVariable String room) {
        return ApiResponse.success(governance.lobby(room,CurrentUser.require().userId(),false));
    }

    @DeleteMapping("/meeting/{room}/lobby")
    public ApiResponse<String> cancel(@PathVariable String room) {
        return ApiResponse.success(governance.lobby(room,CurrentUser.require().userId(),true));
    }

    @PostMapping("/meeting/{room}/guest-pass")
    public ApiResponse<String> guestPass(@PathVariable String room) {
        return ApiResponse.success(governance.invitation(room, CurrentUser.require().userId()));
    }

    public record GuestRequest(String room, String pass, String name) {}

    @PostMapping("/guest/redeem")
    public ApiResponse<LoginResponse> redeem(@RequestBody GuestRequest body,HttpServletRequest request) {
        return ApiResponse.success(governance.redeem(body.room(),body.pass(),body.name(),addresses.source(request)));
    }
}
