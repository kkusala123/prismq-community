FROM node:22-alpine AS builder
WORKDIR /build

RUN apk add --no-cache go g++ musl-dev

COPY oj-native ./oj-native
COPY backend-go ./backend-go

# Compile C++17 POSIX kernel-level OJ sandbox executor
RUN g++ -O2 -std=c++17 -Wall -Wextra -o /build/ksb-oj-runner /build/oj-native/ksb_oj_runner.cpp

# Test & build Go OJ judge microservice (stdlib-only, zero external deps)
RUN cd /build/backend-go \
 && go test -v ./internal/oj/... \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /build/ksb-oj-server ./cmd/oj-server

FROM node:22-alpine AS runner
WORKDIR /oj
ENV NODE_ENV=production \
    OJ_PORT=3080 \
    OJ_MAX_CONCURRENCY=3 \
    OJ_RUNNER_BIN=/oj/ksb-oj-runner

RUN apk add --no-cache python3 gcc g++ musl-dev openjdk21-jdk \
 && adduser -D -u 10001 ojrunner

COPY --from=builder --chmod=755 /build/ksb-oj-server /oj/ksb-oj-server
COPY --from=builder --chmod=755 /build/ksb-oj-runner /oj/ksb-oj-runner

USER ojrunner
EXPOSE 3080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:3080/health >/dev/null || exit 1

CMD ["/oj/ksb-oj-server"]
