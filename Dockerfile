# The server renders (render-server.ts), run as a Cloudflare Container behind worker.ts.
FROM denoland/deno:debian-2.9.10
RUN mkdir /app && chown deno:deno /app
USER deno
WORKDIR /app
ENV DENO_DIR=/app/.deno
COPY --chown=deno:deno deno.json deno.lock render-server.ts ./
COPY --chown=deno:deno server ./server
COPY --chown=deno:deno results ./results
# The engines' packages, so that a container starts without downloading them.
RUN deno cache --frozen --allow-import render-server.ts server/*.ts
EXPOSE 8080
CMD ["run", "--allow-net", "--allow-env", "--allow-read", "--allow-sys", "--allow-import", "render-server.ts"]
