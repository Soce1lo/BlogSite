FROM golang:1.26-alpine AS build
WORKDIR /src
COPY upstream/quartz-server/go.mod upstream/quartz-server/go.sum ./
ARG GOPROXY=https://proxy.golang.org,direct
RUN GOPROXY="$GOPROXY" go mod download
COPY upstream/quartz-server/ ./
COPY runtime-config/customize-server.py /tmp/customize-server.py
COPY runtime-config/empty-integrations.sql /tmp/empty-integrations.sql
ENV GOMAXPROCS=2 GOFLAGS=-p=1 GOMEMLIMIT=480MiB
RUN --mount=type=cache,target=/root/.cache/go-build apk add --no-cache python3 sqlite && python3 /tmp/customize-server.py && \
    mkdir -p /out && sqlite3 -batch -bail /out/empty.sqlite < /tmp/empty-integrations.sql && \
    CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/quartz-server ./cmd/quartz-server && \
    CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/quartz-admin ./cmd/quartz-admin && \
    CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /out/quartz-observer ./cmd/quartz-observer

FROM alpine:3.23
RUN apk add --no-cache ca-certificates tzdata git imagemagick imagemagick-webp imagemagick-heic ffmpeg && \
    addgroup -g 1000 quartz && adduser -D -u 1000 -G quartz quartz
COPY --from=build /out/quartz-server /out/quartz-admin /out/quartz-observer /usr/local/bin/
COPY --from=build /out/empty.sqlite /opt/microlight/empty.sqlite
COPY --chmod=755 runtime-config/server-entrypoint.sh /usr/local/bin/microlight-server-entrypoint
COPY upstream/quartz-server/internal/emoji/UNICODE_LICENSE.txt /usr/share/licenses/quartz-server/UNICODE_LICENSE.txt
USER quartz
EXPOSE 8080
ENTRYPOINT ["microlight-server-entrypoint"]
