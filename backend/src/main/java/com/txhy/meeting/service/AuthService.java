package com.txhy.meeting.service;

import com.txhy.meeting.config.JwtConfig;
import com.txhy.meeting.mapper.UserMapper;
import com.txhy.meeting.model.dto.LoginRequest;
import com.txhy.meeting.model.dto.LoginResponse;
import com.txhy.meeting.model.dto.UserProfile;
import com.txhy.meeting.model.entity.UserEntity;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.security.DisplayNames;
import com.txhy.meeting.security.Passwords;
import com.txhy.meeting.security.RateLimiter;
import com.txhy.meeting.security.RegistrationPolicy;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

@Service
public class AuthService {
    private final UserMapper userMapper;
    private final JwtConfig jwtConfig;
    private final Passwords passwords;
    private final RateLimiter loginSourceLimiter;
    private final RateLimiter loginAccountLimiter;
    private final RateLimiter registerSourceLimiter;
    private final RateLimiter registerGlobalLimiter;
    private final AuditService auditService;
    private final RegistrationPolicy registrationPolicy;

    public AuthService(UserMapper userMapper, JwtConfig jwtConfig, Passwords passwords,
                       @Qualifier("loginSourceLimiter") RateLimiter loginSourceLimiter,
                       @Qualifier("loginAccountLimiter") RateLimiter loginAccountLimiter,
                       @Qualifier("registerSourceLimiter") RateLimiter registerSourceLimiter,
                       @Qualifier("registerGlobalLimiter") RateLimiter registerGlobalLimiter,
                       AuditService auditService,
                       RegistrationPolicy registrationPolicy) {
        this.userMapper = userMapper;
        this.jwtConfig = jwtConfig;
        this.passwords = passwords;
        this.loginSourceLimiter = loginSourceLimiter;
        this.loginAccountLimiter = loginAccountLimiter;
        this.registerSourceLimiter = registerSourceLimiter;
        this.registerGlobalLimiter = registerGlobalLimiter;
        this.auditService = auditService;
        this.registrationPolicy = registrationPolicy;
    }

    public LoginResponse login(LoginRequest request, String source) {
        validatePasswordLength(request.getPassword());
        String username = request.getUsername() == null ? "" : request.getUsername().trim();
        String origin = source == null || source.isBlank() ? "unknown" : source;
        if (!loginSourceLimiter.allow("login-src:" + origin)) {
            throw new ApiException(429, "尝试过多，请稍后再试");
        }
        UserEntity user = userMapper.findByUsername(username);
        if (user == null) {
            auditService.record(null, "LOGIN_FAIL", null, "unknown_user");
            throw new ApiException(401, "用户名或密码错误");
        }
        if (!loginAccountLimiter.allow("login-user:" + user.getId())) {
            throw new ApiException(429, "尝试过多，请稍后再试");
        }
        boolean legacy = !passwords.bcrypt(user.getPassword());
        if (!passwords.matches(request.getPassword(), user.getPassword())) {
            auditService.record(user.getId(), "LOGIN_FAIL", null, "bad_password");
            throw new ApiException(401, "用户名或密码错误");
        }
        if (user.getStatus() == null || user.getStatus() != 1) {
            throw new ApiException(403, "账号已被禁用");
        }
        if (legacy) {
            userMapper.updatePassword(user.getId(), passwords.hash(request.getPassword()));
        }
        String role = "ADMIN".equals(user.getRole()) ? "ADMIN" : "USER";
        String token = jwtConfig.generateToken(user.getId(), user.getUsername(), user.getDisplayName(), role);
        auditService.record(user.getId(), "LOGIN_OK", null, null);
        return new LoginResponse(token, user.getId(), user.getUsername(), user.getDisplayName(), role);
    }

    public UserProfile register(String username, String password, String displayName, String source) {
        if (!registrationPolicy.open()) {
            auditService.record(null, "REGISTER_DENIED", null, "closed");
            throw new ApiException(403, "注册已关闭");
        }
        if (username == null || username.trim().length() < 2 || username.trim().length() > 20) {
            throw new ApiException(400, "用户名长度需为 2-20 个字符");
        }
        validatePasswordLength(password);
        String origin = source == null || source.isBlank() ? "unknown" : source;
        if (!registerSourceLimiter.allow("reg-src:" + origin)) {
            throw new ApiException(429, "尝试过多，请稍后再试");
        }
        if (!registerGlobalLimiter.allow("reg-global")) {
            throw new ApiException(429, "尝试过多，请稍后再试");
        }
        String name = username.trim();
        if (userMapper.findByUsername(name) != null) {
            throw new ApiException(400, "用户名已存在");
        }
        String shown = displayName == null || displayName.isBlank() ? name : displayName.trim();
        if (!DisplayNames.fits(shown)) {
            throw new ApiException(400, "昵称最长 100 个字符");
        }
        UserEntity user = new UserEntity();
        user.setUsername(name);
        user.setPassword(passwords.hash(password));
        user.setDisplayName(shown);
        user.setStatus(1);
        user.setRole("USER");
        userMapper.insert(user);
        UserProfile profile = new UserProfile();
        profile.setId(user.getId());
        profile.setUsername(user.getUsername());
        profile.setDisplayName(user.getDisplayName());
        profile.setRole("USER");
        profile.setStatus(1);
        return profile;
    }

    private void validatePasswordLength(String password) {
        int minimum = registrationPolicy.minimumPasswordLength();
        if (password == null || password.isBlank() || password.length() < minimum || password.length() > 72) {
            throw new ApiException(400, "密码长度需为 " + minimum + "-72 个字符");
        }
    }

    public UserProfile profile(Long userId) {
        UserEntity user = userMapper.findById(userId);
        if (user == null) {
            throw new ApiException(401, "未登录");
        }
        UserProfile profile = new UserProfile();
        profile.setId(user.getId());
        profile.setUsername(user.getUsername());
        profile.setDisplayName(user.getDisplayName());
        profile.setRole("ADMIN".equals(user.getRole()) ? "ADMIN" : "USER");
        profile.setStatus(user.getStatus());
        return profile;
    }
}
