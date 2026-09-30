# syntax=docker/dockerfile:1

FROM golang:1.25-bookworm AS build

WORKDIR /src

# Release automation supplies immutable values. Safe defaults preserve local
# development builds without fabricating a symbolication identity.
ARG EXEC_APP_VERSION=0.1.0
ARG EXEC_BUILD_COMMIT=unknown

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w -X main.buildVersion=${EXEC_APP_VERSION} -X main.buildCommit=${EXEC_BUILD_COMMIT}" -o /out/exec-api ./cmd/api \
 && CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/exec-migrate ./cmd/migrate

FROM gcr.io/distroless/static-debian12:nonroot

WORKDIR /
COPY --from=build /out/exec-api /exec-api
COPY --from=build /out/exec-migrate /exec-migrate

ENV ADDR=:8080
EXPOSE 8080

USER nonroot:nonroot
ENTRYPOINT ["/exec-api"]
