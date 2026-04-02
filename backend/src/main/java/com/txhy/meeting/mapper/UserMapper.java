package com.txhy.meeting.mapper;

import com.txhy.meeting.model.entity.UserEntity;
import org.apache.ibatis.annotations.*;

@Mapper
public interface UserMapper {

    @Select("SELECT * FROM user WHERE username = #{username}")
    UserEntity findByUsername(@Param("username") String username);

    @Select("SELECT * FROM user WHERE id = #{id}")
    UserEntity findById(@Param("id") Long id);

    @Insert("INSERT INTO user(username, password, display_name, email, status) " +
            "VALUES(#{username}, #{password}, #{displayName}, #{email}, 1)")
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insert(UserEntity user);

    @Update("UPDATE user SET display_name = #{displayName}, avatar_url = #{avatarUrl}, update_time = NOW() WHERE id = #{id}")
    int updateById(UserEntity user);
}
