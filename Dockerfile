# Gobana in a container: the same app the installers ship.
FROM node:22-slim AS build
WORKDIR /src
COPY pyproject.toml LICENSE ./
COPY ts ts
RUN cd ts && npm ci --workspace packages/core --workspace packages/desktop --include-workspace-root && npm run bundle \
    && rm build/app/.gobana-app          # a container updates by building the image again, not by itself

FROM node:22-slim
COPY --from=build /src/ts/build/app /app
RUN mkdir /data && chown node:node /data
# Inside the container Gobana listens on all interfaces; publish the port to localhost only (-p 127.0.0.1:8101:8101).
ENV GOBANA_HOST=0.0.0.0 GOBANA_PORT=8101 GOBANA_HOME=/data
VOLUME /data
EXPOSE 8101
USER node
CMD ["node", "/app/gobana.js", "serve"]
