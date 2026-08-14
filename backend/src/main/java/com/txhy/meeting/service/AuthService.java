package com.txhy.meeting.service;

import com.txhy.meeting.config.JwtConfig;
import com.txhy.meeting.mapper.UserMapper;
import com.txhy.meeting.model.dto.LoginRequest;
import com.txhy.meeting.model.dto.LoginResponse;
import com.txhy.meeting.model.entity.UserEntity;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.util.UUID;

@Service
public class AuthService {

    @Autowired
    private UserMapper userMapper;

    @Autowired
    private JwtConfig jwtConfig;

    public LoginResponse login(LoginRequest request) {
        UserEntity user = userMapper.findByUsername(request.getUsername());
        if (user == null) {
            throw new RuntimeException("用户不存在");
        }

        if (!user.getPassword().equals(request.getPassword())) {
            throw new RuntimeException("密码错误");
        }

        if (user.getStatus() != 1) {
            throw new RuntimeException("账号已被禁用");
        }

        String token = jwtConfig.generateToken(user.getId(), user.getUsername(), user.getDisplayName());
        return new LoginResponse(token, user.getId(), user.getUsername(), user.getDisplayName());
    }

    public UserEntity register(String username, String password, String displayName) {
        // 服务端兜底校验（前端同样有校验，但 API 可被直连，规则以后端为准）
        if (username == null || username.trim().length() < 2 || username.trim().length() > 20) {
            throw new RuntimeException("用户名长度需为 2-20 个字符");
        }
        if (password == null || password.length() < 6) {
            throw new RuntimeException("密码至少 6 位");
        }

        UserEntity existUser = userMapper.findByUsername(username.trim());
        if (existUser != null) {
            throw new RuntimeException("用户名已存在");
        }

        UserEntity user = new UserEntity();
        user.setUsername(username.trim());
        user.setPassword(password);
        user.setDisplayName(displayName);
        user.setStatus(1);
        userMapper.insert(user);
        return user;
    }

    public UserEntity getUserById(Long userId) {
        return userMapper.findById(userId);
    }
}
