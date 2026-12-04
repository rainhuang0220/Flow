# Coturn behind a small entrypoint that refuses to run without a real secret.
# The stock entrypoint evals every argument, so a secret with shell characters
# would be executed. Here the secret travels in the environment instead.
FROM coturn/coturn:4.6.3
COPY --chmod=755 deploy/turn/entrypoint.sh /usr/local/bin/flow-turn
ENTRYPOINT ["/usr/local/bin/flow-turn"]
