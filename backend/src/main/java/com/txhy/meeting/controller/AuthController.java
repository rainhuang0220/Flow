package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.LoginRequest;
import com.txhy.meeting.model.dto.LoginResponse;
import com.txhy.meeting.model.dto.UserProfile;
import com.txhy.meeting.security.ClientAddress;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.AuthService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequestMapping("/api/auth")
public class AuthController {
    private final AuthService authService;
    private final ClientAddress clientAddress;

    public AuthController(AuthService authService, ClientAddress clientAddress) {
        this.authService = authService;
        this.clientAddress = clientAddress;
    }

    @PostMapping("/login")
    public ResponseEntity<ApiResponse<LoginResponse>> login(@Valid @RequestBody LoginRequest request, HttpServletRequest http) {
        return ResponseEntity.ok(ApiResponse.success(authService.login(request, clientAddress.source(http))));
    }

    @PostMapping("/register")
    public ResponseEntity<ApiResponse<UserProfile>> register(@RequestBody Map<String, String> request, HttpServletRequest http) {
        UserProfile profile = authService.register(request.get("username"), request.get("password"),
                request.get("displayName"), clientAddress.source(http));
        return ResponseEntity.ok(ApiResponse.success("注册成功", profile));
    }

    @GetMapping("/me")
    public ResponseEntity<ApiResponse<UserProfile>> me() {
        return ResponseEntity.ok(ApiResponse.success(authService.profile(CurrentUser.require().userId())));
    }
}
