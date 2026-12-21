package com.txhy.meeting.config;

import com.txhy.meeting.security.InternalTokenFilter;
import com.txhy.meeting.security.JwtAuthFilter;
import com.txhy.meeting.security.RateLimiter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.nio.charset.StandardCharsets;
import java.time.Duration;

@Configuration
public class SecurityConfig {

    @Bean
    public RateLimiter rateLimiter(@Value("${flow.rate-limit.per-minute:8}") int limit) {
        return new RateLimiter(limit, Duration.ofMinutes(1));
    }

    @Bean
    public RateLimiter registerSourceLimiter(
            @Value("${flow.rate-limit.register-per-source-per-minute:8}") int limit,
            @Value("${flow.rate-limit.max-keys:4096}") int maxKeys) {
        return new RateLimiter(limit, Duration.ofMinutes(1), maxKeys);
    }

    @Bean
    public RateLimiter registerGlobalLimiter(
            @Value("${flow.rate-limit.register-global-per-minute:30}") int limit) {
        return new RateLimiter(limit, Duration.ofMinutes(1));
    }

    @Bean
    public RateLimiter loginSourceLimiter(
            @Value("${flow.rate-limit.login-per-source-per-minute:60}") int limit,
            @Value("${flow.rate-limit.max-keys:4096}") int maxKeys) {
        return new RateLimiter(limit, Duration.ofMinutes(1), maxKeys);
    }

    @Bean
    public RateLimiter loginAccountLimiter(
            @Value("${flow.rate-limit.login-per-account-per-minute:8}") int limit) {
        return new RateLimiter(limit, Duration.ofMinutes(1), 100_000);
    }

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http, JwtAuthFilter jwtAuthFilter,
                                                    InternalTokenFilter internalTokenFilter,
                                                    CorsConfigurationSource corsConfigurationSource) throws Exception {
        http.csrf(AbstractHttpConfigurer::disable)
                .cors(cors -> cors.configurationSource(corsConfigurationSource))
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .httpBasic(AbstractHttpConfigurer::disable)
                .formLogin(AbstractHttpConfigurer::disable)
                .authorizeHttpRequests(auth -> auth
                        .requestMatchers("/api/health", "/api/guest/redeem", "/api/auth/login", "/api/auth/register", "/api/config/public").permitAll()
                        .requestMatchers("/internal/**").permitAll()
                        .requestMatchers("/api/admin/**").hasRole("ADMIN")
                        .anyRequest().authenticated())
                .exceptionHandling(ex -> ex
                        .authenticationEntryPoint((req, res, e) -> write(res, 401, "请先登录"))
                        .accessDeniedHandler((req, res, e) -> write(res, 403, "没有权限")))
                .addFilterBefore(internalTokenFilter, UsernamePasswordAuthenticationFilter.class)
                .addFilterBefore(jwtAuthFilter, UsernamePasswordAuthenticationFilter.class);
        return http.build();
    }

    @Bean
    public CorsConfigurationSource corsConfigurationSource(@Value("${flow.cors.origins}") String origins) {
        CorsConfiguration config = new CorsConfiguration();
        for (String origin : origins.split(",")) {
            if (!origin.isBlank()) {
                config.addAllowedOrigin(origin.trim());
            }
        }
        config.addAllowedHeader("*");
        config.addAllowedMethod("*");
        config.setAllowCredentials(true);
        config.setMaxAge(3600L);
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", config);
        return source;
    }

    private static void write(jakarta.servlet.http.HttpServletResponse res, int status, String message) throws java.io.IOException {
        res.setStatus(status);
        res.setCharacterEncoding(StandardCharsets.UTF_8.name());
        res.setContentType("application/json");
        res.getWriter().write("{\"code\":" + status + ",\"message\":\"" + message + "\",\"data\":null}");
    }
}
