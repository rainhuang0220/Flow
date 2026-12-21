FROM eclipse-temurin:17-jre-jammy AS jdk
FROM public.ecr.aws/docker/library/ubuntu:24.04
COPY --from=jdk /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN printf 'deb https://ports.ubuntu.com/ubuntu-ports/ noble main universe\n' >/etc/apt/sources.list && mv /etc/apt/sources.list.d/ubuntu.sources /tmp/builtin.sources && apt-get -o Acquire::Retries=2 update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends janus=1.1.2-1build5
COPY --from=jdk /opt/java/openjdk /opt/java/openjdk
ENV PATH="/opt/java/openjdk/bin:${PATH}"
