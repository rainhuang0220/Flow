package com.txhy.meeting.config;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.security.LogSafety;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
public class GlobalExceptionHandler {
    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    @ExceptionHandler(ApiException.class)
    public ResponseEntity<ApiResponse<Void>> api(ApiException e, HttpServletRequest request) {
        if (e.getStatus() >= 500) {
            log.error("{} {} {}", request.getMethod(), LogSafety.redact(request.getRequestURI()), LogSafety.redact(e));
        } else {
            log.warn("{} {} {}", request.getMethod(), LogSafety.redact(request.getRequestURI()), LogSafety.redact(e));
        }
        return ResponseEntity.status(e.getStatus()).body(ApiResponse.error(e.getStatus(), e.getMessage()));
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ApiResponse<Void>> invalid(MethodArgumentNotValidException e, HttpServletRequest request) {
        log.warn("{} {} validation", request.getMethod(), LogSafety.redact(request.getRequestURI()));
        return ResponseEntity.badRequest().body(ApiResponse.error(400, "参数不合法"));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiResponse<Void>> unexpected(Exception e, HttpServletRequest request) {
        log.error("{} {} {}", request.getMethod(), LogSafety.redact(request.getRequestURI()), LogSafety.redact(e));
        return ResponseEntity.internalServerError().body(ApiResponse.error(500, "服务器错误"));
    }
}
