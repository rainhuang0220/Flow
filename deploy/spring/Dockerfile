# Spring Boot control plane. Tests need a database, so they run in CI, not here.
# Build stage runs on the build platform so multi-arch builds do not emulate a JVM.
FROM --platform=$BUILDPLATFORM maven:3.9-eclipse-temurin-17 AS build
WORKDIR /src
COPY backend/pom.xml ./
RUN mvn -q -B dependency:go-offline
COPY backend/src ./src
RUN mvn -q -B -DskipTests package

# 17-jre-alpine is amd64 only; jammy is multi-arch and has wget for the
# healthcheck.
FROM eclipse-temurin:17-jre-jammy
WORKDIR /app
RUN groupadd --system flow && useradd --system --gid flow --uid 10001 --home-dir /app --shell /usr/sbin/nologin flow
COPY --from=build /src/target/meeting-server-1.0.0.jar /app/app.jar
USER 10001
EXPOSE 8080
# Exit on OOM so the restart policy gets a fresh process instead of a half-dead one.
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75.0 -XX:+ExitOnOutOfMemoryError"
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
