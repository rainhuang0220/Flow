package com.txhy.meeting.controller;

import com.txhy.meeting.config.JwtConfig;
import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.LoginRequest;
import com.txhy.meeting.model.dto.LoginResponse;
import com.txhy.meeting.model.entity.UserEntity;
import com.txhy.meeting.service.AuthService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    @Autowired
    private AuthService authService;

    @Autowired
    private JwtConfig jwtConfig;

    @PostMapping("/login")
    public ApiResponse<LoginResponse> login(@RequestBody LoginRequest request) {
        try {
            LoginResponse response = authService.login(request);
            return ApiResponse.success(response);
        } catch (Exception e) {
            return ApiResponse.error(401, e.getMessage());
        }
    }

    @PostMapping("/register")
    public ApiResponse<LoginResponse> register(@RequestBody Map<String, String> request) {
        try {
            UserEntity user = authService.register(
                    request.get("username"),
                    request.get("password"),
                    request.get("displayName")
            );
            LoginResponse response = new LoginResponse(null, user.getId(), user.getUsername(), user.getDisplayName());
            return ApiResponse.success("注册成功", response);
        } catch (Exception e) {
            return ApiResponse.error(400, e.getMessage());
        }
    }

    @GetMapping("/me")
    public ApiResponse<UserEntity> getCurrentUser(HttpServletRequest request) {
        String token = request.getHeader("Authorization");
        if (token != null && token.startsWith("Bearer ")) {
            token = token.substring(7);
        }
        try {
            if (jwtConfig.validateToken(token)) {
                Long userId = jwtConfig.getUserIdFromToken(token);
                UserEntity user = authService.getUserById(userId);
                return ApiResponse.success(user);
            }
        } catch (Exception e) {
            // ignore
        }
        return ApiResponse.error(401, "未登录");
    }
}
