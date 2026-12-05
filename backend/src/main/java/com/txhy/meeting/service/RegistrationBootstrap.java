package com.txhy.meeting.service;

import com.txhy.meeting.mapper.UserMapper;
import com.txhy.meeting.model.entity.UserEntity;
import com.txhy.meeting.security.Passwords;
import com.txhy.meeting.security.RegistrationPolicy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;

/**
 * Creates the first admin when the operator set both bootstrap variables and
 * the user table is empty. It never resets a password and never adds a second
 * account. Closed registration on an empty table without those variables
 * refuses to start, so a deployment cannot come up with nobody able to log in.
 * Runs after {@link SchemaPatch}, which refuses a database that is not on the
 * catalog list.
 */
@Component
@Order(100)
public class RegistrationBootstrap implements ApplicationRunner {
    private static final Logger log = LoggerFactory.getLogger(RegistrationBootstrap.class);

    private final UserMapper users;
    private final Passwords passwords;
    private final RegistrationPolicy policy;
    private final String username;
    private final String password;

    public RegistrationBootstrap(UserMapper users, Passwords passwords, RegistrationPolicy policy,
                                 @Value("${flow.bootstrap.username:}") String username,
                                 @Value("${flow.bootstrap.password:}") String password) {
        this.users = users;
        this.passwords = passwords;
        this.policy = policy;
        this.username = username == null ? "" : username.trim();
        this.password = password == null ? "" : password;
    }

    @Override
    public void run(ApplicationArguments args) {
        ensure();
    }

    public void ensure() {
        boolean userSet = !username.isBlank();
        boolean passSet = !password.isBlank();
        if (userSet != passSet) {
            throw new IllegalStateException(
                    "set both FLOW_BOOTSTRAP_USERNAME and FLOW_BOOTSTRAP_PASSWORD, or neither");
        }
        int count = users.count();
        if (count > 0) {
            return;
        }
        if (!userSet) {
            if (!policy.open()) {
                throw new IllegalStateException(
                        "FLOW_REGISTRATION=closed and the user table is empty. "
                                + "Set FLOW_BOOTSTRAP_USERNAME and FLOW_BOOTSTRAP_PASSWORD to create the first admin, "
                                + "or set FLOW_REGISTRATION=open.");
            }
            return;
        }
        if (username.length() < 2 || username.length() > 20) {
            throw new IllegalStateException("FLOW_BOOTSTRAP_USERNAME must be 2-20 characters");
        }
        if (password.length() < policy.minimumPasswordLength() || password.length() > 72) {
            throw new IllegalStateException("FLOW_BOOTSTRAP_PASSWORD must be 2-72 characters");
        }
        UserEntity user = new UserEntity();
        user.setUsername(username);
        user.setPassword(passwords.hash(password));
        user.setDisplayName(username);
        user.setStatus(1);
        user.setRole("ADMIN");
        users.insert(user);
        if (user.getId() == null || users.updateRole(user.getId(), "ADMIN") != 1) {
            throw new IllegalStateException("could not grant ADMIN to the initial account");
        }
        log.info("created the initial admin account {}", username);
    }
}
